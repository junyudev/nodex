use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use nodex_core_contracts::library::{
    LibraryCommitValue, LibraryIntent, LibraryRead, LibraryReadValue, LibraryReceipt,
};
use nodex_core_contracts::{
    BoundModuleContext, CommittedCoreModuleEvent, CoreError, CoreErrorCode, CoreErrorRecovery,
    LIBRARY_CONTRACT_VERSION, ModuleApplyRequest, ModuleReadRequest, ModuleReadSnapshot,
    StoreEpoch,
};
use rusqlite::OptionalExtension;

use crate::infrastructure::agent_operations::PreparedAgentOperationRegistry;
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};
use crate::infrastructure::store::SqliteStoreKernel;
use crate::infrastructure::writer::{StoreReaders, StoreWriter};

mod file_access;
mod file_mutation;
mod file_queries;
mod file_restore;
mod file_retention;
mod file_usages;
mod import;
pub(crate) use file_restore::capture_recovery_target as capture_recovery_file_target;
pub(crate) use file_restore::{
    FileRestorePlan, RestoredFiles, apply as apply_file_restore, plan as plan_file_restore,
    publish as publish_file_restore,
};
mod inbound_files;
pub(crate) use inbound_files::publish as publish_inbound_files;
mod files;
pub(crate) mod members;
mod membership;
pub(crate) use files::capture_snapshot as capture_file_snapshot;
pub use membership::{DEVICE_SEEN_INTERVAL_SECONDS, LibraryMembership, default_owner_name};
mod agent_surface;
mod block_search;
mod file_blobs;
mod mutation_ledger;
mod page_file_attachment;
mod page_file_entries;
mod page_file_entry_mutation;
mod page_file_inventory;
mod page_projection;
pub(crate) mod page_search;
pub(crate) mod query;
mod search_match;
mod search_snapshot;

#[derive(Clone, Debug)]
pub struct LibraryApplyOutcome {
    pub committed: crate::ModuleWriterResult<LibraryCommitValue, LibraryReceipt>,
    pub event: Option<CommittedCoreModuleEvent>,
}

#[derive(Clone)]
pub struct LibrarySearchSnapshotLeaseRegistry {
    store: Arc<Mutex<search_snapshot::SearchSnapshotStore>>,
}

impl LibrarySearchSnapshotLeaseRegistry {
    fn new(store: search_snapshot::SearchSnapshotStore) -> Self {
        Self {
            store: Arc::new(Mutex::new(store)),
        }
    }

    pub fn invalidate_all(&self) -> Result<(), StoreError> {
        self.store
            .lock()
            .map_err(|_| {
                StoreError::new(
                    StoreErrorCode::Internal,
                    "Search snapshot storage lock is unavailable",
                    false,
                )
            })?
            .invalidate_all()
    }

    #[cfg(test)]
    fn invalidate_prepared(&self) {
        self.store
            .lock()
            .expect("Search snapshot storage lock")
            .invalidate_prepared();
    }
}

pub struct LibraryModule {
    profile_id: String,
    library_id: String,
    store_epoch: StoreEpoch,
    readers: Option<StoreReaders>,
    writer: Option<StoreWriter>,
    assets_root: Option<PathBuf>,
    search_snapshots: Option<LibrarySearchSnapshotLeaseRegistry>,
    page_search: page_search::PageSearchIndexRegistry,
    page_search_maintenance: Mutex<crate::document::search_projection::PageSearchMaintenance>,
    prepared_agent_operations: PreparedAgentOperationRegistry,
    document_runtime_cache: Option<Arc<Mutex<crate::document::DocumentRuntimeCache>>>,
    editor_history_reap_cursor: Arc<Mutex<u32>>,
    block_transfer_metrics: Arc<block_transfer::BlockTransferMetricSet>,
    import_source: Mutex<import::SourceCache>,
}

impl LibraryModule {
    pub(crate) fn query_search_registry(&self) -> page_search::PageSearchIndexRegistry {
        self.page_search.clone()
    }

    pub fn tracer(profile_id: String, library_id: String, store_epoch: StoreEpoch) -> Self {
        Self {
            profile_id,
            library_id,
            store_epoch,
            readers: None,
            writer: None,
            assets_root: None,
            search_snapshots: None,
            page_search: page_search::PageSearchIndexRegistry::default(),
            page_search_maintenance: Mutex::default(),
            prepared_agent_operations: PreparedAgentOperationRegistry::new(),
            document_runtime_cache: None,
            editor_history_reap_cursor: Arc::default(),
            block_transfer_metrics: Arc::default(),
            import_source: Mutex::default(),
        }
    }

    pub fn new(
        profile_id: impl Into<String>,
        library_id: impl Into<String>,
        kernel: &SqliteStoreKernel,
    ) -> Self {
        let profile_home = kernel
            .database_path()
            .parent()
            .expect("Profile database has a parent");
        let mut search_snapshots = search_snapshot::SearchSnapshotStore::new(profile_home);
        if let Err(error) = search_snapshots.cleanup_startup() {
            tracing::warn!(
                subsystem = "library_search_snapshot",
                error = %error,
                "Search snapshot startup cleanup will be retried on acquisition"
            );
        }
        Self {
            profile_id: profile_id.into(),
            library_id: library_id.into(),
            store_epoch: StoreEpoch(String::new()),
            readers: Some(kernel.readers()),
            writer: Some(kernel.writer()),
            assets_root: Some(profile_home.join("assets")),
            search_snapshots: Some(LibrarySearchSnapshotLeaseRegistry::new(search_snapshots)),
            page_search: kernel.page_search_registry(),
            page_search_maintenance: Mutex::default(),
            prepared_agent_operations: PreparedAgentOperationRegistry::new(),
            document_runtime_cache: Some(kernel.document_runtime_cache()),
            editor_history_reap_cursor: Arc::default(),
            block_transfer_metrics: Arc::default(),
            import_source: Mutex::default(),
        }
    }

    pub fn block_transfer_metrics(&self) -> BlockTransferMetrics {
        self.block_transfer_metrics.snapshot()
    }

    pub fn read(
        &self,
        context: &BoundModuleContext,
        request: ModuleReadRequest<LibraryRead>,
    ) -> Result<ModuleReadSnapshot<LibraryReadValue>, CoreError> {
        nodex_core_contracts::remote_admission::authorize(context, &request.read)?;
        self.validate_context(context)?;
        if request.contract_version != LIBRARY_CONTRACT_VERSION {
            return Err(invalid_input("unsupported Library contract version"));
        }

        if let LibraryRead::AcquireSearchSnapshot {
            scope,
            strict_materialization,
        } = &request.read
        {
            let readers = self.readers.as_ref().ok_or_else(|| {
                invalid_input("the Library tracer cannot create search snapshots")
            })?;
            let library_id = self.library_id.clone();
            let context = context.clone();
            let scope = scope.clone();
            let strict_materialization = *strict_materialization;
            let (current_store_epoch, current_commit_seq) = readers
                .read_default(|connection| {
                    let transaction = connection.unchecked_transaction()?;
                    let store_epoch = crate::document::read_store_epoch(&transaction)?;
                    let commit_seq = navigation::commit_head(&transaction)?;
                    transaction.commit()?;
                    Ok((store_epoch, commit_seq))
                })
                .map_err(core_error)?;
            let current_cache_key = search_snapshot::cache_key(
                &context,
                &current_store_epoch,
                current_commit_seq,
                scope.clone(),
                strict_materialization,
            )
            .map_err(core_error)?;
            if let Some(value) = self
                .search_snapshots
                .as_ref()
                .expect("persistent Library has search snapshot storage")
                .store
                .lock()
                .map_err(|_| invalid_input("Search snapshot storage lock is unavailable"))?
                .acquire_cached(&current_cache_key)
                .map_err(core_error)?
            {
                return Ok(ModuleReadSnapshot {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    store_epoch: StoreEpoch(current_store_epoch),
                    commit_head: current_commit_seq,
                    value: LibraryReadValue::SearchSnapshotLease {
                        value: Box::new(value),
                    },
                });
            }
            let prepare_context = context.clone();
            let prepare_scope = scope.clone();
            let (store_epoch, commit_seq, prepared) = readers
                .read_default(move |connection| {
                    let transaction = connection.unchecked_transaction()?;
                    let store_epoch = crate::document::read_store_epoch(&transaction)?;
                    let commit_seq = navigation::commit_head(&transaction)?;
                    let prepared = search_snapshot::prepare(
                        &transaction,
                        &library_id,
                        &store_epoch,
                        commit_seq,
                        &prepare_context,
                        prepare_scope,
                        strict_materialization,
                    )?;
                    transaction.commit()?;
                    Ok((store_epoch, commit_seq, prepared))
                })
                .map_err(core_error)?;
            let cache_key = search_snapshot::cache_key(
                &context,
                &store_epoch,
                commit_seq,
                scope,
                strict_materialization,
            )
            .map_err(core_error)?;
            let value = self
                .search_snapshots
                .as_ref()
                .expect("persistent Library has search snapshot storage")
                .store
                .lock()
                .map_err(|_| invalid_input("Search snapshot storage lock is unavailable"))?
                .acquire(prepared, cache_key)
                .map_err(core_error)?;
            return Ok(ModuleReadSnapshot {
                contract_version: LIBRARY_CONTRACT_VERSION,
                store_epoch: StoreEpoch(store_epoch),
                commit_head: commit_seq,
                value: LibraryReadValue::SearchSnapshotLease {
                    value: Box::new(value),
                },
            });
        }

        if let LibraryRead::ReleaseSearchSnapshot { lease_id } = &request.read {
            let readers = self.readers.as_ref().ok_or_else(|| {
                invalid_input("the Library tracer cannot release search snapshots")
            })?;
            let (store_epoch, commit_seq) = readers
                .read_default(|connection| {
                    let transaction = connection.unchecked_transaction()?;
                    let store_epoch = crate::document::read_store_epoch(&transaction)?;
                    let commit_seq = navigation::commit_head(&transaction)?;
                    transaction.commit()?;
                    Ok((store_epoch, commit_seq))
                })
                .map_err(core_error)?;
            let value = self
                .search_snapshots
                .as_ref()
                .expect("persistent Library has search snapshot storage")
                .store
                .lock()
                .map_err(|_| invalid_input("Search snapshot storage lock is unavailable"))?
                .release(lease_id)
                .map_err(core_error)?;
            return Ok(ModuleReadSnapshot {
                contract_version: LIBRARY_CONTRACT_VERSION,
                store_epoch: StoreEpoch(store_epoch),
                commit_head: commit_seq,
                value: LibraryReadValue::SearchSnapshotRelease { value },
            });
        }

        if let LibraryRead::PrepareAgentPageCopy {
            operation_id,
            store_epoch,
            authorization,
            request: copy_request,
        } = &request.read
        {
            let readers = self
                .readers
                .as_ref()
                .ok_or_else(|| invalid_input("the Library tracer cannot prepare Agent writes"))?;
            return agent_page_write::prepare_page_copy(
                readers,
                &self.prepared_agent_operations,
                context,
                &self.library_id,
                agent_page_write::PreparePageCopyInput {
                    operation_id: operation_id.clone(),
                    expected_store_epoch: store_epoch.clone(),
                    authorization: (**authorization).clone(),
                    request: (**copy_request).clone(),
                },
            )
            .map_err(core_error);
        }

        if let LibraryRead::PrepareAgentCreatePages {
            operation_id,
            store_epoch,
            authorization,
            request: create_request,
        } = &request.read
        {
            let readers = self
                .readers
                .as_ref()
                .ok_or_else(|| invalid_input("the Library tracer cannot prepare Agent writes"))?;
            let cache = self
                .document_runtime_cache
                .as_ref()
                .ok_or_else(|| invalid_input("the Library tracer has no Document runtime cache"))?;
            return agent_page_create::prepare_create_pages(
                readers,
                cache,
                &self.prepared_agent_operations,
                context,
                &self.library_id,
                agent_page_create::PrepareCreatePagesInput {
                    operation_id: operation_id.clone(),
                    expected_store_epoch: store_epoch.clone(),
                    authorization: (**authorization).clone(),
                    request: (**create_request).clone(),
                },
            )
            .map_err(core_error);
        }

        if let LibraryRead::PrepareAgentMovePages {
            operation_id,
            store_epoch,
            authorization,
            request: move_request,
        } = &request.read
        {
            let readers = self
                .readers
                .as_ref()
                .ok_or_else(|| invalid_input("the Library tracer cannot prepare Agent writes"))?;
            let cache = self
                .document_runtime_cache
                .as_ref()
                .ok_or_else(|| invalid_input("the Library tracer has no Document runtime cache"))?;
            return agent_page_move::prepare_move_pages(
                readers,
                cache,
                &self.prepared_agent_operations,
                context,
                &self.library_id,
                agent_page_move::PrepareMovePagesInput {
                    operation_id: operation_id.clone(),
                    expected_store_epoch: store_epoch.clone(),
                    authorization: (**authorization).clone(),
                    request: (**move_request).clone(),
                },
            )
            .map_err(core_error);
        }

        let import_preview = if let LibraryRead::ImportPreview { source_path } = &request.read {
            self.authorize_import_read(context).map_err(core_error)?;
            Some(import::prepare_preview(source_path))
        } else {
            None
        };
        if let Some(readers) = &self.readers {
            let profile_id = self.profile_id.clone();
            let library_id = self.library_id.clone();
            let context = context.clone();
            let page_search = self.page_search.clone();
            let document_runtime_cache = self.document_runtime_cache.clone();
            return readers
                .read_default(move |connection| {
                    let transaction = connection.unchecked_transaction()?;
                    let store_epoch = transaction
                        .query_row(
                            "SELECT store_epoch FROM block_store_metadata WHERE id = 1",
                            [],
                            |row| row.get::<_, String>(0),
                        )
                        .optional()?
                        .ok_or_else(|| {
                            StoreError::new(
                                StoreErrorCode::StoreCorrupt,
                                "Block store epoch is unavailable",
                                false,
                            )
                        })?;
                    let commit_seq = navigation::commit_head(&transaction)?;
                    let read = request.read;
                    let _stamp_read = read.clone();
                    let value = match read {
                        LibraryRead::Metadata => LibraryReadValue::Metadata {
                            profile_id,
                            library_id,
                            commit_seq,
                        },
                        LibraryRead::StructuralHistoryStates { tokens } => {
                            LibraryReadValue::StructuralHistoryStates {
                                items: structural_edit::read_history_states(
                                    &transaction,
                                    &library_id,
                                    &store_epoch,
                                    &tokens,
                                )?,
                            }
                        }
                        LibraryRead::BlockTransferPresentationPlan {
                            operation_id,
                            store_epoch: expected_store_epoch,
                            intent,
                        } => LibraryReadValue::BlockTransferPresentationPlan {
                            value: Box::new(block_transfer::plan_presentation(
                                &transaction,
                                document_runtime_cache.as_ref(),
                                &context,
                                &library_id,
                                &operation_id,
                                &expected_store_epoch,
                                &intent,
                            )?),
                        },
                        LibraryRead::PageLifecyclePreflight { page_id } => {
                            LibraryReadValue::PageLifecyclePreflight {
                                value: Box::new(page_lifecycle::read_preflight(
                                    &transaction,
                                    &library_id,
                                    &context,
                                    &page_id,
                                )?),
                            }
                        }
                        read if import::is_read(&read) => {
                            import::read(&transaction, &context, read, import_preview)?
                        }
                        read => navigation::read(
                            &transaction,
                            &library_id,
                            &store_epoch,
                            commit_seq,
                            &context,
                            &page_search,
                            read,
                        )?,
                    };

                    transaction.commit()?;
                    Ok(ModuleReadSnapshot {
                        contract_version: LIBRARY_CONTRACT_VERSION,
                        store_epoch: StoreEpoch(store_epoch),
                        commit_head: commit_seq,
                        value,
                    })
                })
                .map_err(core_error);
        }

        let value = match request.read {
            LibraryRead::Metadata => LibraryReadValue::Metadata {
                profile_id: self.profile_id.clone(),
                library_id: self.library_id.clone(),
                commit_seq: 0,
            },
            _ => {
                return Err(invalid_input(
                    "the Milestone 1 tracer supports metadata reads only",
                ));
            }
        };

        Ok(ModuleReadSnapshot {
            contract_version: LIBRARY_CONTRACT_VERSION,
            store_epoch: self.store_epoch.clone(),
            commit_head: 0,
            value,
        })
    }

    pub fn apply(
        &self,
        context: &BoundModuleContext,
        request: ModuleApplyRequest<LibraryIntent>,
    ) -> Result<LibraryApplyOutcome, CoreError> {
        nodex_core_contracts::remote_admission::authorize(context, &request.intent)?;
        self.validate_context(context)?;
        if request.contract_version != LIBRARY_CONTRACT_VERSION {
            return Err(invalid_input("unsupported Library contract version"));
        }
        if let LibraryIntent::ExecutePreparedAgentPageCopy {
            authorization,
            request: copy_request,
        } = request.intent.clone()
        {
            let writer = self
                .writer
                .as_ref()
                .ok_or_else(|| invalid_input("the Library tracer cannot execute Agent writes"))?;
            return agent_page_write::execute_page_copy(
                writer,
                &self.prepared_agent_operations,
                &self.profile_id,
                &self.library_id,
                context,
                request,
                *authorization,
                *copy_request,
                self.assets_root
                    .as_ref()
                    .expect("persistent Library has an assets root"),
            )
            .map_err(core_error);
        }
        if let LibraryIntent::ExecutePreparedAgentCreatePages {
            authorization,
            request: create_request,
        } = request.intent.clone()
        {
            let writer = self
                .writer
                .as_ref()
                .ok_or_else(|| invalid_input("the Library tracer cannot execute Agent writes"))?;
            let readers = self
                .readers
                .as_ref()
                .ok_or_else(|| invalid_input("the Library tracer cannot prepare Agent writes"))?;
            let cache = self
                .document_runtime_cache
                .as_ref()
                .ok_or_else(|| invalid_input("the Library tracer has no Document runtime cache"))?;
            return agent_page_create::execute_create_pages(
                writer,
                readers,
                cache,
                &self.prepared_agent_operations,
                &self.profile_id,
                &self.library_id,
                context,
                request,
                *authorization,
                *create_request,
            )
            .map_err(core_error);
        }
        if let LibraryIntent::ExecutePreparedAgentMovePages {
            authorization,
            request: move_request,
        } = request.intent.clone()
        {
            let writer = self
                .writer
                .as_ref()
                .ok_or_else(|| invalid_input("the Library tracer cannot execute Agent writes"))?;
            let readers = self
                .readers
                .as_ref()
                .ok_or_else(|| invalid_input("the Library tracer cannot prepare Agent writes"))?;
            let cache = self
                .document_runtime_cache
                .as_ref()
                .ok_or_else(|| invalid_input("the Library tracer has no Document runtime cache"))?;
            return agent_page_move::execute_move_pages(
                writer,
                readers,
                cache,
                &self.prepared_agent_operations,
                &self.profile_id,
                &self.library_id,
                context,
                request,
                *authorization,
                *move_request,
                self.assets_root
                    .as_ref()
                    .expect("persistent Library has an assets root"),
            )
            .map_err(core_error);
        }
        if let Some(writer) = &self.writer {
            let prepared_transfer =
                if let LibraryIntent::TransferBlocks { intent } = &request.intent {
                    let readers = self.readers.as_ref().ok_or_else(|| {
                        invalid_input("the Library tracer cannot prepare Block transfers")
                    })?;
                    let cache = self.document_runtime_cache.as_ref().ok_or_else(|| {
                        invalid_input("the Library tracer has no Document runtime cache")
                    })?;
                    let context = context.clone();
                    let library_id = self.library_id.clone();
                    let operation_id = request.operation_id.clone();
                    let store_epoch = request.store_epoch.0.clone();
                    let intent = intent.clone();
                    let cache = Arc::clone(cache);
                    let metrics = Arc::clone(&self.block_transfer_metrics);
                    readers
                        .read_default(move |connection| {
                            let transaction = connection.unchecked_transaction()?;
                            if !block_transfer::requires_preparation(
                                &transaction,
                                &context,
                                &operation_id,
                                &store_epoch,
                                &intent,
                            )? {
                                transaction.commit()?;
                                return Ok(None);
                            }
                            let prepared = block_transfer::prepare_for_apply(
                                &metrics,
                                &transaction,
                                Some(&cache),
                                &context,
                                &library_id,
                                &operation_id,
                                &store_epoch,
                                &intent,
                            )?;
                            transaction.commit()?;
                            Ok(Some(prepared))
                        })
                        .map_err(core_error)?
                } else {
                    None
                };
            let import_source =
                if let LibraryIntent::StartImport { source_path, .. } = &request.intent {
                    self.authorize_import_read(context).map_err(core_error)?;
                    Some(import::canonical_source(source_path).map_err(import::source_error))
                } else {
                    None
                };
            return mutation::apply(
                writer,
                &self.profile_id,
                &self.library_id,
                context,
                request,
                self.assets_root
                    .as_ref()
                    .expect("persistent Library has an assets root"),
                prepared_transfer,
                import_source,
            )
            .map_err(core_error);
        }
        Err(invalid_input("The Library tracer has no durable writer"))
    }

    pub fn invalidate_prepared_agent_operations(&self) -> Result<(), CoreError> {
        self.prepared_agent_operations
            .invalidate_all()
            .map_err(core_error)
    }

    pub fn prepared_agent_operation_count(&self) -> Result<usize, CoreError> {
        self.prepared_agent_operations
            .active_count()
            .map_err(core_error)
    }

    /// Publish at most one durable slice before yielding the Store writer.
    pub fn maintain_page_search(&self) -> Result<bool, CoreError> {
        let (Some(readers), Some(writer)) = (&self.readers, &self.writer) else {
            return Ok(false);
        };
        self.page_search_maintenance
            .lock()
            .map_err(|_| invalid_input("Page search maintenance is unavailable"))?
            .maintain(readers, writer)
            .map_err(core_error)
    }

    /// The server supplies OS liveness evidence for each Host process run;
    /// inactivity and subscription loss are deliberately not evidence that an
    /// editor lifetime has ended.
    pub fn maintain_editor_history_owners(
        &self,
        is_process_alive: impl Fn(nodex_platform::process::ProcessInstance) -> bool + Send + 'static,
    ) -> Result<bool, CoreError> {
        let Some(writer) = &self.writer else {
            return Ok(false);
        };
        let profile_id = self.profile_id.clone();
        let library_id = self.library_id.clone();
        let reap_cursor = Arc::clone(&self.editor_history_reap_cursor);
        let discovered = writer
            .call(move |connection| {
                let mut cursor = reap_cursor.lock().map_err(|_| {
                    StoreError::new(
                        StoreErrorCode::Internal,
                        "History cleanup cursor is unavailable",
                        false,
                    )
                })?;
                let (released, next_pid) =
                    crate::infrastructure::sqlite::with_immediate_transaction(
                        connection,
                        |transaction| {
                            structural_edit::history_owner::reap(
                                transaction,
                                &profile_id,
                                &library_id,
                                *cursor,
                                is_process_alive,
                            )
                        },
                    )?;
                *cursor = next_pid;
                Ok(released)
            })
            .map_err(core_error)?;
        let backfill_pending = writer
            .call(move |connection| {
                crate::infrastructure::sqlite::with_immediate_transaction(
                    connection,
                    |transaction| structural_edit::history_payload::backfill_one(transaction),
                )
            })
            .map_err(core_error)?;
        let transfer_import = writer
            .call(|connection| {
                crate::infrastructure::sqlite::with_immediate_transaction(
                    connection,
                    |transaction| block_transfer::history::import_one(transaction),
                )
            })
            .map_err(core_error)?;
        // Discovery, payload backfill, and release have separate writer admissions.
        // Interactive work can run between them, including during a large close.
        let profile_id = self.profile_id.clone();
        let library_id = self.library_id.clone();
        let slice = writer
            .call(move |connection| {
                crate::infrastructure::sqlite::with_immediate_transaction(
                    connection,
                    |transaction| {
                        structural_edit::history_owner::drain_cleanup(
                            transaction,
                            &profile_id,
                            &library_id,
                        )
                    },
                )
            })
            .map_err(core_error)?;
        tracing::debug!(
            subsystem = "editor_history",
            recipes = slice.recipes,
            roots = slice.roots,
            local_sets = slice.local_sets,
            bytes = slice.bytes,
            pending = slice.pending,
            "History cleanup slice committed"
        );
        let payload = writer
            .call(move |connection| {
                crate::infrastructure::sqlite::with_immediate_transaction(
                    connection,
                    |transaction| {
                        let now_ms = transaction.query_row(
                            "SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER)",
                            [],
                            |row| row.get(0),
                        )?;
                        structural_edit::history_payload::collect_one(transaction, now_ms)
                    },
                )
            })
            .map_err(core_error)?;
        tracing::debug!(
            subsystem = "editor_history",
            bytes = payload.bytes,
            "History payload cleanup slice committed"
        );
        let ledger_backfill = writer
            .call(|connection| {
                crate::infrastructure::sqlite::with_immediate_transaction(
                    connection,
                    |transaction| mutation_ledger::backfill_one(transaction),
                )
            })
            .map_err(core_error)?;
        let ledger = writer
            .call(|connection| {
                crate::infrastructure::sqlite::with_immediate_transaction(
                    connection,
                    |transaction| {
                        let now_ms = transaction.query_row(
                            "SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER)",
                            [],
                            |row| row.get(0),
                        )?;
                        mutation_ledger::collect_one(transaction, now_ms)
                    },
                )
            })
            .map_err(core_error)?;
        tracing::debug!(
            subsystem = "editor_history",
            bytes = ledger.bytes,
            "Legacy ledger body cleanup committed"
        );
        Ok(discovered != 0
            || slice.pending
            || backfill_pending
            || transfer_import
            || payload.pending
            || ledger_backfill
            || ledger.pending)
    }

    pub fn prepared_agent_operation_registry(&self) -> PreparedAgentOperationRegistry {
        self.prepared_agent_operations.clone()
    }

    pub fn search_snapshot_lease_registry(&self) -> Option<LibrarySearchSnapshotLeaseRegistry> {
        self.search_snapshots.clone()
    }

    fn validate_context(&self, context: &BoundModuleContext) -> Result<(), CoreError> {
        if context.profile_id.0 == self.profile_id && context.library_id.0 == self.library_id {
            return Ok(());
        }
        Err(CoreError {
            code: CoreErrorCode::Unauthorized,
            message: "bound Adapter identity does not match this Library".to_owned(),
            retryable: false,
            recovery: CoreErrorRecovery::None,
        })
    }
}

/// An offline replacement must publish every dormant source before ending old
/// retention. Each legacy artifact remains a separately resumable transaction.
pub(crate) fn prepare_editor_history_replacement(
    connection: &mut rusqlite::Connection,
) -> Result<(), StoreError> {
    while crate::infrastructure::sqlite::with_immediate_transaction(connection, |transaction| {
        prepare_editor_history_replacement_step(transaction)
    })? {}
    Ok(())
}

/// Publishes one retained source within the caller's transaction before an epoch transition.
pub(crate) fn prepare_editor_history_replacement_step(
    connection: &rusqlite::Connection,
) -> Result<bool, StoreError> {
    structural_edit::history_payload::backfill_one(connection)
}

pub(crate) fn discard_replaced_editor_history(
    connection: &rusqlite::Connection,
) -> Result<(), StoreError> {
    structural_edit::history_owner::discard_replaced(connection)
}

impl Default for LibraryModule {
    fn default() -> Self {
        Self::tracer(
            "probe-profile".to_owned(),
            "probe-library".to_owned(),
            StoreEpoch("probe-epoch".to_owned()),
        )
    }
}

fn invalid_input(message: &str) -> CoreError {
    CoreError {
        code: CoreErrorCode::InvalidInput,
        message: message.to_owned(),
        retryable: false,
        recovery: CoreErrorRecovery::None,
    }
}

fn core_error(error: StoreError) -> CoreError {
    let code = match error.code {
        StoreErrorCode::InvalidInput => CoreErrorCode::InvalidInput,
        StoreErrorCode::NotFound => CoreErrorCode::NotFound,
        StoreErrorCode::PatchNotFound => CoreErrorCode::PatchNotFound,
        StoreErrorCode::PatchAmbiguous => CoreErrorCode::PatchAmbiguous,
        StoreErrorCode::PatchOverlap => CoreErrorCode::PatchOverlap,
        StoreErrorCode::StaleStoreEpoch => CoreErrorCode::StaleStoreEpoch,
        StoreErrorCode::Conflict => CoreErrorCode::Conflict,
        StoreErrorCode::HeadConflict => CoreErrorCode::HeadConflict,
        StoreErrorCode::RevisionConflict => CoreErrorCode::RevisionConflict,
        StoreErrorCode::IdempotencyKeyReused => CoreErrorCode::IdempotencyKeyReused,
        StoreErrorCode::IdempotencyWindowExpired => CoreErrorCode::IdempotencyWindowExpired,
        StoreErrorCode::LegacyIdempotencyUnavailable => CoreErrorCode::LegacyIdempotencyUnavailable,
        StoreErrorCode::ProtectedOwnerDeletion => CoreErrorCode::ProtectedOwnerDeletion,
        StoreErrorCode::UnsupportedSchema => CoreErrorCode::SchemaUnsupported,
        StoreErrorCode::StoreCorrupt => CoreErrorCode::StoreCorrupt,
        StoreErrorCode::MaintenanceInProgress => CoreErrorCode::MaintenanceInProgress,
        StoreErrorCode::ResourceExhausted => CoreErrorCode::ResourceExhausted,
        StoreErrorCode::Unauthorized => CoreErrorCode::Unauthorized,
        StoreErrorCode::WriterQueueFull | StoreErrorCode::ReaderPoolTimeout => {
            CoreErrorCode::Overloaded
        }
        StoreErrorCode::QueryCancelled => CoreErrorCode::Cancelled,
        StoreErrorCode::DeadlineExceeded => CoreErrorCode::DeadlineExceeded,
        StoreErrorCode::WriterClosed
        | StoreErrorCode::SqliteBusy
        | StoreErrorCode::SqliteFailure
        | StoreErrorCode::Internal => CoreErrorCode::CoreUnavailable,
        StoreErrorCode::GenerationConflict => CoreErrorCode::GenerationConflict,
        StoreErrorCode::MissingDependencies => CoreErrorCode::DocumentUpdateMissingDependencies,
        StoreErrorCode::MaterializationStale => CoreErrorCode::MaterializationStale,
        StoreErrorCode::AlreadyOwned
        | StoreErrorCode::InvalidProfile
        | StoreErrorCode::RuntimeIncompatible => CoreErrorCode::SchemaUnsupported,
    };
    CoreError {
        code,
        message: error.message,
        retryable: error.retryable,
        recovery: error.recovery.unwrap_or(CoreErrorRecovery::None),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    mod agent_surface;
    mod effective_view_query;
    mod manual_order;
    mod projectless_agent_authority;
    mod query;
    use nodex_core_contracts::agent::{AgentExecutionAuthorization, AgentTurnProvenance};
    use nodex_core_contracts::collection::CollectionWindowRequest;
    use nodex_core_contracts::database::{
        DatabaseIntent, DatabaseListMoveTarget, DatabaseListProjectionExpectation,
        DatabaseListProjectionRow, DatabasePagePropertyAddress, DatabasePropertyValueEdit,
        DatabasePropertyValueInput, DatabasePropertyValueMutation, DatabaseRead, DatabaseReadValue,
        DatabaseViewGroupOverrideInput, DatabaseViewLayout, DatabaseViewLayoutDisplayOverrideInput,
        DatabaseViewNullOrderInput, DatabaseViewPreferencesOverrideInput,
        DatabaseViewPresentationOverrideInput, DatabaseViewReadTarget,
        DatabaseViewRulesOverrideInput, DatabaseViewSortDirectionInput, DatabaseViewSortFieldInput,
        DatabaseViewSortInput,
    };
    use nodex_core_contracts::document::{
        DocumentBlockOperation as ContractDocumentBlockOperation, DocumentBlockUpdatePatch,
        DocumentOptionalValue, OwnedDocumentIntent,
    };
    use nodex_core_contracts::library::{
        LibraryBlockLocation, LibraryBlockPropertyFieldMutation, LibraryBlockPropertyMutation,
        LibraryBlockPropertyMutationErrorCode, LibraryBlockPropertyMutationOutcome,
        LibraryBlockTransferDataSourcePlacement, LibraryBlockTransferDocumentHead,
        LibraryBlockTransferLogicalIntent, LibraryBlockTransferMode, LibraryBlockTransferSource,
        LibraryBlockTransferTarget, LibraryDocumentHead, LibraryMoveDestinationScope,
        LibraryNavigationParent, LibraryPageCopyValue, LibraryPageLifecycleMutation,
        LibraryPageLifecycleState, LibraryPageLifecycleTagOption,
        LibraryPageLifecycleViewPlacement, LibraryPagePrepareKind, LibraryPageProjectionFileKind,
        LibraryPageReferenceMatchSource, LibraryPageRelocationDestinationScope,
        LibraryPageSearchMatch, LibraryPageWorkflowStatus, LibraryPageWriteDestination,
        LibraryWriteParent,
    };
    use nodex_core_contracts::workspace::{
        PROJECT_WORKSPACE_CONTRACT_VERSION, ProjectWorkspaceIntent, ProjectWorkspaceThreadPatch,
        ProjectWorkspaceTurnAuthority,
    };
    use nodex_core_contracts::{
        AdapterKind, DATABASE_CONTRACT_VERSION, DeliveryAtomKind, LibraryId, LocalProjectionPatch,
        LocalProjectionScope, OWNED_DOCUMENT_CONTRACT_VERSION, ProfileId, ProjectId,
    };
    use nodex_platform::test_support::tempdir;
    use rusqlite::params;
    use sha2::{Digest, Sha256};

    use crate::database::DatabaseModule;
    use crate::document::OwnedDocumentModule;
    use crate::infrastructure::local_commit;
    use crate::infrastructure::sqlite::with_immediate_transaction;
    use crate::infrastructure::store::SqliteStoreKernel;
    use crate::workspace::ProjectWorkspaceModule;

    use super::*;

    const NOW: &str = "2026-08-16T00:00:00.000Z";

    fn context() -> BoundModuleContext {
        BoundModuleContext {
            actor: nodex_core_contracts::Actor::Service {
                kind: nodex_core_contracts::ServiceKind::Maintenance,
            },
            authorizing_member_id: None,
            editor_history_owner: None,
            principal: None,
            agent_attribution: None,
            profile_id: ProfileId("profile-1".to_owned()),
            library_id: LibraryId("library-1".to_owned()),
            project_id: None,
            connection_id: "connection-1".to_owned(),
            adapter: AdapterKind::Test,
        }
    }

    fn prepare_page_move_etag(
        module: &LibraryModule,
        context: &BoundModuleContext,
        page_id: &str,
    ) -> String {
        let prepared = module
            .read(
                context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageProjectionFile {
                        page_id: page_id.to_owned(),
                        file_kind: LibraryPageProjectionFileKind::MetaYaml,
                        prepare: Some(LibraryPagePrepareKind::PageMove { view_id: None }),
                    },
                },
            )
            .expect("prepare Page move");
        let LibraryReadValue::PageProjectionFile { value } = prepared.value else {
            panic!("Page move preparation")
        };
        value
            .validators
            .move_etag
            .expect("Page move preparation ETag")
    }

    fn transfer_request(
        operation_id: &str,
        intent: LibraryBlockTransferLogicalIntent,
    ) -> ModuleApplyRequest<LibraryIntent> {
        ModuleApplyRequest {
            contract_version: LIBRARY_CONTRACT_VERSION,
            operation_id: operation_id.to_owned(),
            store_epoch: StoreEpoch("epoch-1".to_owned()),
            intent: LibraryIntent::TransferBlocks { intent },
        }
    }

    fn document_heads(
        kernel: &SqliteStoreKernel,
        document_ids: &[&str],
    ) -> Vec<LibraryBlockTransferDocumentHead> {
        kernel
            .readers()
            .read_default(|connection| {
                document_ids
                    .iter()
                    .map(|document_id| {
                        connection.query_row(
                            "SELECT generation, head_seq FROM documents WHERE id = ?1",
                            [document_id],
                            |row| {
                                Ok(LibraryBlockTransferDocumentHead {
                                    document_id: (*document_id).to_owned(),
                                    generation: row.get(0)?,
                                    expected_head_seq: row.get(1)?,
                                })
                            },
                        )
                    })
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(Into::into)
            })
            .expect("current Document heads")
    }

    #[test]
    fn library_page_lifecycle_without_project_is_atomic_and_replayable() {
        const NOW: &str = "2026-07-20T06:40:00.000Z";
        const PAGE_A: &str = "page:lifecycle-a";
        const PAGE_B: &str = "page:lifecycle-b";
        let persistent_context = BoundModuleContext {
            actor: nodex_core_contracts::Actor::Service {
                kind: nodex_core_contracts::ServiceKind::Maintenance,
            },
            authorizing_member_id: None,
            editor_history_owner: None,
            principal: None,
            agent_attribution: None,
            profile_id: ProfileId("profile-1".to_owned()),
            library_id: LibraryId("library-1".to_owned()),
            project_id: None,
            connection_id: "connection:page-lifecycle".to_owned(),
            adapter: AdapterKind::Test,
        };
        let directory = tempdir().expect("Profile");
        let home = directory.path().canonicalize().expect("absolute Profile");
        let kernel = SqliteStoreKernel::open_test(&home).expect("fresh store");
        kernel
            .writer()
            .call(|connection| {
                with_immediate_transaction(connection, |transaction| {
                    transaction.execute(
                        "INSERT INTO profiles(id, created_at, updated_at) VALUES ('profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO libraries(id, profile_id, created_at, updated_at) \
                         VALUES ('library-1', 'profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) \
                         VALUES (1, 'epoch-1', ?1, ?1)",
                        [NOW],
                    )?;
                    Ok(())
                })
            })
            .expect("seed Library");
        let module = LibraryModule::new("profile-1", "library-1", &kernel);
        for (page_id, document_id) in [
            (PAGE_A, "document:lifecycle-a"),
            (PAGE_B, "document:lifecycle-b"),
        ] {
            module
                .apply(
                    &persistent_context,
                    ModuleApplyRequest {
                        contract_version: LIBRARY_CONTRACT_VERSION,
                        operation_id: format!("create:{page_id}"),
                        store_epoch: StoreEpoch("epoch-1".to_owned()),
                        intent: LibraryIntent::CreatePage {
                            page_id: page_id.to_owned(),
                            document_id: document_id.to_owned(),
                            title: page_id.to_owned(),
                            parent: LibraryWriteParent::Library { before: None },
                        },
                    },
                )
                .expect("create Page");
        }

        let LibraryReadValue::PageLifecyclePreflight { value } = module
            .read(
                &persistent_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageLifecyclePreflight {
                        page_id: PAGE_A.to_owned(),
                    },
                },
            )
            .expect("Library lifecycle preflight")
            .value
        else {
            panic!("Library lifecycle preflight variant")
        };
        assert!(value.default_view.is_null());
        assert!(value.tags_property.is_null());
        assert_eq!(value.page.expect("Page metadata").metadata_revision, 1);

        let archive_request = ModuleApplyRequest {
            contract_version: LIBRARY_CONTRACT_VERSION,
            operation_id: "lifecycle:archive-a".to_owned(),
            store_epoch: StoreEpoch("epoch-1".to_owned()),
            intent: LibraryIntent::ApplyPageLifecycle {
                mutation: Box::new(LibraryPageLifecycleMutation::ArchivePage {
                    page_id: PAGE_A.to_owned(),
                    expected_metadata_revision: 1,
                }),
            },
        };
        let archived = module
            .apply(&persistent_context, archive_request.clone())
            .expect("archive Page");
        let archive_receipt = archived
            .committed
            .value
            .page_lifecycle
            .as_ref()
            .expect("Page lifecycle receipt");
        assert_eq!(
            archive_receipt.lifecycle,
            LibraryPageLifecycleState::Archived
        );
        assert_eq!(archive_receipt.metadata_revision, 2);
        assert!(archived.event.is_some());
        let replay = module
            .apply(&persistent_context, archive_request)
            .expect("replay archive");
        assert!(replay.committed.receipt.mutation.duplicate);
        assert!(replay.event.is_none());

        let unarchived = module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "lifecycle:unarchive-a".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::ApplyPageLifecycle {
                        mutation: Box::new(LibraryPageLifecycleMutation::UnarchivePage {
                            page_id: PAGE_A.to_owned(),
                            expected_metadata_revision: 2,
                        }),
                    },
                },
            )
            .expect("unarchive Page");
        assert_eq!(
            unarchived
                .committed
                .value
                .page_lifecycle
                .expect("Page lifecycle receipt")
                .metadata_revision,
            3
        );

        let moved = module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "lifecycle:move-b".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::ApplyPageLifecycle {
                        mutation: Box::new(LibraryPageLifecycleMutation::MovePageInLibrary {
                            page_id: PAGE_B.to_owned(),
                            expected_parent_revision: 1,
                            before_block_id: Some(PAGE_A.to_owned()),
                        }),
                    },
                },
            )
            .expect("move Page in Library");
        assert_eq!(
            moved
                .committed
                .value
                .page_lifecycle
                .expect("Page lifecycle receipt")
                .parent_revision,
            2
        );
        kernel
            .writer()
            .call(|connection| {
                let revisions = connection.query_row(
                    "SELECT block.placement_revision, projection.placement_revision \
                     FROM blocks block \
                     JOIN page_read_model projection ON projection.page_block_id = block.id \
                     WHERE block.id = ?1",
                    [PAGE_B],
                    |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
                )?;
                assert_eq!(revisions, (2, 2));
                let order = connection
                    .prepare(
                        "SELECT block_id FROM library_block_placements \
                         WHERE library_id = 'library-1' ORDER BY rank_key, block_id",
                    )?
                    .query_map([], |row| row.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                assert_eq!(order, vec![PAGE_B.to_owned(), PAGE_A.to_owned()]);
                Ok(())
            })
            .expect("Page lifecycle projections remain synchronized");

        let delete_request = ModuleApplyRequest {
            contract_version: LIBRARY_CONTRACT_VERSION,
            operation_id: "lifecycle:delete-a".to_owned(),
            store_epoch: StoreEpoch("epoch-1".to_owned()),
            intent: LibraryIntent::ApplyPageLifecycle {
                mutation: Box::new(LibraryPageLifecycleMutation::DeletePage {
                    page_id: PAGE_A.to_owned(),
                    expected_metadata_revision: 3,
                    expected_parent_revision: 1,
                    parent_document_head: None,
                }),
            },
        };
        let deleted = module
            .apply(&persistent_context, delete_request.clone())
            .expect("delete Page");
        let delete_receipt = deleted
            .committed
            .value
            .page_lifecycle
            .expect("Page delete receipt");
        assert_eq!(delete_receipt.lifecycle, LibraryPageLifecycleState::Deleted);
        assert_eq!(delete_receipt.metadata_revision, 4);
        assert_eq!(delete_receipt.parent_revision, 2);
        assert!(
            delete_receipt
                .delete_evidence
                .as_ref()
                .is_some_and(|evidence| !evidence.tombstoned_blocks.is_empty())
        );
        let restored = module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "lifecycle:restore-a".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::ApplyPageLifecycle {
                        mutation: Box::new(LibraryPageLifecycleMutation::RestorePage {
                            page_id: PAGE_A.to_owned(),
                            delete_operation_id: "lifecycle:delete-a".to_owned(),
                            expected_metadata_revision: 4,
                            expected_parent_revision: 2,
                            parent_document_head: None,
                            membership: None,
                            before_block_id: Some(PAGE_B.to_owned()),
                        }),
                    },
                },
            )
            .expect("restore Page");
        let restore_receipt = restored
            .committed
            .value
            .page_lifecycle
            .expect("Page restore receipt");
        assert_eq!(restore_receipt.lifecycle, LibraryPageLifecycleState::Active);
        assert_eq!(restore_receipt.metadata_revision, 5);
        assert_eq!(restore_receipt.parent_revision, 3);
        assert!(restore_receipt.library_rank_key.is_some());
        let replayed_delete = module
            .apply(&persistent_context, delete_request)
            .expect("delete receipt replays after restore");
        assert!(replayed_delete.committed.receipt.mutation.duplicate);
        assert_eq!(
            replayed_delete
                .committed
                .value
                .page_lifecycle
                .expect("replayed delete receipt")
                .lifecycle,
            LibraryPageLifecycleState::Deleted
        );
        kernel
            .writer()
            .call(|connection| {
                let non_active = connection.query_row(
                    "SELECT count(*) FROM document_block_index index_row \
                     JOIN blocks block ON block.id = index_row.block_id \
                     WHERE index_row.document_id = 'document:lifecycle-a' \
                       AND block.lifecycle <> 'active'",
                    [],
                    |row| row.get::<_, i64>(0),
                )?;
                assert_eq!(non_active, 0);
                Ok(())
            })
            .expect("restore revives the indexed Page closure");

        let stale = module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "lifecycle:stale".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::ApplyPageLifecycle {
                        mutation: Box::new(LibraryPageLifecycleMutation::ArchivePage {
                            page_id: PAGE_B.to_owned(),
                            expected_metadata_revision: 99,
                        }),
                    },
                },
            )
            .expect_err("stale lifecycle write");
        assert_eq!(stale.code, CoreErrorCode::RevisionConflict);
        let duplicate_request = ModuleApplyRequest {
            contract_version: LIBRARY_CONTRACT_VERSION,
            operation_id: "lifecycle:duplicate-b-without-project".to_owned(),
            store_epoch: StoreEpoch("epoch-1".to_owned()),
            intent: LibraryIntent::DuplicatePage {
                source_page_id: PAGE_B.to_owned(),
                destination: Some(
                    nodex_core_contracts::library::LibraryPageWriteDestination::Library {
                        at: None,
                    },
                ),
            },
        };
        let duplicate = module
            .apply(&persistent_context, duplicate_request.clone())
            .expect("duplicate into explicit Library destination without Project");
        let copied = duplicate
            .committed
            .value
            .page_copy
            .expect("Page copy receipt");
        assert_eq!(copied.source_page_id, PAGE_B);
        assert_ne!(copied.page_id, PAGE_B);
        let replay = module
            .apply(&persistent_context, duplicate_request)
            .expect("replay exact duplicate");
        assert!(replay.committed.receipt.mutation.duplicate);
        assert_eq!(
            replay
                .committed
                .value
                .page_copy
                .expect("replayed copy receipt")
                .page_id,
            copied.page_id
        );
    }

    #[test]
    fn persistent_page_lifecycle_create_commits_document_database_and_projection_authority_once() {
        for project_id in [Some(ProjectId("project-1".to_owned())), None] {
            assert_persistent_page_create(project_id);
        }
    }

    fn assert_persistent_page_create(project_id: Option<ProjectId>) {
        const NOW: &str = "2026-07-20T08:10:00.000Z";
        const DATABASE: &str = "019b1000-0000-7000-8000-000000000001";
        const SOURCE: &str = "019b1000-0000-7000-8000-000000000002";
        const VIEW: &str = "019b1000-0000-7000-8000-000000000003";
        const PAGE: &str = "019b1000-0000-7000-8000-000000000004";
        const REBALANCED_PAGE: &str = "019b1000-0000-7000-8000-000000000005";
        const SORTED_PAGE: &str = "019b1000-0000-7000-8000-000000000006";
        const UNSORTED_PAGE: &str = "019b1000-0000-7000-8000-000000000007";
        let persistent_context = BoundModuleContext {
            actor: nodex_core_contracts::Actor::Service {
                kind: nodex_core_contracts::ServiceKind::Maintenance,
            },
            authorizing_member_id: None,
            editor_history_owner: None,
            principal: None,
            agent_attribution: None,
            profile_id: ProfileId("profile-1".to_owned()),
            library_id: LibraryId("library-1".to_owned()),
            project_id,
            connection_id: "connection:page-lifecycle-create".to_owned(),
            adapter: AdapterKind::Test,
        };
        let directory = tempdir().expect("Profile");
        let home = directory.path().canonicalize().expect("absolute Profile");
        let kernel = SqliteStoreKernel::open_test(&home).expect("fresh store");
        kernel
            .writer()
            .call(|connection| {
                with_immediate_transaction(connection, |transaction| {
                    transaction.execute(
                        "INSERT INTO profiles(id, created_at, updated_at) VALUES ('profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO libraries(id, profile_id, created_at, updated_at) \
                         VALUES ('library-1', 'profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO projects(id, library_id, name, created, updated) \
                         VALUES ('project-1', 'library-1', 'Lifecycle create', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) \
                         VALUES (1, 'epoch-1', ?1, ?1)",
                        [NOW],
                    )?;
                    Ok(())
                })
            })
            .expect("seed Library");
        let module = LibraryModule::new("profile-1", "library-1", &kernel);
        module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "create:default-database".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::CreateDatabase {
                        include_status: None,
                        database_id: DATABASE.to_owned(),
                        data_source_id: SOURCE.to_owned(),
                        view_id: VIEW.to_owned(),
                        name: "Tasks".to_owned(),
                        parent: LibraryWriteParent::Library { before: None },
                    },
                },
            )
            .expect("create default Database");
        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE projects SET database_block_id = ?1 WHERE id = 'project-1'",
                    [DATABASE],
                )?;
                connection.execute(
                    "UPDATE data_source_properties SET lifecycle = 'deleted' \
                     WHERE data_source_id = ?1 AND id IN ('due_date', 'assignee')",
                    [SOURCE],
                )?;
                Ok(())
            })
            .expect("bind default Database");
        let create_request = ModuleApplyRequest {
            contract_version: LIBRARY_CONTRACT_VERSION,
            operation_id: "lifecycle:create-page".to_owned(),
            store_epoch: StoreEpoch("epoch-1".to_owned()),
            intent: LibraryIntent::ApplyPageLifecycle {
                mutation: Box::new(LibraryPageLifecycleMutation::CreatePage {
                    page_id: PAGE.to_owned(),
                    title: "Native lifecycle".to_owned(),
                    rich_title: None,
                    markdown: "Native body".to_owned(),
                    status: Some(LibraryPageWorkflowStatus::Triage),
                    priority: None,
                    estimate: None,
                    due_date: None,
                    scheduled_start: None,
                    scheduled_end: None,
                    is_all_day: false,
                    recurrence: None,
                    reminders: Vec::new(),
                    schedule_timezone: None,
                    assignee: None,
                    run_in_target: "localProject".to_owned(),
                    run_in_local_path: None,
                    run_in_base_branch: None,
                    run_in_worktree_path: None,
                    run_in_environment_path: None,
                    before_block_id: None,
                    view_placement: LibraryPageLifecycleViewPlacement::End,
                    data_source_id: SOURCE.to_owned(),
                    tag_option_ids: vec!["o_CCCCCCCC".to_owned()],
                    new_tag_options: vec![LibraryPageLifecycleTagOption {
                        option_id: "o_CCCCCCCC".to_owned(),
                        name: "Native".to_owned(),
                    }],
                    expected_tags_property_revision: 1,
                }),
            },
        };
        let created = module
            .apply(&persistent_context, create_request.clone())
            .expect("create Data Source Page");
        let receipt = created
            .committed
            .value
            .page_lifecycle
            .as_ref()
            .expect("Page create receipt");
        assert_eq!(receipt.page_id, PAGE);
        assert_eq!(receipt.database_id.as_deref(), Some(DATABASE));
        assert_eq!(receipt.data_source_id.as_deref(), Some(SOURCE));
        assert_eq!(receipt.view_id.as_deref(), Some(VIEW));
        assert!(!receipt.created_block_ids.is_empty());
        assert_eq!(receipt.created_tag_option_ids, vec!["o_CCCCCCCC"]);
        let create_commit = kernel
            .readers()
            .read_default(|connection| {
                local_commit::read_manifest(connection, created.committed.commit_seq)
            })
            .expect("Page create CommitManifest");
        let create_view_effect = create_commit
            .projection_effects
            .iter()
            .find(|effect| {
                matches!(
                    &effect.scope.scope,
                    LocalProjectionScope::DatabaseView { view_id, .. } if view_id == VIEW
                )
            })
            .expect("exact primary View projection effect");
        assert!(create_view_effect.requires_read_at_least);
        let Some(LocalProjectionPatch::DatabaseRowUpsert { row, .. }) = &create_view_effect.patch
        else {
            panic!("exact primary View row patch");
        };
        assert_eq!(row.page_id, PAGE);
        assert_eq!(row.position_order, Some(0));
        assert_eq!(
            row.database_values.get("tags"),
            Some(&serde_json::json!(["o_CCCCCCCC"]))
        );
        assert!(create_commit.projection_effects.iter().any(|effect| {
            matches!(
                &effect.scope.scope,
                LocalProjectionScope::PageDetailDataSource { data_source_id, .. }
                    if data_source_id == SOURCE
            )
        }));
        let replay = module
            .apply(&persistent_context, create_request.clone())
            .expect("replay Page create");
        assert!(replay.committed.receipt.mutation.duplicate);
        assert!(replay.event.is_none());
        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE database_view_order_rows SET rank_key = 'ffffffffffffffffffffffffffffffff'
                     WHERE view_id = ?1 AND page_block_id = ?2
                       AND generation = (SELECT active_generation FROM database_view_order_state WHERE view_id = ?1)",
                    params![VIEW, PAGE],
                )?;
                Ok(())
            })
            .expect("exhaust create rank space");
        let create_next_page = |next_page_id: &str, next_title: &str| {
            let mut request = create_request.clone();
            request.operation_id = format!("lifecycle:create:{}", next_title.to_lowercase());
            let LibraryIntent::ApplyPageLifecycle { mutation } = &mut request.intent else {
                panic!("Page lifecycle create request");
            };
            let LibraryPageLifecycleMutation::CreatePage {
                page_id,
                title,
                new_tag_options,
                expected_tags_property_revision,
                ..
            } = mutation.as_mut()
            else {
                panic!("Create Page mutation");
            };
            *page_id = next_page_id.to_owned();
            *title = next_title.to_owned();
            new_tag_options.clear();
            *expected_tags_property_revision = 2;
            module
                .apply(&persistent_context, request)
                .expect("create the next Page")
        };
        let rebalanced = create_next_page(REBALANCED_PAGE, "Rebalanced lifecycle");
        let rebalance_commit = kernel
            .readers()
            .read_default(|connection| {
                local_commit::read_manifest(connection, rebalanced.committed.commit_seq)
            })
            .expect("rebalanced Page create CommitManifest");
        let rebalance_view_effect = rebalance_commit
            .projection_effects
            .iter()
            .find(|effect| {
                matches!(
                    &effect.scope.scope,
                    LocalProjectionScope::DatabaseView { view_id, .. } if view_id == VIEW
                )
            })
            .expect("rebalanced View projection effect");
        assert!(rebalance_view_effect.requires_read_at_least);
        let Some(LocalProjectionPatch::DatabaseRowUpsert { row, .. }) =
            &rebalance_view_effect.patch
        else {
            panic!("new Page remains eligible for one exact row patch");
        };
        assert_eq!(row.page_id, REBALANCED_PAGE);
        assert_eq!(row.position_order, Some(1));
        let database = DatabaseModule::new("profile-1", "library-1", &kernel);
        let view_page_ids = || {
            let snapshot = database
                .read(
                    &persistent_context,
                    ModuleReadRequest {
                        contract_version: DATABASE_CONTRACT_VERSION,
                        read: DatabaseRead::ViewWindow {
                            search_query: None,
                            target: DatabaseViewReadTarget::View {
                                view_id: VIEW.to_owned(),
                            },
                            window: Default::default(),
                            group_scope: None,
                        },
                    },
                )
                .expect("read canonical View order");
            let DatabaseReadValue::ViewWindow { value: window } = snapshot.value else {
                panic!("View window");
            };
            window
                .rows
                .items
                .into_iter()
                .map(|row| row.page_id)
                .collect::<Vec<_>>()
        };
        assert_eq!(view_page_ids(), [PAGE, REBALANCED_PAGE]);

        // The default View is a Board whose rules anyone may save for everyone, like any other View.
        let save_board_rules = |sorts: &'static str, property_filters: &'static str| {
            kernel
                .writer()
                .call(move |connection| {
                    connection.execute(
                        "UPDATE database_views SET layout = 'board', config_json = json_set( \
                             config_json, '$.rules.sorts', json(?2), \
                             '$.rules.propertyFilters', json(?3)) \
                         WHERE id = ?1",
                        params![VIEW, sorts, property_filters],
                    )?;
                    Ok(())
                })
                .expect("save default Board rules");
        };
        save_board_rules(
            r#"[{"field":{"kind":"title"},"direction":"desc","nulls":"last"}]"#,
            r#"[{"filterId":"filter:tags","clause":{"kind":"clause","propertyId":"tags","operator":"multi_select_contains","value":"o_CCCCCCCC"}}]"#,
        );
        create_next_page(SORTED_PAGE, "Sorted lifecycle");
        assert_eq!(view_page_ids(), [SORTED_PAGE, REBALANCED_PAGE, PAGE]);

        // Clearing the last sort is manual order again, so the new row needs no View read.
        save_board_rules("[]", "[]");
        let unsorted = create_next_page(UNSORTED_PAGE, "Unsorted lifecycle");
        let unsorted_commit = kernel
            .readers()
            .read_default(|connection| {
                local_commit::read_manifest(connection, unsorted.committed.commit_seq)
            })
            .expect("unsorted Page create CommitManifest");
        assert!(unsorted_commit.projection_effects.iter().any(|effect| {
            matches!(
                &effect.patch,
                Some(LocalProjectionPatch::DatabaseRowUpsert { row, .. })
                    if row.page_id == UNSORTED_PAGE && row.position_order == Some(3)
            )
        }));
        assert_eq!(
            view_page_ids(),
            [PAGE, REBALANCED_PAGE, SORTED_PAGE, UNSORTED_PAGE]
        );
        let LibraryReadValue::PageContent { value } = module
            .read(
                &persistent_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageContent {
                        page_id: PAGE.to_owned(),
                    },
                },
            )
            .expect("read created Page content")
            .value
        else {
            panic!("Page content");
        };
        assert_eq!(value.title, "Native lifecycle");
        assert_eq!(value.body_markdown, "Native body");
        let LibraryReadValue::PageProjectionFile { value: body_file } = module
            .read(
                &persistent_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageProjectionFile {
                        page_id: PAGE.to_owned(),
                        file_kind: LibraryPageProjectionFileKind::BodyMarkdown,
                        prepare: None,
                    },
                },
            )
            .expect("read canonical Page body file")
            .value
        else {
            panic!("Page body file");
        };
        assert_eq!(body_file.content, "Native body\n");
        assert!(body_file.metadata.is_none());
        assert!(body_file.validators.title_etag.is_some());
        assert!(body_file.validators.body_etag.is_some());
        assert_eq!(body_file.validators.page_etag, None);

        let LibraryReadValue::PageProjectionFile { value: meta_file } = module
            .read(
                &persistent_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageProjectionFile {
                        page_id: PAGE.to_owned(),
                        file_kind: LibraryPageProjectionFileKind::MetaYaml,
                        prepare: Some(LibraryPagePrepareKind::TitleSet),
                    },
                },
            )
            .expect("read canonical Page metadata file")
            .value
        else {
            panic!("Page metadata file");
        };
        assert_eq!(meta_file.version, 2);
        assert_eq!(meta_file.page_key, None);
        let metadata = meta_file.metadata.expect("typed Page metadata");
        assert_eq!(metadata.page_key, None);
        assert_eq!(metadata.title_markdown, "Native lifecycle");
        assert!(metadata.schedule.is_none());
        assert!(metadata.properties.iter().any(|property| {
            property.property_id == "status"
                && matches!(
                    &property.value,
                    nodex_core_contracts::library::ProjectedPropertyValueV1::Identity(value)
                        if value.id == "triage" && value.name == "Triage"
                )
        }));
        assert!(
            !metadata
                .properties
                .iter()
                .any(|property| { property.property_id == "due_date" })
        );
        assert!(meta_file.content.starts_with(&format!(
            "id: \"{PAGE}\"\npage_key: null\ntitle: \"Native lifecycle\"\nproperties:\n"
        )));
        assert!(meta_file.content.ends_with("schedule: null\n"));
        assert!(meta_file.validators.title_etag.is_some());
        assert_eq!(
            meta_file.validators.body_etag,
            body_file.validators.body_etag
        );
        assert_eq!(
            meta_file.validators.title_etag,
            body_file.validators.title_etag
        );
        assert_eq!(meta_file.validators.page_etag, None);

        let invalid_prepare = module
            .read(
                &persistent_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageProjectionFile {
                        page_id: PAGE.to_owned(),
                        file_kind: LibraryPageProjectionFileKind::BodyMarkdown,
                        prepare: Some(LibraryPagePrepareKind::TitleSet),
                    },
                },
            )
            .expect_err("title validator must not accompany a body read");
        assert_eq!(invalid_prepare.code, CoreErrorCode::InvalidInput);
        let LibraryReadValue::PageLifecyclePreflight { value } = module
            .read(
                &persistent_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageLifecyclePreflight {
                        page_id: PAGE.to_owned(),
                    },
                },
            )
            .expect("created Page preflight")
            .value
        else {
            panic!("Page lifecycle preflight");
        };
        let page = value.page.expect("created Page authority");
        assert_eq!(page.metadata_revision, 1);
        assert_eq!(
            page.membership.expect("created membership").status,
            Some(LibraryPageWorkflowStatus::Triage)
        );
    }

    #[test]
    fn catalog_matches_unicode_titles_and_counts_the_same_results() {
        use nodex_core_contracts::library::{LibraryCanvasDestination, LibraryCatalogKind};

        let fixture = agent_surface::Fixture::new();
        fixture.apply(
            "accented-database",
            LibraryIntent::CreateDatabase {
                include_status: None,
                database_id: "01980000-0000-7000-8000-000000000001".into(),
                data_source_id: "01980000-0000-7000-8000-000000000002".into(),
                view_id: "01980000-0000-7000-8000-000000000003".into(),
                name: "Équipe".into(),
                parent: LibraryWriteParent::Library { before: None },
            },
        );
        fixture.apply(
            "accented-canvas",
            LibraryIntent::CreateCanvas {
                canvas_id: "01980000-0000-7000-8000-000000000004".into(),
                document_id: "01980000-0000-7000-8000-000000000005".into(),
                display_name: "Équipe".into(),
                destination: LibraryCanvasDestination::Library { before: None },
            },
        );

        for query in ["Équipe", "équipe", "e\u{301}quipe", "equipe", "équi"] {
            let LibraryReadValue::Catalog { items, total, .. } = fixture
                .library
                .read(
                    &context(),
                    ModuleReadRequest {
                        contract_version: LIBRARY_CONTRACT_VERSION,
                        read: LibraryRead::Catalog {
                            query: Some(query.into()),
                            kinds: None,
                            lifecycle: None,
                            cursor: None,
                            limit: None,
                        },
                    },
                )
                .expect("catalog search")
                .value
            else {
                panic!("catalog result");
            };

            assert_eq!(total, 2, "query {query:?}");
            assert_eq!(items.len(), 2, "query {query:?}");
            for kind in [LibraryCatalogKind::Database, LibraryCatalogKind::Canvas] {
                assert!(
                    items
                        .iter()
                        .any(|item| item.kind == kind && item.title == "Équipe"),
                    "query {query:?} missed {kind:?}"
                );
            }
        }
    }

    #[test]
    fn persistent_navigation_separates_roots_rows_paths_and_continues_cursors() {
        use nodex_core_contracts::library::{
            LibraryLifecycle, LibraryLocationSegment, LibraryNavigationNode,
            LibraryResourceLocation, LibraryRouteTarget,
        };

        const ROOT_PAGE: &str = "page:root";
        const ROW_PAGE: &str = "page:row";
        const MOVE_SOURCE_PAGE: &str = "page:move-source";
        const MOVE_DESCENDANT_PAGE: &str = "page:move-descendant";
        const ROOT_DOCUMENT: &str = "document:root";
        const ROW_DOCUMENT: &str = "document:row";
        const MOVE_SOURCE_DOCUMENT: &str = "document:move-source";
        const MOVE_DESCENDANT_DOCUMENT: &str = "document:move-descendant";
        const DATABASE: &str = "database:root";
        const PRIMARY_CANVAS: &str = "canvas:primary:project-1";
        const CANVAS_DOCUMENT: &str = "document:canvas:primary:project-1";
        const SOURCE: &str = "source:root";
        const VIEW: &str = "view:root";
        const DELETED_VIEW: &str = "view:deleted";
        const NOW: &str = "2026-07-18T23:59:00.000Z";
        let persistent_context = BoundModuleContext {
            actor: nodex_core_contracts::Actor::Service {
                kind: nodex_core_contracts::ServiceKind::Maintenance,
            },
            authorizing_member_id: None,
            editor_history_owner: None,
            principal: None,
            agent_attribution: None,
            profile_id: ProfileId("profile-1".to_owned()),
            library_id: LibraryId("library-1".to_owned()),
            project_id: Some(ProjectId("project-1".to_owned())),
            connection_id: "connection:persistent-library".to_owned(),
            adapter: AdapterKind::Test,
        };

        let directory = tempdir().expect("Profile");
        let home = directory.path().canonicalize().expect("absolute Profile");
        let kernel = SqliteStoreKernel::open_test(&home).expect("fresh store");
        kernel
            .writer()
            .call(|connection| {
                with_immediate_transaction(connection, |transaction| {
                    transaction.execute(
                        "INSERT INTO profiles(id, created_at, updated_at) VALUES (?1, ?2, ?2)",
                        params!["profile-1", NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO libraries(id, profile_id, created_at, updated_at) \
                         VALUES (?1, ?2, ?3, ?3)",
                        params!["library-1", "profile-1", NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO projects(id, library_id, name, created, updated) \
                         VALUES (?1, ?2, 'Library reads', ?3, ?3)",
                        params!["project-1", "library-1", NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO projects(id, library_id, name, created, updated) \
                         VALUES (?1, ?2, 'Reference reads', ?3, ?3)",
                        params!["project-2", "library-1", NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) \
                         VALUES (1, 'epoch-1', ?1, ?1)",
                        [NOW],
                    )?;
                    for (block_id, block_type) in [
                        (ROOT_PAGE, "page"),
                        (DATABASE, "database"),
                        (PRIMARY_CANVAS, "canvas"),
                    ] {
                        transaction.execute(
                            "INSERT INTO blocks( \
                               id, library_id, type, lifecycle, placement_revision, \
                               metadata_revision, created_at, updated_at \
                             ) VALUES (?1, 'library-1', ?2, 'active', 1, 1, ?3, ?3)",
                            params![block_id, block_type, NOW],
                        )?;
                    }
                    transaction.execute(
                        "INSERT INTO database_containers( \
                           block_id, library_id, name, lifecycle, default_view_id, \
                           created_at, updated_at \
                         ) VALUES (?1, 'library-1', 'Cards', 'active', NULL, ?2, ?2)",
                        params![DATABASE, NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO blocks( \
                           id, library_id, type, lifecycle, placement_revision, \
                           metadata_revision, created_at, updated_at \
                         ) VALUES (?1, 'library-1', 'page', 'active', 1, 1, ?2, ?2)",
                        params![ROW_PAGE, NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO data_sources( \
                           id, library_id, home_database_block_id, name, schema_key, \
                           rank_key, created_at, updated_at \
                         ) VALUES (?1, 'library-1', ?2, 'Tasks', 'nodex.database', 'a', ?3, ?3)",
                        params![SOURCE, DATABASE, NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO data_source_properties( \
                           data_source_id, id, name, value_type, config_json, rank_key, \
                           lifecycle, schema_revision, created_at, updated_at \
                         ) VALUES (?1, 'status', 'Status', 'select', \
                           '{\"options\":[{\"id\":\"triage\",\"name\":\"Triage\"}]}', \
                           'a', 'active', 1, ?2, ?2)",
                        params![SOURCE, NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO data_source_properties( \
                           data_source_id, id, name, value_type, config_json, rank_key, \
                           lifecycle, schema_revision, created_at, updated_at \
                         ) VALUES (?1, 'task_parent', 'Part of', 'relation', '{}', \
                           'c', 'active', 1, ?2, ?2)",
                        params![SOURCE, NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO data_source_relation_properties( \
                           data_source_id, property_id, target_data_source_id, cardinality \
                         ) VALUES (?1, 'task_parent', ?1, 'one')",
                        [SOURCE],
                    )?;
                    transaction.execute(
                        "INSERT INTO data_source_properties( \
                           data_source_id, id, name, value_type, config_json, rank_key, \
                           lifecycle, schema_revision, created_at, updated_at \
                         ) VALUES (?1, 'tags', 'Tags', 'multi_select', \
                           '{\"options\":[]}', 'b', 'active', 1, ?2, ?2)",
                        params![SOURCE, NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO data_source_page_layouts( \
                           data_source_id, revision, created_at, updated_at \
                         ) VALUES (?1, 1, ?2, ?2)",
                        params![SOURCE, NOW],
                    )?;
                    for (property_id, rank_key) in
                        [("status", "a"), ("tags", "b"), ("task_parent", "c")]
                    {
                        transaction.execute(
                            "INSERT INTO data_source_page_layout_entries( \
                               data_source_id, property_id, rank_key, visibility \
                             ) VALUES (?1, ?2, ?3, 'always_show')",
                            params![SOURCE, property_id, rank_key],
                        )?;
                    }
                    transaction.execute(
                        r#"INSERT INTO database_views(
                           id, database_block_id, data_source_id, name, layout, config_json,
                           rank_key, created_at, updated_at
                         ) VALUES (?1, ?2, ?3, 'All', 'list',
                           '{"schemaKey":"nodex.database-view","schemaVersion":6,
                             "rules":{"propertyFilters":[],"advancedFilter":null,"sorts":[]},
                             "presentation":{"group":null,"subgroup":null,
                               "groupDirection":"asc",
                               "completion":{"range":"all","orderByRecency":false},
                               "hierarchy":{"showSubPages":true,"nestedSubPages":false},
                               "display":{"fields":[],"showEmptyGroups":false}}}',
                           'a', ?4, ?4)"#,
                        params![VIEW, DATABASE, SOURCE, NOW],
                    )?;
                    transaction.execute(
                        r#"INSERT INTO database_views(
                           id, database_block_id, data_source_id, name, layout, config_json,
                           rank_key, lifecycle, created_at, updated_at
                         ) VALUES (?1, ?2, ?3, 'Deleted', 'list',
                           '{"schemaKey":"nodex.database-view","schemaVersion":6,
                             "rules":{"propertyFilters":[],"advancedFilter":null,"sorts":[]},
                             "presentation":{"group":null,"subgroup":null,
                               "groupDirection":"asc",
                               "completion":{"range":"all","orderByRecency":false},
                               "hierarchy":{"showSubPages":true,"nestedSubPages":false},
                               "display":{"fields":[],"showEmptyGroups":false}}}',
                           'b', 'deleted', ?4, ?4)"#,
                        params![DELETED_VIEW, DATABASE, SOURCE, NOW],
                    )?;
                    transaction.execute(
                        "UPDATE database_containers SET default_view_id = ?1 WHERE block_id = ?2",
                        params![VIEW, DATABASE],
                    )?;
                    for (page_id, document_id, parent_kind, parent_id) in [
                        (ROOT_PAGE, ROOT_DOCUMENT, "library", "library-1"),
                        (ROW_PAGE, ROW_DOCUMENT, "data_source", SOURCE),
                    ] {
                        transaction.execute(
                            "INSERT INTO documents( \
                               id, library_id, generation, head_seq, schema_key, schema_version, \
                               state_vector, state_hash, readiness, authority, created_at, updated_at, sync_engine \
                             ) VALUES (?1, 'library-1', 1, 0, 'nodex.page', 4, X'', '', \
                               'pending_genesis', 'legacy_shadow', ?2, ?2, 'yjs')",
                            params![document_id, NOW],
                        )?;
                        transaction.execute(
                            "INSERT INTO block_documents(block_id, document_id, library_id, created_at) \
                             VALUES (?1, ?2, 'library-1', ?3)",
                            params![page_id, document_id, NOW],
                        )?;
                        transaction.execute(
                            "INSERT INTO pages( \
                               block_id, library_id, document_id, parent_kind, parent_id, \
                               created_at, updated_at \
                             ) VALUES (?1, 'library-1', ?2, ?3, ?4, ?5, ?5)",
                            params![page_id, document_id, parent_kind, parent_id, NOW],
                        )?;
                    }
                    transaction.execute(
                        "INSERT INTO documents( \
                           id, library_id, generation, head_seq, schema_key, schema_version, \
                           state_vector, state_hash, readiness, authority, created_at, updated_at, sync_engine \
                         ) VALUES (?1, 'library-1', 1, 0, 'nodex.canvas', 2, X'', \
                           '0000000000000000000000000000000000000000000000000000000000000000', \
                           'ready', 'ydoc_primary', ?2, ?2, 'canvas_scene')",
                        params![CANVAS_DOCUMENT, NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO block_documents(block_id, document_id, library_id, created_at) \
                         VALUES (?1, ?2, 'library-1', ?3)",
                        params![PRIMARY_CANVAS, CANVAS_DOCUMENT, NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO canvas_owners(block_id, library_id, created_at, updated_at) \
                         VALUES (?1, 'library-1', ?2, ?2)",
                        params![PRIMARY_CANVAS, NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO block_properties( \
                           block_id, library_id, property_key, value_type, value_json, revision, updated_at \
                         ) VALUES (?1, 'library-1', 'document.display_name', 'string', \
                           '\"Canvas\"', 1, ?2)",
                        params![PRIMARY_CANVAS, NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO data_source_page_memberships( \
                           id, data_source_id, page_block_id, revision, created_at, removed_at \
                         ) VALUES ('membership:row', ?1, ?2, 1, ?3, NULL)",
                        params![SOURCE, ROW_PAGE, NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO data_source_property_values( \
                           data_source_id, membership_id, property_id, value_type, value_json, \
                           revision, updated_at \
                         ) VALUES (?1, 'membership:row', 'status', 'select', '\"triage\"', 1, ?2)",
                        params![SOURCE, NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO data_source_property_values( \
                           data_source_id, membership_id, property_id, value_type, value_json, \
                           revision, updated_at \
                         ) VALUES (?1, 'membership:row', 'task_parent', 'relation', 'null', 1, ?2)",
                        params![SOURCE, NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO library_block_placements( \
                           block_id, library_id, rank_key, created_at, updated_at \
                         ) VALUES (?1, 'library-1', 'a', ?3, ?3), \
                                  (?2, 'library-1', 'b', ?3, ?3), \
                                  (?4, 'library-1', 'c', ?3, ?3)",
                        params![ROOT_PAGE, DATABASE, NOW, PRIMARY_CANVAS],
                    )?;
                    transaction.execute(
                        "INSERT INTO page_read_model( \
                           page_block_id, library_id, lifecycle, parent_kind, parent_id, \
                           library_rank_key, placement_revision, metadata_revision, \
                           document_id, document_generation, \
                           document_projected_seq, document_schema_version, document_authority, \
                           membership_id, database_block_id, view_id, view_group_key, view_rank_key, \
                           title, description_preview, description_length, has_description, \
                           database_values_json, intrinsic_properties_json, property_revisions_json, \
                           projection_version, created_at, updated_at \
                         ) VALUES (?1, 'library-1', 'active', 'library', 'library-1', 'a', 1, 1, \
                           ?2, 1, 0, 4, 'legacy_shadow', NULL, NULL, NULL, NULL, NULL, '', '', 0, 0, \
                           '{}', '{}', '{}', 1, ?3, ?3)",
                        params![ROOT_PAGE, ROOT_DOCUMENT, NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO page_read_model( \
                           page_block_id, library_id, lifecycle, parent_kind, parent_id, \
                           library_rank_key, placement_revision, metadata_revision, \
                           document_id, document_generation, \
                           document_projected_seq, document_schema_version, document_authority, \
                           membership_id, database_block_id, view_id, view_group_key, view_rank_key, \
                           title, description_preview, description_length, has_description, \
                           database_values_json, intrinsic_properties_json, property_revisions_json, \
                           projection_version, created_at, updated_at \
                         ) VALUES (?1, 'library-1', 'active', 'data_source', ?2, NULL, 1, 1, \
                           ?3, 1, 0, 4, 'legacy_shadow', 'membership:row', ?4, NULL, NULL, NULL, '', '', 0, 0, \
                           '{\"status\":\"triage\",\"task_parent\":null}', '{}', \
                           '{\"database\":{\"status\":1,\"task_parent\":1},\"intrinsic\":{}}', 1, ?5, ?5)",
                        params![ROW_PAGE, SOURCE, ROW_DOCUMENT, DATABASE, NOW],
                    )?;
                    transaction.execute(
                        "UPDATE projects SET database_block_id = ?1 WHERE id = 'project-1'",
                        [DATABASE],
                    )?;

                    Ok(())
                })
            })
            .expect("seed Library");

        let document = OwnedDocumentModule::new("profile-1", "library-1", &kernel);
        for (operation_id, owner_block_id) in
            [("prepare:root", ROOT_PAGE), ("prepare:row", ROW_PAGE)]
        {
            document
                .apply(
                    &persistent_context,
                    ModuleApplyRequest {
                        contract_version: OWNED_DOCUMENT_CONTRACT_VERSION,
                        operation_id: operation_id.to_owned(),
                        store_epoch: StoreEpoch("epoch-1".to_owned()),
                        intent: OwnedDocumentIntent::PrepareOwner {
                            owner_block_id: owner_block_id.to_owned(),
                        },
                    },
                )
                .expect("prepare Page");
        }
        kernel
            .writer()
            .call(move |connection| {
                with_immediate_transaction(connection, |transaction| {
                    let title_hash = Sha256::digest(b"Say hi")
                        .iter()
                        .map(|byte| format!("{byte:02x}"))
                        .collect::<String>();
                    transaction.execute(
                        "UPDATE document_materializations SET title = 'Say hi' \
                         WHERE document_id = ?1",
                        [ROW_DOCUMENT],
                    )?;
                    transaction.execute(
                        "UPDATE page_read_model SET title = 'Say hi' WHERE page_block_id = ?1",
                        [ROW_PAGE],
                    )?;
                    transaction.execute(
                        "UPDATE block_search_units SET text = 'Say hi', text_hash = ?1, \
                           updated_at = ?2 WHERE document_id = ?3 \
                           AND source_kind = 'document_title'",
                        params![title_hash, NOW, ROW_DOCUMENT],
                    )?;
                    Ok(())
                })
            })
            .expect("name row Page");

        // Library discovery includes standalone Pages and rows in an unbound Database.
        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE projects SET database_block_id = NULL WHERE id = 'project-1'",
                    [],
                )?;
                Ok(())
            })
            .expect("unbind Database");
        let library_search = LibraryModule::new("profile-1", "library-1", &kernel);
        let search = |project_filter_ids, query: &str| {
            let LibraryReadValue::ProjectPageSearch { items, .. } = library_search
                .read(
                    &persistent_context,
                    ModuleReadRequest {
                        contract_version: LIBRARY_CONTRACT_VERSION,
                        read: LibraryRead::ProjectPageSearch {
                            project_filter_ids,
                            query: query.to_owned(),
                            instant: false,
                            exclude_page_ids: Vec::new(),
                            data_source_ids: None,
                            preferred_project_id: Some("project-1".to_owned()),
                            recent_page_ids: vec![ROOT_PAGE.to_owned()],
                            limit: Some(60),
                        },
                    },
                )
                .expect("Library Page search")
                .value
            else {
                panic!("Page search");
            };
            items
        };
        for (page_id, query) in [(ROOT_PAGE, ROOT_PAGE), (ROW_PAGE, "say hi")] {
            let hits = search(None, query);
            let hit = hits
                .iter()
                .find(|hit| hit.page_id == page_id)
                .expect("Library Page matched");
            assert_eq!(hit.project_id, None);
            assert_eq!(
                hit.location_label,
                if page_id == ROOT_PAGE { "" } else { "Cards" }
            );
            assert!(search(Some(vec!["project-1".to_owned()]), query).is_empty());
        }
        assert_eq!(
            search(None, "").first().map(|hit| hit.page_id.as_str()),
            Some(ROOT_PAGE)
        );
        let LibraryReadValue::ProjectPageSearchMetadata { items } = library_search
            .read(
                &persistent_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::ProjectPageSearchMetadata {
                        project_filter_ids: None,
                        page_ids: Some(vec![ROOT_PAGE.to_owned(), ROW_PAGE.to_owned()]),
                    },
                },
            )
            .expect("Library metadata")
            .value
        else {
            panic!("metadata");
        };
        assert_eq!(items.len(), 2);
        assert!(items.iter().all(|page| page.project_ids.is_empty()));
        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE projects SET database_block_id = ?1 WHERE id = 'project-1'",
                    [DATABASE],
                )?;
                Ok(())
            })
            .expect("restore Database binding");

        let module = LibraryModule::new("profile-1", "library-1", &kernel);
        let read = |read| {
            module
                .read(
                    &persistent_context,
                    ModuleReadRequest {
                        contract_version: LIBRARY_CONTRACT_VERSION,
                        read,
                    },
                )
                .expect("Library read")
                .value
        };
        let LibraryReadValue::PageContent { value } = read(LibraryRead::PageContent {
            page_id: ROOT_PAGE.to_owned(),
        }) else {
            panic!("Page content");
        };
        assert_eq!(value.document_head_seq, 1);
        assert_eq!(value.body_markdown, "");
        assert!(value.references.is_empty());
        assert!(value.asset_refs.is_empty());
        let destination = module
            .read(
                &persistent_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageMentionDestination {
                        page_id: ROOT_PAGE.to_owned(),
                    },
                },
            )
            .expect("Page mention destination");
        let LibraryReadValue::PageMentionDestination { value } = destination.value else {
            panic!("Page mention destination");
        };
        assert_eq!(value.page_id, ROOT_PAGE);
        assert_eq!(value.document_id, ROOT_DOCUMENT);
        assert_eq!(value.document_generation, 1);
        assert_eq!(value.document_head_seq, 1);
        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE document_materializations SET projected_seq = 0 \
                     WHERE document_id = ?1",
                    [ROOT_DOCUMENT],
                )?;
                Ok(())
            })
            .expect("make Page materialization stale");
        let error = module
            .read(
                &persistent_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageContent {
                        page_id: ROOT_PAGE.to_owned(),
                    },
                },
            )
            .expect_err("stale Page content projection");
        assert_eq!(error.code, CoreErrorCode::RevisionConflict);
        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE document_materializations SET projected_seq = 1 \
                     WHERE document_id = ?1",
                    [ROOT_DOCUMENT],
                )?;
                Ok(())
            })
            .expect("restore Page materialization");
        let LibraryReadValue::Children { items, .. } = read(LibraryRead::Children {
            parent: LibraryNavigationParent::Library,
            cursor: None,
            limit: None,
            force_include_target: None,
        }) else {
            panic!("root children");
        };
        assert_eq!(items.len(), 3);
        assert!(!items.iter().any(|node| matches!(
            node,
            nodex_core_contracts::library::LibraryNavigationNode::Page { page_id, .. }
                if page_id == ROW_PAGE
        )));
        let LibraryReadValue::StandaloneRoots {
            items,
            total,
            has_more,
            ..
        } = read(LibraryRead::StandaloneRoots {
            cursor: None,
            limit: None,
            force_include_target: Some(
                nodex_core_contracts::library::LibraryPlacedResourceTarget::Database {
                    database_id: DATABASE.to_owned(),
                },
            ),
        })
        else {
            panic!("standalone roots");
        };
        assert_eq!(total, 1);
        assert!(!has_more);
        assert!(matches!(
            items.as_slice(),
            [nodex_core_contracts::library::LibraryNavigationNode::Page { page_id, .. }]
                if page_id == ROOT_PAGE
        ));
        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE projects SET lifecycle = 'archived' WHERE id = 'project-1'",
                    [],
                )?;
                Ok(())
            })
            .expect("archive Project");
        let LibraryReadValue::StandaloneRoots { items, total, .. } = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::StandaloneRoots {
                        cursor: None,
                        limit: None,
                        force_include_target: None,
                    },
                },
            )
            .expect("trusted Library roots after Project archival")
            .value
        else {
            panic!("archived Project standalone roots");
        };
        assert_eq!(total, 3);
        assert!(items.iter().any(|node| matches!(
            node,
            nodex_core_contracts::library::LibraryNavigationNode::Database { database_id, .. }
                if database_id == DATABASE
        )));
        assert!(items.iter().any(|node| matches!(
            node,
            nodex_core_contracts::library::LibraryNavigationNode::Canvas { canvas_id, .. }
                if canvas_id == PRIMARY_CANVAS
        )));
        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE projects SET lifecycle = 'active' WHERE id = 'project-1'",
                    [],
                )?;
                Ok(())
            })
            .expect("restore Project");
        let LibraryReadValue::Catalog {
            items: first_catalog_page,
            next_cursor: Some(catalog_cursor),
            has_more: true,
            total: catalog_total,
        } = read(LibraryRead::Catalog {
            query: None,
            kinds: None,
            lifecycle: None,
            cursor: None,
            limit: Some(1),
        })
        else {
            panic!("first unfiltered catalog page");
        };
        let LibraryReadValue::Catalog {
            items: second_catalog_page,
            total: continued_catalog_total,
            ..
        } = read(LibraryRead::Catalog {
            query: None,
            kinds: None,
            lifecycle: None,
            cursor: Some(catalog_cursor),
            limit: Some(1),
        })
        else {
            panic!("continued unfiltered catalog page");
        };
        assert_eq!(catalog_total, continued_catalog_total);
        assert_eq!(first_catalog_page.len(), 1);
        assert_eq!(second_catalog_page.len(), 1);
        assert_ne!(first_catalog_page[0].target, second_catalog_page[0].target);
        let LibraryReadValue::Catalog { items, .. } = read(LibraryRead::Catalog {
            query: Some("say hi".to_owned()),
            kinds: None,
            lifecycle: None,
            cursor: None,
            limit: None,
        }) else {
            panic!("catalog");
        };
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].location_label, "Cards");
        assert!(!items[0].location_is_library_root);
        let LibraryReadValue::Catalog { items, .. } = read(LibraryRead::Catalog {
            query: None,
            kinds: Some(vec![
                nodex_core_contracts::library::LibraryCatalogKind::Page,
            ]),
            lifecycle: None,
            cursor: None,
            limit: None,
        }) else {
            panic!("page catalog");
        };
        let root = items
            .iter()
            .find(|item| {
                matches!(
                    &item.target,
                    nodex_core_contracts::library::LibraryPlacedResourceTarget::Page { page_id }
                        if page_id == ROOT_PAGE
                )
            })
            .expect("root page in catalog");
        assert_eq!(root.location_label, "");
        assert!(root.location_is_library_root);
        let root_context = context();
        let LibraryReadValue::ProjectPageSearch { items, .. } = module
            .read(
                &root_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::ProjectPageSearch {
                        project_filter_ids: Some(vec![
                            "missing-project".to_owned(),
                            "project-1".to_owned(),
                        ]),
                        query: "say hi".to_owned(),
                        instant: false,
                        exclude_page_ids: Vec::new(),
                        data_source_ids: None,
                        preferred_project_id: None,
                        recent_page_ids: Vec::new(),
                        limit: Some(10),
                    },
                },
            )
            .expect("trusted root Project Page search")
            .value
        else {
            panic!("Project Page search");
        };
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].project_id.as_deref(), Some("project-1"));
        assert_eq!(items[0].page_id, ROW_PAGE);
        assert_eq!(items[0].title, "Say hi");
        assert_eq!(
            items[0].status.as_ref().map(|status| status.option_id),
            Some(LibraryPageWorkflowStatus::Triage)
        );
        assert!(items[0].title_parts.iter().any(|part| part.highlighted));
        assert!(
            items[0]
                .matches
                .iter()
                .any(|evidence| matches!(evidence, LibraryPageSearchMatch::Title { .. }))
        );
        let LibraryReadValue::ProjectPageSearch { items, .. } = module
            .read(
                &root_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::ProjectPageSearch {
                        project_filter_ids: Some(vec!["project-1".to_owned()]),
                        query: "say hi status".to_owned(),
                        instant: false,
                        exclude_page_ids: Vec::new(),
                        data_source_ids: None,
                        preferred_project_id: None,
                        recent_page_ids: Vec::new(),
                        limit: Some(10),
                    },
                },
            )
            .expect("Property Name search")
            .value
        else {
            panic!("Property Name search");
        };
        assert_eq!(items[0].page_id, ROW_PAGE);
        assert!(items[0].matches.iter().any(|evidence| matches!(
            evidence,
            LibraryPageSearchMatch::Context { parts, .. }
                if parts.iter().any(|part| part.highlighted && part.text.eq_ignore_ascii_case("status"))
        )));
        let LibraryReadValue::ProjectPageSearchMetadata { items: metadata } = module
            .read(
                &root_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::ProjectPageSearchMetadata {
                        project_filter_ids: Some(vec!["project-1".to_owned()]),
                        page_ids: Some(vec![ROW_PAGE.to_owned()]),
                    },
                },
            )
            .expect("authorized Page metadata projection")
            .value
        else {
            panic!("Page metadata projection");
        };
        assert_eq!(metadata.len(), 1);
        assert_eq!(metadata[0].page_id, ROW_PAGE);
        assert_eq!(metadata[0].project_ids, ["project-1"]);
        assert_eq!(metadata[0].data_source_ids, [SOURCE]);
        let LibraryReadValue::ProjectPageSearch { items, .. } = module
            .read(
                &root_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::ProjectPageSearch {
                        project_filter_ids: Some(vec!["project-1".to_owned()]),
                        query: String::new(),
                        instant: false,
                        exclude_page_ids: Vec::new(),
                        data_source_ids: None,
                        preferred_project_id: Some("project-1".to_owned()),
                        recent_page_ids: vec![ROW_PAGE.to_owned()],
                        limit: Some(10),
                    },
                },
            )
            .expect("empty-query Project Page suggestions")
            .value
        else {
            panic!("empty-query Project Page suggestions");
        };
        assert_eq!(
            items.first().map(|item| item.page_id.as_str()),
            Some(ROW_PAGE)
        );
        let LibraryReadValue::PageReferenceCandidates { items } = module
            .read(
                &root_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageReferenceCandidates {
                        query: "say hi".to_owned(),
                        limit: Some(10),
                        source_page_id: None,
                    },
                },
            )
            .expect("Page reference candidate status")
            .value
        else {
            panic!("Page reference candidates");
        };
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].page_id, ROW_PAGE);
        assert_eq!(
            items[0].status.as_ref().map(|status| status.option_id),
            Some(LibraryPageWorkflowStatus::Triage)
        );
        assert_eq!(
            items[0].match_source,
            LibraryPageReferenceMatchSource::Title,
        );
        let LibraryReadValue::ProjectPageSearch { items, .. } = module
            .read(
                &root_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::ProjectPageSearch {
                        project_filter_ids: Some(vec!["project-1".to_owned()]),
                        query: "#say hi".to_owned(),
                        instant: false,
                        exclude_page_ids: Vec::new(),
                        data_source_ids: None,
                        preferred_project_id: None,
                        recent_page_ids: Vec::new(),
                        limit: Some(10),
                    },
                },
            )
            .expect("explicit missing Project Page-key search")
            .value
        else {
            panic!("explicit missing Project Page-key search");
        };
        assert!(items.is_empty());
        let LibraryReadValue::PageLocation { value } = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageLocation {
                        page_id: ROW_PAGE.to_owned(),
                    },
                },
            )
            .expect("trusted root Page location")
            .value
        else {
            panic!("Page location");
        };
        assert_eq!(
            value.expect("active Page location").project_id,
            Some("project-1".to_owned())
        );
        let LibraryReadValue::ViewLocation { value } = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::ViewLocation {
                        view_id: VIEW.to_owned(),
                    },
                },
            )
            .expect("trusted root View location")
            .value
        else {
            panic!("View location");
        };
        assert_eq!(
            value.expect("active View location"),
            nodex_core_contracts::library::LibraryViewLocation {
                view_id: VIEW.to_owned(),
                data_source_id: SOURCE.to_owned(),
                database_id: DATABASE.to_owned(),
                project_id: Some("project-1".to_owned()),
            }
        );
        let LibraryReadValue::ViewLocation { value } = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::ViewLocation {
                        view_id: DELETED_VIEW.to_owned(),
                    },
                },
            )
            .expect("trusted root deleted View location")
            .value
        else {
            panic!("deleted View location");
        };
        assert_eq!(value, None);
        let LibraryReadValue::PageLifecyclePreflight { value } = module
            .read(
                &persistent_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageLifecyclePreflight {
                        page_id: ROW_PAGE.to_owned(),
                    },
                },
            )
            .expect("native Page lifecycle preflight")
            .value
        else {
            panic!("Page lifecycle preflight");
        };
        assert_eq!(value.tags_property["propertyId"], "tags");
        assert!(
            value.default_view["properties"]
                .as_array()
                .unwrap()
                .iter()
                .any(|property| {
                    property["system_role"] == "status" && property["lifecycle"] == "active"
                })
        );
        let page = value.page.expect("Page lifecycle authority");
        assert_eq!(page.page_id, ROW_PAGE);
        assert_eq!(page.metadata_revision, 1);
        assert_eq!(page.parent_revision, 1);
        assert_eq!(page.document.generation, 1);
        assert_eq!(page.document.head_seq, 1);
        let membership = page.membership.expect("Data Source membership");
        assert_eq!(membership.membership_id, "membership:row");
        assert_eq!(membership.status, Some(LibraryPageWorkflowStatus::Triage));
        assert_eq!(membership.view_id, VIEW);
        assert!(membership.position.is_none());
        let deleted = module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "lifecycle:delete-row".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::ApplyPageLifecycle {
                        mutation: Box::new(LibraryPageLifecycleMutation::DeletePage {
                            page_id: ROW_PAGE.to_owned(),
                            expected_metadata_revision: 1,
                            expected_parent_revision: 1,
                            parent_document_head: None,
                        }),
                    },
                },
            )
            .expect("delete Data Source Page");
        assert_eq!(
            deleted
                .committed
                .value
                .page_lifecycle
                .expect("delete receipt")
                .membership_id
                .as_deref(),
            Some("membership:row")
        );
        let LibraryReadValue::PageLifecyclePreflight { value } = module
            .read(
                &persistent_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageLifecyclePreflight {
                        page_id: ROW_PAGE.to_owned(),
                    },
                },
            )
            .expect("deleted Page lifecycle preflight")
            .value
        else {
            panic!("deleted Page lifecycle preflight");
        };
        let deleted_page = value.page.expect("deleted Page authority");
        assert_eq!(deleted_page.lifecycle, "deleted");
        assert!(deleted_page.membership.is_none());
        let restore_evidence = deleted_page.restore_evidence.expect("restore evidence");
        assert_eq!(restore_evidence.delete_operation_id, "lifecycle:delete-row");
        let restore_membership = restore_evidence.membership.expect("restore membership");
        assert_eq!(restore_membership.membership_id, "membership:row");
        module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "lifecycle:restore-row".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::ApplyPageLifecycle {
                        mutation: Box::new(LibraryPageLifecycleMutation::RestorePage {
                            page_id: ROW_PAGE.to_owned(),
                            delete_operation_id: restore_evidence.delete_operation_id,
                            expected_metadata_revision: 2,
                            expected_parent_revision: 2,
                            parent_document_head: None,
                            membership: Some(
                                nodex_core_contracts::library::LibraryPageLifecycleMutationMembership {
                                    membership_id: restore_membership.membership_id,
                                    database_id: restore_membership.database_id,
                                    data_source_id: restore_membership.data_source_id,
                                    status: restore_membership.status,
                                    position: restore_membership.view_id.map(|view_id| {
                                        nodex_core_contracts::library::LibraryPageLifecycleRestorePosition {
                                            view_id,
                                            before_view_page_id: None,
                                        }
                                    }),
                                },
                            ),
                            before_block_id: None,
                        }),
                    },
                },
            )
            .expect("restore Data Source Page");
        let LibraryReadValue::PageLifecyclePreflight { value } = module
            .read(
                &persistent_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageLifecyclePreflight {
                        page_id: ROW_PAGE.to_owned(),
                    },
                },
            )
            .expect("restored Page lifecycle preflight")
            .value
        else {
            panic!("restored Page lifecycle preflight");
        };
        let restored_page = value.page.expect("restored Page authority");
        assert_eq!(restored_page.lifecycle, "active");
        assert_eq!(restored_page.metadata_revision, 3);
        assert_eq!(restored_page.parent_revision, 3);
        assert_eq!(
            restored_page
                .membership
                .expect("restored membership")
                .membership_revision,
            3
        );
        assert!(restored_page.restore_evidence.is_none());
        const INTERMEDIATE_PAGE: &str = "page:intermediate";
        const INTERMEDIATE_DOCUMENT: &str = "document:intermediate";
        const NESTED_PAGE: &str = "page:nested";
        const NESTED_DOCUMENT: &str = "document:nested";
        module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "create:intermediate-reference-page".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::CreatePage {
                        page_id: INTERMEDIATE_PAGE.to_owned(),
                        document_id: INTERMEDIATE_DOCUMENT.to_owned(),
                        title: "Intermediate reference".to_owned(),
                        parent: LibraryWriteParent::Page {
                            page_id: ROOT_PAGE.to_owned(),
                            expected_document_generation: 1,
                            expected_document_head_seq: 1,
                            before: None,
                            insertion: None,
                        },
                    },
                },
            )
            .expect("create intermediate reference Page");
        module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "create:nested-reference-page".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::CreatePage {
                        page_id: NESTED_PAGE.to_owned(),
                        document_id: NESTED_DOCUMENT.to_owned(),
                        title: "Nested reference".to_owned(),
                        parent: LibraryWriteParent::Page {
                            page_id: INTERMEDIATE_PAGE.to_owned(),
                            expected_document_generation: 1,
                            expected_document_head_seq: 1,
                            before: None,
                            insertion: None,
                        },
                    },
                },
            )
            .expect("create nested reference Page");
        kernel
            .writer()
            .call(|connection| {
                with_immediate_transaction(connection, |transaction| {
                    crate::database::create_page_key_namespace(
                        transaction,
                        "library-1",
                        DATABASE,
                        Some("LAB"),
                        "Library reads",
                        NOW,
                    )?;
                    crate::database::ensure_database_page_key(
                        transaction,
                        "library-1",
                        DATABASE,
                        ROW_PAGE,
                        NOW,
                    )?;
                    transaction.execute(
                        "INSERT INTO data_source_page_memberships( \
                           id, data_source_id, page_block_id, revision, created_at, removed_at \
                         ) VALUES ('membership:nested-key-history', ?1, ?2, 1, ?3, ?3)",
                        params![SOURCE, NESTED_PAGE, NOW],
                    )?;
                    crate::database::ensure_database_page_key(
                        transaction,
                        "library-1",
                        DATABASE,
                        NESTED_PAGE,
                        NOW,
                    )?;
                    crate::database::rename_page_key_prefix(
                        transaction,
                        "library-1",
                        DATABASE,
                        1,
                        "RND",
                        NOW,
                    )?;
                    Ok(())
                })
            })
            .expect("seed current and historical Page keys");
        for (query, expected_matched_key, expected_is_current) in
            [("RND-1", "RND-1", true), ("LAB-1", "LAB-1", false)]
        {
            let LibraryReadValue::PageKeyTarget { value } = module
                .read(
                    &persistent_context,
                    ModuleReadRequest {
                        contract_version: LIBRARY_CONTRACT_VERSION,
                        read: LibraryRead::PageKeyTarget {
                            page_key: query.to_owned(),
                        },
                    },
                )
                .expect("authorized Page-key target")
                .value
            else {
                panic!("Page-key target");
            };
            let nodex_core_contracts::library::LibraryPageKeyTarget::Resolved {
                page_id,
                current_page_key,
                matched_page_key,
                is_current,
            } = value
            else {
                panic!("resolved Page-key target");
            };
            assert_eq!(page_id, ROW_PAGE);
            assert_eq!(current_page_key.as_deref(), Some("RND-1"));
            assert_eq!(matched_page_key, expected_matched_key);
            assert_eq!(is_current, expected_is_current);
        }
        let LibraryReadValue::PageKeyTarget { value } = module
            .read(
                &persistent_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageKeyTarget {
                        page_key: "LAB-01".to_owned(),
                    },
                },
            )
            .expect("invalid Page key is non-oracular")
            .value
        else {
            panic!("Page-key target");
        };
        assert_eq!(
            value,
            nodex_core_contracts::library::LibraryPageKeyTarget::NotFound,
        );
        let root_context = context();
        let LibraryReadValue::PageTarget { value } = module
            .read(
                &root_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageTarget {
                        page_id: NESTED_PAGE.to_owned(),
                    },
                },
            )
            .expect("trusted root Page target")
            .value
        else {
            panic!("Page target");
        };
        assert!(matches!(
            value.as_deref(),
            Some(nodex_core_contracts::library::LibraryPageTarget::Available {
                target_page_id,
                ..
            }) if target_page_id == NESTED_PAGE
        ));
        let page_target = |page_id: &str| LibraryRouteTarget::Page {
            page_id: page_id.to_owned(),
        };
        let locate = |target| {
            let LibraryReadValue::ResourceLocation { value: Some(value) } =
                read(LibraryRead::ResourceLocation { target })
            else {
                panic!("Resource location");
            };
            *value
        };
        let segments = |target| {
            let LibraryResourceLocation::Available { segments, .. } = locate(target) else {
                panic!("available Resource location");
            };
            segments
        };
        assert!(segments(page_target(ROOT_PAGE)).is_empty());
        assert_eq!(
            segments(page_target(ROW_PAGE)),
            [LibraryLocationSegment::Database {
                database_id: DATABASE.to_owned(),
                title: "Cards".to_owned(),
                default_view_id: VIEW.to_owned(),
                primary_project_id: Some("project-1".to_owned()),
            }]
        );
        assert!(
            segments(LibraryRouteTarget::View {
                view_id: VIEW.to_owned()
            })
            .is_empty()
        );
        assert!(matches!(
            segments(page_target(NESTED_PAGE)).as_slice(),
            [
                LibraryLocationSegment::Page { page_id: root, .. },
                LibraryLocationSegment::Page { page_id: parent, .. }
            ] if root == ROOT_PAGE && parent == INTERMEDIATE_PAGE
        ));
        let missing = page_target("page:missing");
        assert_eq!(
            locate(missing.clone()),
            LibraryResourceLocation::Missing { target: missing }
        );

        // A title projection that trails its Document head still names its owner.
        let shift_intermediate_head = |delta: i64| {
            kernel
                .writer()
                .call(move |connection| {
                    connection.execute(
                        "UPDATE documents SET head_seq = head_seq + ?1 \
                         WHERE id = (SELECT document_id FROM pages WHERE block_id = ?2)",
                        rusqlite::params![delta, INTERMEDIATE_PAGE],
                    )?;
                    Ok(())
                })
                .expect("shift intermediate Document head");
        };
        shift_intermediate_head(1);
        assert!(matches!(
            segments(page_target(NESTED_PAGE)).as_slice(),
            [_, LibraryLocationSegment::Page { page_id, title, .. }]
                if page_id == INTERMEDIATE_PAGE && !title.is_empty()
        ));
        shift_intermediate_head(-1);

        let LibraryReadValue::Children { next_cursor, .. } = read(LibraryRead::Children {
            parent: LibraryNavigationParent::Library,
            cursor: None,
            limit: Some(2),
            force_include_target: None,
        }) else {
            panic!("paged roots");
        };
        let cursor = next_cursor.expect("cursor");
        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "INSERT INTO change_log( \
                       project_id, store_epoch, kind, block_ids_json, document_ids_json, \
                       database_block_ids_json, payload_json, projection_impact_json, committed_at \
                     ) VALUES ('project-1', 'epoch-1', 'library_changed', '[]', '[]', '[]', '{}', \
                       '{\"kind\":\"none\"}', ?1)",
                    [NOW],
                )?;
                Ok(())
            })
            .expect("advance Library sequence");
        let LibraryReadValue::Children {
            items,
            next_cursor,
            has_more,
            ..
        } = module
            .read(
                &persistent_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::Children {
                        parent: LibraryNavigationParent::Library,
                        cursor: Some(cursor),
                        limit: Some(2),
                        force_include_target: None,
                    },
                },
            )
            .expect("continuation survives unrelated writes")
            .value
        else {
            panic!("paged roots continuation");
        };
        assert_eq!(items.len(), 1);
        assert_eq!(next_cursor, None);
        assert!(!has_more);

        module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "create:move-destination-parent".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::CreatePage {
                        page_id: MOVE_SOURCE_PAGE.to_owned(),
                        document_id: MOVE_SOURCE_DOCUMENT.to_owned(),
                        title: "Intermediate".to_owned(),
                        parent: LibraryWriteParent::Library { before: None },
                    },
                },
            )
            .expect("create move destination parent");
        module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "create:move-destination-descendant".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::CreatePage {
                        page_id: MOVE_DESCENDANT_PAGE.to_owned(),
                        document_id: MOVE_DESCENDANT_DOCUMENT.to_owned(),
                        title: "Nested".to_owned(),
                        parent: LibraryWriteParent::Page {
                            page_id: MOVE_SOURCE_PAGE.to_owned(),
                            expected_document_generation: 1,
                            expected_document_head_seq: 1,
                            before: None,
                            insertion: None,
                        },
                    },
                },
            )
            .expect("create move destination descendant");
        let LibraryReadValue::MoveDestinations {
            items,
            root_is_current,
            total,
            ..
        } = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::MoveDestinations {
                        target: nodex_core_contracts::library::LibraryPlacedResourceTarget::Page {
                            page_id: MOVE_SOURCE_PAGE.to_owned(),
                        },
                        scope: LibraryMoveDestinationScope::Suggested,
                        cursor: None,
                        limit: None,
                    },
                },
            )
            .expect("move destinations")
            .value
        else {
            panic!("move destinations");
        };
        assert!(root_is_current);
        assert!(items.iter().all(|item| {
            item.page_id != MOVE_SOURCE_PAGE && item.page_id != MOVE_DESCENDANT_PAGE
        }));
        assert_eq!(usize::try_from(total).expect("bounded total"), items.len());
        let (root_document_head, row_document_head) = kernel
            .writer()
            .call(|connection| {
                let read_head = |document_id: &str| {
                    connection.query_row(
                        "SELECT generation, head_seq FROM documents WHERE id = ?1",
                        [document_id],
                        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
                    )
                };
                Ok((read_head(ROOT_DOCUMENT)?, read_head(ROW_DOCUMENT)?))
            })
            .expect("destination Document heads");
        let root_destination = items
            .iter()
            .find(|item| item.page_id == ROOT_PAGE)
            .expect("root Page destination");
        assert!(!root_destination.is_current);
        assert_eq!(root_destination.path, Vec::<String>::new());
        assert_eq!(
            (
                root_destination.document_generation,
                root_destination.document_head_seq,
            ),
            root_document_head,
        );
        let database_row = items
            .iter()
            .find(|item| item.page_id == ROW_PAGE)
            .expect("Database row destination");
        assert_eq!(database_row.path, ["Cards"]);
        assert_eq!(
            (
                database_row.document_generation,
                database_row.document_head_seq,
            ),
            row_document_head,
        );
        let LibraryReadValue::MoveDestinations {
            current_destination: Some(current_destination),
            ..
        } = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::MoveDestinations {
                        target: nodex_core_contracts::library::LibraryPlacedResourceTarget::Page {
                            page_id: MOVE_DESCENDANT_PAGE.to_owned(),
                        },
                        scope: LibraryMoveDestinationScope::Suggested,
                        cursor: None,
                        limit: Some(1),
                    },
                },
            )
            .expect("current move destination")
            .value
        else {
            panic!("current move destination");
        };
        assert_eq!(current_destination.page_id, MOVE_SOURCE_PAGE);
        assert!(current_destination.is_current);
        assert_eq!(current_destination.path, Vec::<String>::new());
        let source_document_head = kernel
            .writer()
            .call(|connection| {
                connection
                    .query_row(
                        "SELECT generation, head_seq FROM documents WHERE id = ?1",
                        [MOVE_SOURCE_DOCUMENT],
                        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
                    )
                    .map_err(Into::into)
            })
            .expect("current destination Document head");
        assert_eq!(
            (
                current_destination.document_generation,
                current_destination.document_head_seq,
            ),
            source_document_head,
        );
        let LibraryReadValue::PageRelocationDestinations {
            items: suggested_destinations,
            ..
        } = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageRelocationDestinations {
                        page_id: MOVE_DESCENDANT_PAGE.to_owned(),
                        scope: LibraryPageRelocationDestinationScope::PageSuggested,
                        cursor: None,
                        limit: Some(8),
                    },
                },
            )
            .expect("suggested Page relocation destinations")
            .value
        else {
            panic!("suggested Page relocation destinations");
        };
        assert_eq!(
            suggested_destinations
                .first()
                .map(|destination| destination.key.as_str()),
            Some("page:page:move-source")
        );
        assert!(suggested_destinations[0].is_current);
        assert!(
            suggested_destinations
                .iter()
                .all(|destination| destination.key != format!("page:{MOVE_DESCENDANT_PAGE}"))
        );
        let LibraryReadValue::PageRelocationDestinations {
            items: current_only,
            next_cursor: Some(current_only_cursor),
            has_more: true,
            ..
        } = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageRelocationDestinations {
                        page_id: MOVE_DESCENDANT_PAGE.to_owned(),
                        scope: LibraryPageRelocationDestinationScope::PageSuggested,
                        cursor: None,
                        limit: Some(1),
                    },
                },
            )
            .expect("one-row suggested Page relocation window")
            .value
        else {
            panic!("one-row suggested Page relocation window");
        };
        assert_eq!(current_only.len(), 1);
        assert!(current_only[0].is_current);
        let LibraryReadValue::PageRelocationDestinations {
            items: after_current_only,
            ..
        } = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageRelocationDestinations {
                        page_id: MOVE_DESCENDANT_PAGE.to_owned(),
                        scope: LibraryPageRelocationDestinationScope::PageSuggested,
                        cursor: Some(current_only_cursor),
                        limit: Some(1),
                    },
                },
            )
            .expect("suggested Page relocation continuation")
            .value
        else {
            panic!("suggested Page relocation continuation");
        };
        assert_eq!(after_current_only.len(), 1);
        assert!(!after_current_only[0].is_current);
        let LibraryReadValue::PageRelocationDestinations {
            items: database_destinations,
            total: 1,
            ..
        } = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageRelocationDestinations {
                        page_id: ROW_PAGE.to_owned(),
                        scope: LibraryPageRelocationDestinationScope::Databases { query: None },
                        cursor: None,
                        limit: Some(20),
                    },
                },
            )
            .expect("Database relocation destinations")
            .value
        else {
            panic!("Database relocation destinations");
        };
        assert_eq!(database_destinations.len(), 1);
        assert!(database_destinations[0].is_current);
        assert_eq!(database_destinations[0].title, "Cards");
        assert_eq!(database_destinations[0].path, ["Library reads"]);

        let LibraryReadValue::PageRelocationDestinations {
            items: descendant_destinations,
            ..
        } = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageRelocationDestinations {
                        page_id: MOVE_SOURCE_PAGE.to_owned(),
                        scope: LibraryPageRelocationDestinationScope::PageSearch {
                            query: "Descendant".to_owned(),
                        },
                        cursor: None,
                        limit: Some(20),
                    },
                },
            )
            .expect("cycle-safe Page relocation destinations")
            .value
        else {
            panic!("cycle-safe Page relocation destinations");
        };
        assert!(descendant_destinations.is_empty());

        let LibraryReadValue::PageRelocationDestinations {
            items: page_destinations,
            ..
        } = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageRelocationDestinations {
                        page_id: ROW_PAGE.to_owned(),
                        scope: LibraryPageRelocationDestinationScope::PageSearch {
                            query: "Intermediate".to_owned(),
                        },
                        cursor: None,
                        limit: Some(20),
                    },
                },
            )
            .expect("Page relocation destinations")
            .value
        else {
            panic!("Page relocation destinations");
        };
        let page_destination = page_destinations
            .iter()
            .find(|destination| destination.key == format!("page:{MOVE_SOURCE_PAGE}"))
            .expect("Page relocation target");
        assert_eq!(page_destination.path, Vec::<String>::new());
        let moved = module
            .apply(
                &context(),
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "relocate:row-to-page".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::MovePage {
                        page_id: ROW_PAGE.to_owned(),
                        destination: page_destination.destination.clone(),
                        expected_etag: Some(page_destination.expected_move_etag.clone()),
                    },
                },
            )
            .expect("relocate Database Page below a Page");
        let undo_token = moved
            .committed
            .value
            .block_transfer
            .as_ref()
            .and_then(|result| result.undo_token.clone())
            .expect("identity-preserving relocation Undo token");
        let mut tampered_undo_token = undo_token.clone();
        tampered_undo_token.recipe_hash = "tampered-recipe-hash".to_owned();
        let tampered_undo = module
            .apply(
                &context(),
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "undo:row-relocation-tampered".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::UndoPageRelocation {
                        token: tampered_undo_token,
                    },
                },
            )
            .expect_err("tampered Page relocation token fails closed");
        assert_eq!(tampered_undo.code, CoreErrorCode::Unauthorized);
        let mut stale_epoch_undo_token = undo_token.clone();
        stale_epoch_undo_token.store_epoch = "epoch:stale".to_owned();
        let stale_epoch_undo = module
            .apply(
                &context(),
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "undo:row-relocation-stale-epoch".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::UndoPageRelocation {
                        token: stale_epoch_undo_token,
                    },
                },
            )
            .expect_err("stale Page relocation token fails closed");
        assert_eq!(stale_epoch_undo.code, CoreErrorCode::StaleStoreEpoch);
        let consumed_undo_token = undo_token.clone();
        let undone = module
            .apply(
                &context(),
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "undo:row-relocation".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::UndoPageRelocation { token: undo_token },
                },
            )
            .expect("Undo Database Page relocation");
        let undo_result = undone
            .committed
            .value
            .page_relocation_undo
            .expect("Page relocation Undo result");
        assert_eq!(undo_result.page_id, ROW_PAGE);
        assert!(matches!(
            undo_result.final_location,
            LibraryBlockLocation::DataSource {
                ref data_source_id,
                ..
            } if data_source_id == SOURCE
        ));
        let restored_status = kernel
            .writer()
            .call(|connection| {
                connection
                    .query_row(
                        "SELECT value.value_json FROM data_source_property_values value \
                         JOIN data_source_page_memberships membership \
                           ON membership.id = value.membership_id \
                          AND membership.data_source_id = value.data_source_id \
                         WHERE membership.page_block_id = ?1 \
                           AND membership.data_source_id = ?2 \
                           AND membership.removed_at IS NULL \
                           AND value.property_id = 'status'",
                        params![ROW_PAGE, SOURCE],
                        |row| row.get::<_, String>(0),
                    )
                    .map_err(Into::into)
            })
            .expect("restored source workflow status");
        assert_eq!(restored_status, "\"triage\"");
        let duplicate_undo = module
            .apply(
                &context(),
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "undo:row-relocation-again".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::UndoPageRelocation {
                        token: consumed_undo_token,
                    },
                },
            )
            .expect_err("Page relocation Undo token is one-shot");
        assert_eq!(
            duplicate_undo.code,
            CoreErrorCode::RevisionConflict,
            "{duplicate_undo:?}"
        );
        let relocate_to_database = |page_id: &str, operation_id: &str| {
            let LibraryReadValue::PageRelocationDestinations { items, .. } = module
                .read(
                    &context(),
                    ModuleReadRequest {
                        contract_version: LIBRARY_CONTRACT_VERSION,
                        read: LibraryRead::PageRelocationDestinations {
                            page_id: page_id.to_owned(),
                            scope: LibraryPageRelocationDestinationScope::Databases { query: None },
                            cursor: None,
                            limit: Some(20),
                        },
                    },
                )
                .expect("Database destination for standalone or nested Page")
                .value
            else {
                panic!("Database destination for standalone or nested Page");
            };
            let destination = items
                .into_iter()
                .find(|destination| !destination.is_current)
                .expect("non-current Database destination");
            module
                .apply(
                    &context(),
                    ModuleApplyRequest {
                        contract_version: LIBRARY_CONTRACT_VERSION,
                        operation_id: operation_id.to_owned(),
                        store_epoch: StoreEpoch("epoch-1".to_owned()),
                        intent: LibraryIntent::MovePage {
                            page_id: page_id.to_owned(),
                            destination: destination.destination,
                            expected_etag: Some(destination.expected_move_etag),
                        },
                    },
                )
                .expect("relocate standalone or nested Page to Database")
                .committed
                .value
                .block_transfer
                .and_then(|result| result.undo_token)
                .expect("all Page relocation sources mint Undo")
        };

        let root_undo_token = relocate_to_database(ROOT_PAGE, "relocate:root-to-database");
        module
            .apply(
                &context(),
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "undo:root-relocation".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::UndoPageRelocation {
                        token: root_undo_token,
                    },
                },
            )
            .expect("Undo Library-root Page relocation");
        let (root_parent, root_order) = kernel
            .writer()
            .call(|connection| {
                let parent = connection.query_row(
                    "SELECT parent_kind, parent_id FROM pages WHERE block_id = ?1",
                    [ROOT_PAGE],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )?;
                let order = connection
                    .prepare(
                        "SELECT block_id FROM library_block_placements \
                         WHERE library_id = 'library-1' ORDER BY rank_key, block_id",
                    )?
                    .query_map([], |row| row.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                Ok((parent, order))
            })
            .expect("restored Library-root placement");
        assert_eq!(root_parent, ("library".to_owned(), "library-1".to_owned()));
        assert!(
            root_order
                .windows(2)
                .any(|window| window == [ROOT_PAGE, DATABASE]),
            "restored root order: {root_order:?}"
        );

        let nested_undo_token =
            relocate_to_database(MOVE_DESCENDANT_PAGE, "relocate:nested-to-database");
        let (source_generation, source_head_seq) = kernel
            .writer()
            .call(|connection| {
                connection
                    .query_row(
                        "SELECT generation, head_seq FROM documents WHERE id = ?1",
                        [MOVE_SOURCE_DOCUMENT],
                        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
                    )
                    .map_err(Into::into)
            })
            .expect("source Document head after nested relocation");
        OwnedDocumentModule::new("profile-1", "library-1", &kernel)
            .apply(
                &context(),
                ModuleApplyRequest {
                    contract_version: OWNED_DOCUMENT_CONTRACT_VERSION,
                    operation_id: "edit:nested-relocation-source".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: OwnedDocumentIntent::ApplyOperationBatch {
                        document_id: MOVE_SOURCE_DOCUMENT.to_owned(),
                        generation: source_generation,
                        expected_head_seq: source_head_seq,
                        operations: vec![ContractDocumentBlockOperation::InsertBlock {
                            block: serde_json::json!({
                                "id": "018f0000-0000-7000-8000-000000000099",
                                "type": "paragraph",
                                "props": {},
                                "content": [{
                                    "type": "text",
                                    "text": "Keep this edit",
                                    "styles": {}
                                }],
                                "children": []
                            }),
                            parent_block_id: None,
                            before_block_id: None,
                        }],
                        actor: serde_json::json!({ "kind": "test" }),
                    },
                },
            )
            .expect("edit source Document while nested Page is relocated");
        module
            .apply(
                &context(),
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "undo:nested-relocation".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::UndoPageRelocation {
                        token: nested_undo_token,
                    },
                },
            )
            .expect("Undo nested Page relocation");
        let (nested_parent, shell_document_id, unrelated_edit_document_id) = kernel
            .writer()
            .call(|connection| {
                let parent = connection.query_row(
                    "SELECT parent_kind, parent_id FROM pages WHERE block_id = ?1",
                    [MOVE_DESCENDANT_PAGE],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )?;
                let document_id = connection.query_row(
                    "SELECT document_id FROM document_block_index \
                     WHERE block_id = ?1",
                    [MOVE_DESCENDANT_PAGE],
                    |row| row.get::<_, String>(0),
                )?;
                let unrelated_edit_document_id = connection.query_row(
                    "SELECT document_id FROM document_block_index WHERE block_id = ?1",
                    ["018f0000-0000-7000-8000-000000000099"],
                    |row| row.get::<_, String>(0),
                )?;
                Ok((parent, document_id, unrelated_edit_document_id))
            })
            .expect("restored nested Page shell");
        assert_eq!(
            nested_parent,
            ("page".to_owned(), MOVE_SOURCE_PAGE.to_owned())
        );
        assert_eq!(shell_document_id, MOVE_SOURCE_DOCUMENT);
        assert_eq!(unrelated_edit_document_id, MOVE_SOURCE_DOCUMENT);

        let stale_undo_token =
            relocate_to_database(MOVE_DESCENDANT_PAGE, "relocate:nested-for-stale-undo");
        let LibraryReadValue::PageRelocationDestinations {
            items: library_destinations,
            ..
        } = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageRelocationDestinations {
                        page_id: MOVE_DESCENDANT_PAGE.to_owned(),
                        scope: LibraryPageRelocationDestinationScope::PageChildren {
                            parent: LibraryNavigationParent::Library,
                        },
                        cursor: None,
                        limit: Some(20),
                    },
                },
            )
            .expect("Library destination before stale Undo")
            .value
        else {
            panic!("Library destination before stale Undo");
        };
        let library_destination = library_destinations
            .into_iter()
            .find(|destination| {
                destination.kind
                    == nodex_core_contracts::library::LibraryPageRelocationDestinationKind::Library
            })
            .expect("Pages top-level destination");
        module
            .apply(
                &context(),
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "relocate:nested-again".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::MovePage {
                        page_id: MOVE_DESCENDANT_PAGE.to_owned(),
                        destination: library_destination.destination,
                        expected_etag: Some(library_destination.expected_move_etag),
                    },
                },
            )
            .expect("relocate Page again before stale Undo");
        let stale_undo = module
            .apply(
                &context(),
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "undo:stale-nested-relocation".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::UndoPageRelocation {
                        token: stale_undo_token,
                    },
                },
            )
            .expect_err("a later relocation invalidates the old Undo token");
        assert_eq!(stale_undo.code, CoreErrorCode::RevisionConflict);
        let parent_after_stale_undo = kernel
            .writer()
            .call(|connection| {
                connection
                    .query_row(
                        "SELECT parent_kind, parent_id FROM pages WHERE block_id = ?1",
                        [MOVE_DESCENDANT_PAGE],
                        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                    )
                    .map_err(Into::into)
            })
            .expect("Page parent after rejected stale Undo");
        assert_eq!(
            parent_after_stale_undo,
            ("library".to_owned(), "library-1".to_owned())
        );
        kernel
            .writer()
            .call(|connection| {
                // The fixture now models a card with a nested Page in a Database hosted by
                // an archived Page. Use separate names for the Database and its Data Source.
                connection.execute(
                    "UPDATE pages SET parent_kind = 'data_source', parent_id = ?1 WHERE block_id = ?2",
                    params![SOURCE, ROW_PAGE],
                )?;
                connection.execute(
                    "UPDATE pages SET parent_kind = 'page', parent_id = ?1 WHERE block_id = ?2",
                    params![ROW_PAGE, NESTED_PAGE],
                )?;
                connection.execute(
                    "UPDATE blocks SET lifecycle = 'archived' WHERE id = ?1",
                    [ROOT_PAGE],
                )?;
                connection.execute(
                    "UPDATE project_database_bindings SET lifecycle = 'inactive' WHERE project_id = 'project-1'",
                    [],
                )?;
                connection.execute(
                    "DELETE FROM library_block_placements WHERE block_id IN (?1, ?2)",
                    params![DATABASE, PRIMARY_CANVAS],
                )?;
                connection.execute(
                    "INSERT INTO document_block_index(document_id, block_id, ordinal, block_type, text, projected_seq)
                     VALUES (?1, ?2, 10, 'database', '', 1), (?1, ?3, 11, 'canvas', '', 1)",
                    params![ROOT_DOCUMENT, DATABASE, PRIMARY_CANVAS],
                )?;
                Ok(())
            })
            .expect("host the Database and Canvas");
        let trail = segments(page_target(NESTED_PAGE));
        assert!(matches!(
            trail.as_slice(),
            [
                LibraryLocationSegment::Page { page_id: host, lifecycle: LibraryLifecycle::Archived, .. },
                LibraryLocationSegment::Database { database_id, primary_project_id: None, .. },
                LibraryLocationSegment::Page { page_id: card, .. }
            ] if host == ROOT_PAGE && database_id == DATABASE && card == ROW_PAGE
        ));
        assert_eq!(super::location::label(&trail), "Untitled / Cards / Say hi");
        assert_eq!(segments(page_target(ROW_PAGE)), trail[..2]);
        assert_eq!(
            segments(LibraryRouteTarget::Canvas {
                canvas_id: PRIMARY_CANVAS.to_owned()
            }),
            trail[..1]
        );
        assert_eq!(
            segments(LibraryRouteTarget::View {
                view_id: VIEW.to_owned()
            }),
            trail[..1]
        );
        let LibraryReadValue::Path { nodes, .. } = read(LibraryRead::Path {
            target: page_target(NESTED_PAGE),
        }) else {
            panic!("navigation path");
        };
        assert!(matches!(
            nodes.as_slice(),
            [
                LibraryNavigationNode::Page { page_id: host, .. },
                LibraryNavigationNode::Database { database_id, .. },
                LibraryNavigationNode::Page { page_id: card, .. },
                LibraryNavigationNode::Page { page_id: child, .. }
            ] if host == ROOT_PAGE && database_id == DATABASE && card == ROW_PAGE && child == NESTED_PAGE
        ));

        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE blocks SET lifecycle = 'deleted' WHERE id = ?1",
                    [ROW_PAGE],
                )?;
                Ok(())
            })
            .expect("delete keyed Page tombstone");
        let target = page_target(ROW_PAGE);
        assert_eq!(
            locate(target.clone()),
            LibraryResourceLocation::Missing { target }
        );

        let LibraryReadValue::PageKeyTarget { value } = module
            .read(
                &root_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageKeyTarget {
                        page_key: "RND-1".to_owned(),
                    },
                },
            )
            .expect("deleted Page key is non-oracular")
            .value
        else {
            panic!("Page-key target");
        };
        assert_eq!(
            value,
            nodex_core_contracts::library::LibraryPageKeyTarget::NotFound,
        );
    }

    #[test]
    fn native_block_transfer_moves_copies_and_replays_document_subtrees() {
        for project_id in [Some("project-1"), None] {
            native_block_transfer_moves_copies_and_replays_document_subtrees_for_route(project_id);
        }
    }

    fn native_block_transfer_moves_copies_and_replays_document_subtrees_for_route(
        project_id: Option<&str>,
    ) {
        const NOW: &str = "2026-07-19T23:30:00.000Z";
        const SOURCE_PAGE: &str = "018f0000-0000-7000-8000-000000000101";
        const TARGET_PAGE: &str = "018f0000-0000-7000-8000-000000000102";
        const SOURCE_DOCUMENT: &str = "document:transfer-source";
        const TARGET_DOCUMENT: &str = "document:transfer-target";
        let persistent_context = BoundModuleContext {
            actor: nodex_core_contracts::Actor::Service {
                kind: nodex_core_contracts::ServiceKind::Maintenance,
            },
            authorizing_member_id: None,
            editor_history_owner: None,
            principal: None,
            agent_attribution: None,
            profile_id: ProfileId("profile-1".to_owned()),
            library_id: LibraryId("library-1".to_owned()),
            project_id: project_id.map(|id| ProjectId(id.to_owned())),
            connection_id: "connection:block-transfer".to_owned(),
            adapter: AdapterKind::Test,
        };
        let directory = tempdir().expect("Profile");
        let home = directory.path().canonicalize().expect("absolute Profile");
        let kernel = SqliteStoreKernel::open_test(&home).expect("fresh store");
        kernel
            .writer()
            .call(|connection| {
                with_immediate_transaction(connection, |transaction| {
                    transaction.execute(
                        "INSERT INTO profiles(id, created_at, updated_at) VALUES ('profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO libraries(id, profile_id, created_at, updated_at) \
                         VALUES ('library-1', 'profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO projects(id, library_id, name, created, updated) \
                         VALUES ('project-1', 'library-1', 'Transfer', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) \
                         VALUES (1, 'epoch-1', ?1, ?1)",
                        [NOW],
                    )?;
                    Ok(())
                })
            })
            .expect("seed authority");
        let module = LibraryModule::new("profile-1", "library-1", &kernel);
        for (operation_id, page_id, document_id, title) in [
            (
                "create-transfer-source",
                SOURCE_PAGE,
                SOURCE_DOCUMENT,
                "Source",
            ),
            (
                "create-transfer-target",
                TARGET_PAGE,
                TARGET_DOCUMENT,
                "Target",
            ),
        ] {
            module
                .apply(
                    &persistent_context,
                    ModuleApplyRequest {
                        contract_version: LIBRARY_CONTRACT_VERSION,
                        operation_id: operation_id.to_owned(),
                        store_epoch: StoreEpoch("epoch-1".to_owned()),
                        intent: LibraryIntent::CreatePage {
                            page_id: page_id.to_owned(),
                            document_id: document_id.to_owned(),
                            title: title.to_owned(),
                            parent: LibraryWriteParent::Library { before: None },
                        },
                    },
                )
                .expect("create transfer Page");
        }
        let source_root = kernel
            .readers()
            .read_default(|connection| {
                connection.query_row(
                    "SELECT block_id FROM document_block_index WHERE document_id = ?1 ORDER BY ordinal LIMIT 1",
                    [SOURCE_DOCUMENT],
                    |row| row.get::<_, String>(0),
                ).map_err(Into::into)
            })
            .expect("source root");
        let move_intent = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Move,
            root_block_ids: vec![source_root.clone()],
            causal_dependencies: document_heads(&kernel, &[SOURCE_DOCUMENT, TARGET_DOCUMENT]),
            source: LibraryBlockTransferSource::Page {
                page_id: SOURCE_PAGE.to_owned(),
            },
            target: LibraryBlockTransferTarget::Page {
                page_id: TARGET_PAGE.to_owned(),
                parent_block_id: None,
                before_block_id: None,
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let mut stale_intent = move_intent.clone();
        stale_intent.causal_dependencies[0].expected_head_seq += 1;
        let stale = module
            .apply(
                &persistent_context,
                transfer_request("move-transfer-with-stale-head", stale_intent),
            )
            .expect_err("a stale causal Document head must reject the transfer");
        assert_eq!(stale.code, CoreErrorCode::RevisionConflict);

        let moved = module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "move-transfer-root".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: move_intent.clone(),
                    },
                },
            )
            .expect("move subtree");
        let moved_result = moved
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("transfer result");
        assert_eq!(moved_result.document_commits.len(), 2);
        assert_eq!(moved_result.final_location_revisions[&source_root], 2);
        assert_eq!(
            moved.committed.receipt.affected_page_ids,
            vec![SOURCE_PAGE.to_owned(), TARGET_PAGE.to_owned()]
        );
        let source_remainder = kernel
            .readers()
            .read_default(|connection| {
                let mut statement = connection.prepare(
                    "SELECT block_id FROM document_block_index \
                     WHERE document_id = ?1 ORDER BY ordinal",
                )?;
                statement
                    .query_map([SOURCE_DOCUMENT], |row| row.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(Into::into)
            })
            .expect("source editable remainder");
        assert_eq!(source_remainder.len(), 1);
        assert_ne!(source_remainder[0], source_root);
        let transfer_document_event_kinds = kernel
            .readers()
            .read_default(|connection| {
                let mut statement = connection.prepare(
                    "SELECT kind FROM change_log \
                     WHERE kind LIKE 'owned_document.%' \
                       AND json_extract(payload_json, '$.localCommitId') = ?1 \
                     ORDER BY seq",
                )?;
                statement
                    .query_map(["move-transfer-root"], |row| row.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(Into::into)
            })
            .expect("transfer Document events");
        assert_eq!(
            transfer_document_event_kinds,
            vec![
                "owned_document.document_updated".to_owned(),
                "owned_document.document_updated".to_owned(),
            ]
        );
        let mut reconnected = persistent_context.clone();
        reconnected.connection_id = "connection:reconnected".to_owned();
        let prepare_count = module.block_transfer_metrics().page_parent_prepare.count;
        let replay = module
            .apply(
                &reconnected,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "move-transfer-root".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: move_intent,
                    },
                },
            )
            .expect("apply-path replay");
        assert!(replay.committed.receipt.mutation.duplicate);
        assert_eq!(
            module.block_transfer_metrics().page_parent_prepare.count,
            prepare_count,
            "an idempotent apply replay must not repeat heavy Yrs preparation"
        );

        let copy_intent = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Copy,
            root_block_ids: vec![source_root.clone()],
            causal_dependencies: document_heads(&kernel, &[TARGET_DOCUMENT, SOURCE_DOCUMENT]),
            source: LibraryBlockTransferSource::Document {
                document_id: TARGET_DOCUMENT.to_owned(),
            },
            target: LibraryBlockTransferTarget::Document {
                document_id: SOURCE_DOCUMENT.to_owned(),
                parent_block_id: None,
                before_block_id: None,
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let copied = module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "copy-transfer-root".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: copy_intent,
                    },
                },
            )
            .expect("copy subtree");
        let copied_result = copied.committed.value.block_transfer.expect("copy result");
        let copied_root = copied_result.copied_block_ids[&source_root].clone();
        assert_ne!(copied_root, source_root);
        assert_eq!(copied_result.document_commits.len(), 1);
        assert!(kernel
            .readers()
            .read_default(move |connection| {
                connection
                    .query_row(
                        "SELECT 1 FROM document_block_index WHERE document_id = ?1 AND block_id = ?2",
                        params![SOURCE_DOCUMENT, copied_root],
                        |_| Ok(()),
                    )
                    .optional()
                    .map(|row| row.is_some())
                    .map_err(Into::into)
            })
            .expect("copied root projection"));

        // Once retention removes the content checkpoint, History shows the
        // durable relocation evidence for both Project and Library operations.
        kernel
            .writer()
            .call(|connection| {
                assert_eq!(
                    connection.execute(
                        "DELETE FROM document_versions WHERE document_id = ?1 \
                         AND source_mutation_id = ?2 AND pinned = 0",
                        params![SOURCE_DOCUMENT, "move-transfer-root"],
                    )?,
                    1
                );
                Ok(())
            })
            .expect("expire the source checkpoint");
        let history = kernel
            .readers()
            .read_default(|connection| {
                history::page_history(connection, "library-1", None, SOURCE_PAGE, None, None)
            })
            .expect("history after checkpoint retention");
        assert!(history.entries.iter().any(|entry| matches!(
            entry,
            nodex_core_contracts::library::LibraryPageHistoryEntry::BlockRelocation {
                entry, relocation_id: Some(id), direction, ..
            } if id == "move-transfer-root"
                && *direction == nodex_core_contracts::library::LibraryBlockRelocationDirection::OutOfPage
                && entry.evidence == nodex_core_contracts::library::LibraryPageHistoryEvidence::Verified
        )), "the move remains visible as verified activity: {history:?}");
    }

    #[test]
    fn cross_project_block_transfers_preserve_library_ownership() {
        const NOW: &str = "2026-07-20T00:10:00.000Z";
        const LOCAL_SOURCE_PAGE: &str = "018f0000-0000-7000-8000-000000000201";
        const FOREIGN_SOURCE_PAGE: &str = "018f0000-0000-7000-8000-000000000202";
        const FOREIGN_TARGET_PAGE: &str = "018f0000-0000-7000-8000-000000000203";
        const LOCAL_SOURCE_DOCUMENT: &str = "document:transfer-local-source";
        const FOREIGN_SOURCE_DOCUMENT: &str = "document:transfer-foreign-source";
        const FOREIGN_TARGET_DOCUMENT: &str = "document:transfer-foreign-target";
        let context_for = |project_id: &str| BoundModuleContext {
            actor: nodex_core_contracts::Actor::Service {
                kind: nodex_core_contracts::ServiceKind::Maintenance,
            },
            authorizing_member_id: None,
            editor_history_owner: None,
            principal: None,
            agent_attribution: None,
            profile_id: ProfileId("profile-1".to_owned()),
            library_id: LibraryId("library-1".to_owned()),
            project_id: Some(ProjectId(project_id.to_owned())),
            connection_id: format!("connection:{project_id}:block-transfer"),
            adapter: AdapterKind::Test,
        };
        let local_context = context_for("project-1");
        let foreign_context = context_for("project-2");
        let directory = tempdir().expect("Profile");
        let home = directory.path().canonicalize().expect("absolute Profile");
        let kernel = SqliteStoreKernel::open_test(&home).expect("fresh store");
        kernel
            .writer()
            .call(|connection| {
                with_immediate_transaction(connection, |transaction| {
                    transaction.execute(
                        "INSERT INTO profiles(id, created_at, updated_at) VALUES ('profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO libraries(id, profile_id, created_at, updated_at) \
                         VALUES ('library-1', 'profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    for (project_id, name) in
                        [("project-1", "Requester"), ("project-2", "Storage")]
                    {
                        transaction.execute(
                            "INSERT INTO projects(id, library_id, name, created, updated) \
                             VALUES (?1, 'library-1', ?2, ?3, ?3)",
                            params![project_id, name, NOW],
                        )?;
                    }
                    transaction.execute(
                        "INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) \
                         VALUES (1, 'epoch-1', ?1, ?1)",
                        [NOW],
                    )?;
                    Ok(())
                })
            })
            .expect("seed authority");
        let module = LibraryModule::new("profile-1", "library-1", &kernel);
        for (context, operation_id, page_id, document_id, title) in [
            (
                &local_context,
                "create-local-transfer-source",
                LOCAL_SOURCE_PAGE,
                LOCAL_SOURCE_DOCUMENT,
                "Local source",
            ),
            (
                &foreign_context,
                "create-foreign-transfer-source",
                FOREIGN_SOURCE_PAGE,
                FOREIGN_SOURCE_DOCUMENT,
                "Foreign source",
            ),
            (
                &foreign_context,
                "create-foreign-transfer-target",
                FOREIGN_TARGET_PAGE,
                FOREIGN_TARGET_DOCUMENT,
                "Foreign target",
            ),
        ] {
            module
                .apply(
                    context,
                    ModuleApplyRequest {
                        contract_version: LIBRARY_CONTRACT_VERSION,
                        operation_id: operation_id.to_owned(),
                        store_epoch: StoreEpoch("epoch-1".to_owned()),
                        intent: LibraryIntent::CreatePage {
                            page_id: page_id.to_owned(),
                            document_id: document_id.to_owned(),
                            title: title.to_owned(),
                            parent: LibraryWriteParent::Library { before: None },
                        },
                    },
                )
                .expect("create transfer Page");
        }
        let roots = kernel
            .readers()
            .read_default(|connection| {
                let read_root = |document_id: &str| {
                    connection.query_row(
                        "SELECT block_id FROM document_block_index \
                         WHERE document_id = ?1 ORDER BY ordinal LIMIT 1",
                        [document_id],
                        |row| row.get::<_, String>(0),
                    )
                };
                Ok((
                    read_root(LOCAL_SOURCE_DOCUMENT)?,
                    read_root(FOREIGN_SOURCE_DOCUMENT)?,
                ))
            })
            .expect("source roots");
        let copy_from_foreign = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Copy,
            root_block_ids: vec![roots.1.clone()],
            causal_dependencies: document_heads(
                &kernel,
                &[FOREIGN_SOURCE_DOCUMENT, LOCAL_SOURCE_DOCUMENT],
            ),
            source: LibraryBlockTransferSource::Page {
                page_id: FOREIGN_SOURCE_PAGE.to_owned(),
            },
            target: LibraryBlockTransferTarget::Document {
                document_id: LOCAL_SOURCE_DOCUMENT.to_owned(),
                parent_block_id: None,
                before_block_id: None,
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let copy_foreign_page = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Copy,
            root_block_ids: vec![FOREIGN_SOURCE_PAGE.to_owned()],
            causal_dependencies: Vec::new(),
            source: LibraryBlockTransferSource::Library {
                library_id: "library-1".to_owned(),
            },
            target: LibraryBlockTransferTarget::Library {
                library_id: "library-1".to_owned(),
                before_block_id: None,
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };

        let plan_read = |intent| {
            module.read(
                &local_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::BlockTransferPresentationPlan {
                        operation_id: "copy-granted-page-to-library".into(),
                        store_epoch: "epoch-1".into(),
                        intent,
                    },
                },
            )
        };
        let LibraryReadValue::BlockTransferPresentationPlan { value: plan } =
            plan_read(copy_foreign_page.clone())
                .expect("read-only Page copy plan")
                .value
        else {
            panic!("Page copy plan");
        };
        let mut foreign_library = copy_foreign_page.clone();
        foreign_library.source = LibraryBlockTransferSource::Library {
            library_id: "other-library".into(),
        };
        assert_eq!(
            plan_read(foreign_library).unwrap_err().code,
            CoreErrorCode::Unauthorized
        );

        let copied_page = module
            .apply(
                &local_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "copy-granted-page-to-library".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: copy_foreign_page,
                    },
                },
            )
            .expect("copy granted Page into the requesting Project");
        let copied_page_id = copied_page
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("Page copy result")
            .copied_block_ids[FOREIGN_SOURCE_PAGE]
            .clone();
        assert_eq!(plan.roots[0].result_page_id, copied_page_id);

        let copied = module
            .apply(
                &local_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "copy-from-granted-source".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: copy_from_foreign,
                    },
                },
            )
            .expect("copy from granted source");
        let copied_root = copied
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("copy")
            .copied_block_ids[&roots.1]
            .clone();

        let move_foreign = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Move,
            root_block_ids: vec![roots.1.clone()],
            causal_dependencies: Vec::new(),
            source: LibraryBlockTransferSource::Document {
                document_id: FOREIGN_SOURCE_DOCUMENT.to_owned(),
            },
            target: LibraryBlockTransferTarget::Page {
                page_id: FOREIGN_TARGET_PAGE.to_owned(),
                parent_block_id: None,
                before_block_id: None,
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        module
            .apply(
                &local_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "move-between-granted-pages".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: move_foreign,
                    },
                },
            )
            .expect("move between granted Pages");

        let move_across_storage = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Move,
            root_block_ids: vec![roots.0.clone()],
            causal_dependencies: Vec::new(),
            source: LibraryBlockTransferSource::Page {
                page_id: LOCAL_SOURCE_PAGE.to_owned(),
            },
            target: LibraryBlockTransferTarget::Document {
                document_id: FOREIGN_TARGET_DOCUMENT.to_owned(),
                parent_block_id: None,
                before_block_id: None,
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        module
            .apply(
                &local_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "move-into-granted-storage".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: move_across_storage,
                    },
                },
            )
            .expect("move into granted storage");

        kernel
            .readers()
            .read_default(|connection| {
                let copied_library = connection.query_row(
                    "SELECT library_id FROM blocks WHERE id = ?1",
                    [&copied_root],
                    |row| row.get::<_, String>(0),
                )?;
                assert_eq!(copied_library, "library-1");
                let copied_page_library = connection.query_row(
                    "SELECT library_id FROM blocks WHERE id = ?1",
                    [&copied_page_id],
                    |row| row.get::<_, String>(0),
                )?;
                assert_eq!(copied_page_library, "library-1");
                let moved = connection.query_row(
                    "SELECT block.library_id, block_index.document_id, block.lifecycle \
                     FROM blocks block JOIN document_block_index block_index \
                       ON block_index.block_id = block.id \
                     WHERE block.id = ?1",
                    [&roots.0],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                        ))
                    },
                )?;
                assert_eq!(
                    moved,
                    (
                        "library-1".to_owned(),
                        FOREIGN_TARGET_DOCUMENT.to_owned(),
                        "active".to_owned(),
                    )
                );
                let same_storage_ledger = connection.query_row(
                    "SELECT project_id, library_id FROM block_relocations WHERE id = ?1",
                    ["move-between-granted-pages"],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )?;
                assert_eq!(
                    same_storage_ledger,
                    ("project-1".to_owned(), "library-1".to_owned())
                );
                let second_relocation_ledger = connection.query_row(
                    "SELECT project_id, library_id FROM block_relocations WHERE id = ?1",
                    ["move-into-granted-storage"],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )?;
                assert_eq!(
                    second_relocation_ledger,
                    ("project-1".to_owned(), "library-1".to_owned())
                );
                let relocation_count = connection.query_row(
                    "SELECT count(*) FROM block_relocations WHERE id = ?1",
                    ["move-into-granted-storage"],
                    |row| row.get::<_, i64>(0),
                )?;
                assert_eq!(relocation_count, 1);
                Ok(())
            })
            .expect("cross-storage transfer evidence");
    }

    #[test]
    fn library_target_promotes_and_wraps_document_roots_atomically() {
        for project_id in [Some("project-1"), None] {
            library_target_promotes_and_wraps_document_roots_atomically_for_route(project_id);
        }
    }

    fn library_target_promotes_and_wraps_document_roots_atomically_for_route(
        project_id: Option<&str>,
    ) {
        const NOW: &str = "2026-07-20T00:45:00.000Z";
        const PROMOTE_PAGE: &str = "018f0000-0000-7000-8000-000000000301";
        const WRAP_PAGE: &str = "018f0000-0000-7000-8000-000000000302";
        const ANCHOR_PAGE: &str = "018f0000-0000-7000-8000-000000000303";
        const MOVE_WRAP_PAGE: &str = "018f0000-0000-7000-8000-000000000304";
        const SOLE_PAGE: &str = "018f0000-0000-7000-8000-000000000305";
        const PROMOTE_DOCUMENT: &str = "document:promotion-source";
        const WRAP_DOCUMENT: &str = "document:wrapper-source";
        const ANCHOR_DOCUMENT: &str = "document:promotion-anchor";
        const MOVE_WRAP_DOCUMENT: &str = "document:move-wrapper-source";
        const SOLE_DOCUMENT: &str = "document:sole-block-source";
        const PROMOTE_SIBLING: &str = "018f0000-0000-7000-8000-000000000311";
        const PROMOTE_CHILD: &str = "018f0000-0000-7000-8000-000000000314";
        const SHORTHAND_ROOT: &str = "018f0000-0000-7000-8000-000000000317";
        const WRAP_SIBLING: &str = "018f0000-0000-7000-8000-000000000312";
        const WRAP_NESTED_ANCHOR: &str = "018f0000-0000-7000-8000-000000000313";
        const MOVE_WRAP_CHILD: &str = "018f0000-0000-7000-8000-000000000315";
        const MOVE_WRAP_SIBLING: &str = "018f0000-0000-7000-8000-000000000316";
        const DATABASE: &str = "018f0000-0000-7000-8000-000000000321";
        const DATA_SOURCE: &str = "018f0000-0000-7000-8000-000000000322";
        const VIEW: &str = "018f0000-0000-7000-8000-000000000323";
        const LIST_VIEW: &str = "018f0000-0000-7000-8000-000000000324";
        let context = BoundModuleContext {
            actor: nodex_core_contracts::Actor::Service {
                kind: nodex_core_contracts::ServiceKind::Maintenance,
            },
            authorizing_member_id: None,
            editor_history_owner: None,
            principal: None,
            agent_attribution: None,
            profile_id: ProfileId("profile-1".to_owned()),
            library_id: LibraryId("library-1".to_owned()),
            project_id: project_id.map(|id| ProjectId(id.to_owned())),
            connection_id: "connection:page-transformation".to_owned(),
            adapter: AdapterKind::Test,
        };
        let directory = tempdir().expect("Profile");
        let home = directory.path().canonicalize().expect("absolute Profile");
        let kernel = SqliteStoreKernel::open_test(&home).expect("fresh store");
        kernel
            .writer()
            .call(|connection| {
                with_immediate_transaction(connection, |transaction| {
                    transaction.execute(
                        "INSERT INTO profiles(id, created_at, updated_at) VALUES ('profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO libraries(id, profile_id, created_at, updated_at) \
                         VALUES ('library-1', 'profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO projects(id, library_id, name, created, updated) \
                         VALUES ('project-1', 'library-1', 'Transform', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) \
                         VALUES (1, 'epoch-1', ?1, ?1)",
                        [NOW],
                    )?;
                    Ok(())
                })
            })
            .expect("seed authority");
        let library = LibraryModule::new("profile-1", "library-1", &kernel);
        for (operation_id, page_id, document_id, title) in [
            (
                "create-promote-source",
                PROMOTE_PAGE,
                PROMOTE_DOCUMENT,
                "Promote",
            ),
            ("create-wrap-source", WRAP_PAGE, WRAP_DOCUMENT, "Wrap"),
            (
                "create-transform-anchor",
                ANCHOR_PAGE,
                ANCHOR_DOCUMENT,
                "Anchor",
            ),
            (
                "create-move-wrapper-source",
                MOVE_WRAP_PAGE,
                MOVE_WRAP_DOCUMENT,
                "Move wrapper",
            ),
            (
                "create-sole-block-source",
                SOLE_PAGE,
                SOLE_DOCUMENT,
                "Sole block",
            ),
        ] {
            library
                .apply(
                    &context,
                    ModuleApplyRequest {
                        contract_version: LIBRARY_CONTRACT_VERSION,
                        operation_id: operation_id.to_owned(),
                        store_epoch: StoreEpoch("epoch-1".to_owned()),
                        intent: LibraryIntent::CreatePage {
                            page_id: page_id.to_owned(),
                            document_id: document_id.to_owned(),
                            title: title.to_owned(),
                            parent: LibraryWriteParent::Library { before: None },
                        },
                    },
                )
                .expect("create Page");
        }
        library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "create-transform-database".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::CreateDatabase {
                        include_status: None,
                        database_id: DATABASE.to_owned(),
                        data_source_id: DATA_SOURCE.to_owned(),
                        view_id: VIEW.to_owned(),
                        name: "Transform target".to_owned(),
                        parent: LibraryWriteParent::Library { before: None },
                    },
                },
            )
            .expect("create Data Source target");
        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE projects SET database_block_id = ?1 WHERE id = 'project-1'",
                    [DATABASE],
                )?;
                connection.execute(
                    "INSERT INTO projects(id, library_id, name, created, updated)
                     VALUES ('project-shared', 'library-1', 'Shared reader', ?1, ?1)",
                    [NOW],
                )?;

                Ok(())
            })
            .expect("bind primary Database and shared audience");
        let database = DatabaseModule::new("profile-1", "library-1", &kernel);
        database
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: DATABASE_CONTRACT_VERSION,
                    operation_id: "duplicate-list-transfer-view".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: vec![DatabaseIntent::DuplicateView {
                        database_id: DATABASE.to_owned(),
                        source_view_id: VIEW.to_owned(),
                        expected_revision: 1,
                        new_view_id: LIST_VIEW.to_owned(),
                    }],
                },
            )
            .expect("duplicate a distinct List transfer View");
        let roots = kernel
            .readers()
            .read_default(|connection| {
                let root = |document_id: &str| {
                    connection.query_row(
                        "SELECT block_id FROM document_block_index \
                         WHERE document_id = ?1 ORDER BY ordinal LIMIT 1",
                        [document_id],
                        |row| row.get::<_, String>(0),
                    )
                };
                Ok((
                    root(PROMOTE_DOCUMENT)?,
                    root(WRAP_DOCUMENT)?,
                    root(MOVE_WRAP_DOCUMENT)?,
                    root(SOLE_DOCUMENT)?,
                ))
            })
            .expect("source roots");
        let documents = OwnedDocumentModule::new("profile-1", "library-1", &kernel);
        let paragraph = |id: &str| {
            serde_json::json!({
                "id": id,
                "type": "paragraph",
                "props": {
                    "backgroundColor": "default",
                    "textColor": "default",
                    "textAlignment": "left"
                },
                "content": [],
                "children": []
            })
        };
        documents
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: OWNED_DOCUMENT_CONTRACT_VERSION,
                    operation_id: "shape-promote-source".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: OwnedDocumentIntent::ApplyOperationBatch {
                        document_id: PROMOTE_DOCUMENT.to_owned(),
                        generation: 1,
                        expected_head_seq: 1,
                        operations: vec![
                            ContractDocumentBlockOperation::UpdateBlock {
                                block_id: roots.0.clone(),
                                patch: DocumentBlockUpdatePatch {
                                    block_type: None,
                                    props: None,
                                    content: DocumentOptionalValue::Value {
                                        value: serde_json::json!([{
                                            "type": "text",
                                            "text": "Promoted title",
                                            "styles": { "bold": true }
                                        }]),
                                    },
                                    unset_content: false,
                                },
                            },
                            ContractDocumentBlockOperation::InsertBlock {
                                block: paragraph(PROMOTE_SIBLING),
                                parent_block_id: None,
                                before_block_id: None,
                            },
                            ContractDocumentBlockOperation::InsertBlock {
                                block: paragraph(PROMOTE_CHILD),
                                parent_block_id: Some(roots.0.clone()),
                                before_block_id: None,
                            },
                            ContractDocumentBlockOperation::InsertBlock {
                                block: paragraph(SHORTHAND_ROOT),
                                parent_block_id: None,
                                before_block_id: None,
                            },
                            ContractDocumentBlockOperation::UpdateBlock {
                                block_id: SHORTHAND_ROOT.to_owned(),
                                patch: DocumentBlockUpdatePatch {
                                    block_type: None,
                                    props: None,
                                    content: DocumentOptionalValue::Value {
                                        value: serde_json::json!([{
                                            "type": "text",
                                            "text": "1XL(ui, unclear) Fix import",
                                            "styles": { "italic": true }
                                        }]),
                                    },
                                    unset_content: false,
                                },
                            },
                        ],
                        actor: serde_json::json!({ "kind": "test" }),
                    },
                },
            )
            .expect("shape promotion source");
        documents
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: OWNED_DOCUMENT_CONTRACT_VERSION,
                    operation_id: "shape-wrapper-source".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: OwnedDocumentIntent::ApplyOperationBatch {
                        document_id: WRAP_DOCUMENT.to_owned(),
                        generation: 1,
                        expected_head_seq: 1,
                        operations: vec![
                            ContractDocumentBlockOperation::UpdateBlock {
                                block_id: roots.1.clone(),
                                patch: DocumentBlockUpdatePatch {
                                    block_type: Some("checkListItem".to_owned()),
                                    props: Some(BTreeMap::from([(
                                        "checked".to_owned(),
                                        serde_json::json!(true),
                                    )])),
                                    content: DocumentOptionalValue::Value {
                                        value: serde_json::json!([{
                                            "type": "text",
                                            "text": "Wrapped task",
                                            "styles": {}
                                        }]),
                                    },
                                    unset_content: false,
                                },
                            },
                            ContractDocumentBlockOperation::InsertBlock {
                                block: paragraph(WRAP_SIBLING),
                                parent_block_id: None,
                                before_block_id: None,
                            },
                            ContractDocumentBlockOperation::InsertBlock {
                                block: paragraph(WRAP_NESTED_ANCHOR),
                                parent_block_id: Some(roots.1.clone()),
                                before_block_id: None,
                            },
                        ],
                        actor: serde_json::json!({ "kind": "test" }),
                    },
                },
            )
            .expect("shape wrapper source");
        documents
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: OWNED_DOCUMENT_CONTRACT_VERSION,
                    operation_id: "shape-move-wrapper-source".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: OwnedDocumentIntent::ApplyOperationBatch {
                        document_id: MOVE_WRAP_DOCUMENT.to_owned(),
                        generation: 1,
                        expected_head_seq: 1,
                        operations: vec![
                            ContractDocumentBlockOperation::UpdateBlock {
                                block_id: roots.2.clone(),
                                patch: DocumentBlockUpdatePatch {
                                    block_type: Some("checkListItem".to_owned()),
                                    props: Some(BTreeMap::from([(
                                        "checked".to_owned(),
                                        serde_json::json!(false),
                                    )])),
                                    content: DocumentOptionalValue::Value {
                                        value: serde_json::json!([{
                                            "type": "text",
                                            "text": "Moved wrapped task",
                                            "styles": {}
                                        }]),
                                    },
                                    unset_content: false,
                                },
                            },
                            ContractDocumentBlockOperation::InsertBlock {
                                block: paragraph(MOVE_WRAP_CHILD),
                                parent_block_id: Some(roots.2.clone()),
                                before_block_id: None,
                            },
                            ContractDocumentBlockOperation::InsertBlock {
                                block: paragraph(MOVE_WRAP_SIBLING),
                                parent_block_id: None,
                                before_block_id: None,
                            },
                        ],
                        actor: serde_json::json!({ "kind": "test" }),
                    },
                },
            )
            .expect("shape move-wrapper source");

        let idle_library = LibraryModule::tracer(
            "other-profile".to_owned(),
            "other-library".to_owned(),
            StoreEpoch("other-epoch".to_owned()),
        );
        let promote_intent = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Move,
            root_block_ids: vec![roots.0.clone()],
            causal_dependencies: document_heads(&kernel, &[PROMOTE_DOCUMENT]),
            source: LibraryBlockTransferSource::Document {
                document_id: PROMOTE_DOCUMENT.to_owned(),
            },
            target: LibraryBlockTransferTarget::Library {
                library_id: "library-1".to_owned(),
                before_block_id: Some(ANCHOR_PAGE.to_owned()),
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let promoted = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "promote-root-to-library".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: promote_intent.clone(),
                    },
                },
            )
            .expect("promote root");
        let prepare_count = library.block_transfer_metrics().page_parent_prepare.count;
        assert_eq!(prepare_count, 1, "this Library prepared one promotion");
        assert_eq!(
            idle_library
                .block_transfer_metrics()
                .page_parent_prepare
                .count,
            0,
            "another Library must not observe this Library's preparation"
        );
        let promoted_result = promoted
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("promotion result");
        assert_eq!(promoted_result.result_root_block_ids, vec![roots.0.clone()]);
        assert_eq!(promoted_result.document_commits.len(), 2);
        let promotion_commit = kernel
            .readers()
            .read_default(|connection| {
                local_commit::read_manifest(connection, promoted.committed.commit_seq)
            })
            .expect("promotion CommitManifest");
        assert_eq!(promotion_commit.physical_evidence.effect_count, 3);
        assert!(
            !promotion_commit.delivery_atoms.is_empty()
                && promotion_commit.delivery_atoms.iter().all(|atom| {
                    matches!(
                        atom.kind,
                        DeliveryAtomKind::LibraryNavigationChanged
                            | DeliveryAtomKind::ProjectWorkspaceChanged
                    )
                })
        );
        assert_eq!(
            promotion_commit.identity.commit_seq,
            promoted.committed.commit_seq,
        );
        assert_eq!(promoted_result.transformation_evidence[0].kind, "promote");
        let replayed = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "promote-root-to-library".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: promote_intent,
                    },
                },
            )
            .expect("replay promotion");
        assert!(replayed.committed.receipt.mutation.duplicate);
        assert_eq!(
            library.block_transfer_metrics().page_parent_prepare.count,
            prepare_count,
            "replaying a promotion must not repeat heavy Yrs preparation"
        );
        assert_eq!(replayed.committed.commit_seq, promoted.committed.commit_seq);
        assert_eq!(
            replayed.committed.value.block_transfer.as_ref(),
            Some(promoted_result),
        );
        let ledger_body_bytes: i64 = kernel
            .readers()
            .read_default(|connection| {
                connection
                    .query_row(
                        "SELECT octet_length(request_json) + octet_length(result_json) \
                     FROM block_mutations WHERE mutation_id = 'promote-root-to-library'",
                        [],
                        |row| row.get(0),
                    )
                    .map_err(StoreError::from)
            })
            .expect("operation ledger storage budget");
        assert!(
            ledger_body_bytes <= 128,
            "ledger duplicates {ledger_body_bytes} bytes of request/result"
        );

        let moved_wrapper = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "move-wrapper-to-library".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: LibraryBlockTransferLogicalIntent {
                            actor: serde_json::json!({ "kind": "test" }),
                            mode: LibraryBlockTransferMode::Move,
                            root_block_ids: vec![roots.2.clone()],
                            causal_dependencies: document_heads(&kernel, &[MOVE_WRAP_DOCUMENT]),
                            source: LibraryBlockTransferSource::Document {
                                document_id: MOVE_WRAP_DOCUMENT.to_owned(),
                            },
                            target: LibraryBlockTransferTarget::Library {
                                library_id: "library-1".to_owned(),
                                before_block_id: None,
                            },
                            promotion_policy:
                                nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
                        },
                    },
                },
            )
            .expect("move wrapped subtree");
        let moved_wrapper_result = moved_wrapper
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("moved wrapper result");
        let moved_wrapper_page_id = &moved_wrapper_result.result_root_block_ids[0];
        let moved_wrapper_undo_token = moved_wrapper_result
            .undo_token
            .clone()
            .expect("moved wrapper Undo token");
        assert_eq!(moved_wrapper_result.transformation_evidence[0].kind, "wrap");
        let moved_source_head = document_heads(&kernel, &[MOVE_WRAP_DOCUMENT])
            .into_iter()
            .next()
            .expect("moved source head");
        documents
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: OWNED_DOCUMENT_CONTRACT_VERSION,
                    operation_id: "edit-source-after-wrapper-promotion".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: OwnedDocumentIntent::ApplyOperationBatch {
                        document_id: MOVE_WRAP_DOCUMENT.to_owned(),
                        generation: moved_source_head.generation,
                        expected_head_seq: moved_source_head.expected_head_seq,
                        operations: vec![ContractDocumentBlockOperation::UpdateBlock {
                            block_id: MOVE_WRAP_SIBLING.to_owned(),
                            patch: DocumentBlockUpdatePatch {
                                block_type: None,
                                props: None,
                                content: DocumentOptionalValue::Value {
                                    value: serde_json::json!([{
                                        "type": "text",
                                        "text": "Edited source after promotion",
                                        "styles": {}
                                    }]),
                                },
                                unset_content: false,
                            },
                        }],
                        actor: serde_json::json!({ "kind": "test" }),
                    },
                },
            )
            .expect("edit source after wrapper promotion");
        let restored_move = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "undo-wrapper-after-source-edit".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::UndoBlockTransfer {
                        token: moved_wrapper_undo_token,
                    },
                },
            )
            .expect("Undo preserves unrelated source edits");
        assert_eq!(
            restored_move
                .committed
                .value
                .block_transfer_undo
                .as_ref()
                .expect("move Undo result")
                .removed_page_ids,
            vec![moved_wrapper_page_id.clone()]
        );

        let wrap_intent = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Copy,
            root_block_ids: vec![roots.1.clone()],
            causal_dependencies: Vec::new(),
            source: LibraryBlockTransferSource::Page {
                page_id: WRAP_PAGE.to_owned(),
            },
            target: LibraryBlockTransferTarget::Library {
                library_id: "library-1".to_owned(),
                before_block_id: Some(ANCHOR_PAGE.to_owned()),
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let wrapped = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "copy-wrapper-to-library".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: wrap_intent,
                    },
                },
            )
            .expect("copy wrapper");
        let wrapped_result = wrapped
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("wrapper result");
        let wrapper_page_id = &wrapped_result.result_root_block_ids[0];
        let copied_task_id = &wrapped_result.copied_block_ids[&roots.1];
        let wrapped_undo_token = wrapped_result
            .undo_token
            .clone()
            .expect("wrapped copy Undo token");
        assert_ne!(wrapper_page_id, copied_task_id);
        assert_eq!(wrapped_result.transformation_evidence[0].kind, "wrap");
        assert_eq!(
            wrapped_result.transformation_evidence[0]
                .wrapper_reason
                .as_deref(),
            Some("type_requires_wrapper")
        );

        let presented_board_transfer = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "copy-wrapper-to-presented-board".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: LibraryBlockTransferLogicalIntent {
                            actor: serde_json::json!({ "kind": "test" }),
                            mode: LibraryBlockTransferMode::Copy,
                            root_block_ids: vec![SHORTHAND_ROOT.to_owned()],
                            causal_dependencies: document_heads(&kernel, &[PROMOTE_DOCUMENT]),
                            source: LibraryBlockTransferSource::Document {
                                document_id: PROMOTE_DOCUMENT.to_owned(),
                            },
                            target: LibraryBlockTransferTarget::DataSource {
                                data_source_id: DATA_SOURCE.to_owned(),
                                placement: Box::new(
                                    LibraryBlockTransferDataSourcePlacement::Direct {
                                        view_id: VIEW.to_owned(),
                                        preferences_override:
                                            DatabaseViewPreferencesOverrideInput {
                                                rules_override: DatabaseViewRulesOverrideInput {
                                                    sorts: Some(vec![DatabaseViewSortInput {
                                                    field: DatabaseViewSortFieldInput::Property {
                                                        property_id: "estimate".to_owned(),
                                                    },
                                                    direction: DatabaseViewSortDirectionInput::Asc,
                                                    nulls: DatabaseViewNullOrderInput::Last,
                                                    }]),
                                                    ..Default::default()
                                                },
                                                presentation_override:
                                                    DatabaseViewPresentationOverrideInput {
                                                        group: Some(
                                                            DatabaseViewGroupOverrideInput::Property {
                                                                property_id: "priority".to_owned(),
                                                            },
                                                        ),
                                                        ..Default::default()
                                                    },
                                            },
                                        group_key: Some(Some("p2-medium".to_owned())),
                                        before_page_id: None,
                                        sorted_property_values: vec![LibraryPageCopyValue {
                                            property_id: "estimate".to_owned(),
                                            value: serde_json::json!("m"),
                                        }],
                                    },
                                ),
                            },
                            promotion_policy:
                                nodex_core_contracts::library::LibraryPagePromotionPolicy::TaskShorthandV1,
                        },
                    },
                },
            )
            .expect("copy wrapper using the presented Board axes");
        let presented_result = presented_board_transfer
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("presented Board transfer result");
        assert!(matches!(
            presented_result.transformation_evidence[0].promotion,
            nodex_core_contracts::library::LibraryBlockTransferPromotionEvidence::Preserved {
                reason: nodex_core_contracts::library::LibraryTaskShorthandPreservedReason::TargetPropertyConflict,
                ..
            }
        ));
        let presented_page_id = &presented_result.result_root_block_ids[0];
        kernel
            .readers()
            .read_default(|connection| {
                let title = connection.query_row(
                    "SELECT materialization.title FROM pages page \
                     JOIN document_materializations materialization \
                       ON materialization.document_id = page.document_id \
                     WHERE page.block_id = ?1",
                    [presented_page_id],
                    |row| row.get::<_, String>(0),
                )?;
                assert_eq!(title, "1XL(ui, unclear) Fix import");
                let values = connection
                    .prepare(
                        "SELECT value.property_id, value.value_json \
                         FROM data_source_property_values value \
                         JOIN data_source_page_memberships membership \
                           ON membership.id = value.membership_id \
                          AND membership.data_source_id = value.data_source_id \
                         WHERE membership.page_block_id = ?1 \
                           AND value.property_id IN ('priority', 'estimate') \
                         ORDER BY value.property_id",
                    )?
                    .query_map([presented_page_id], |row| {
                        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                assert_eq!(
                    values,
                    vec![
                        ("estimate".to_owned(), "\"m\"".to_owned()),
                        ("priority".to_owned(), "\"p2-medium\"".to_owned()),
                    ]
                );
                Ok(())
            })
            .expect("presented Board placement values");

        let data_source_intent = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Copy,
            root_block_ids: vec![roots.1.clone()],
            causal_dependencies: Vec::new(),
            source: LibraryBlockTransferSource::Page {
                page_id: WRAP_PAGE.to_owned(),
            },
            target: LibraryBlockTransferTarget::DataSource {
                data_source_id: DATA_SOURCE.to_owned(),
                placement: Box::new(LibraryBlockTransferDataSourcePlacement::Direct {
                    view_id: VIEW.to_owned(),
                    preferences_override: Default::default(),
                    group_key: Some(Some("done".to_owned())),
                    before_page_id: None,
                    sorted_property_values: Vec::new(),
                }),
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let data_source_transfer = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "copy-wrapper-to-data-source".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: data_source_intent,
                    },
                },
            )
            .expect("copy wrapper to Data Source");
        let data_source_result = data_source_transfer
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("Data Source transfer result");
        let data_source_page_id = data_source_result.result_root_block_ids[0].clone();
        assert_eq!(
            data_source_result.affected_database_ids,
            vec![DATABASE.to_owned()]
        );
        assert_eq!(data_source_result.transformation_evidence[0].kind, "wrap");
        assert_eq!(
            data_source_result.final_locations[&data_source_page_id],
            LibraryBlockLocation::DataSource {
                database_id: DATABASE.to_owned(),
                data_source_id: DATA_SOURCE.to_owned(),
            }
        );
        assert_eq!(
            data_source_result.final_location_revisions[&data_source_page_id],
            2
        );

        let read_list = || {
            let result = database
                .read(
                    &context,
                    ModuleReadRequest {
                        contract_version: DATABASE_CONTRACT_VERSION,
                        read: DatabaseRead::ListWindow {
                            search_query: None,
                            target: DatabaseViewReadTarget::PresentedView {
                                view_id: LIST_VIEW.to_owned(),
                                preferences_override: Box::new(
                                    DatabaseViewPreferencesOverrideInput::default(),
                                ),
                            },
                            window: CollectionWindowRequest {
                                after: None,
                                first: Some(100),
                            },
                        },
                    },
                )
                .expect("read Block transfer List projection");
            let DatabaseReadValue::ListWindow { value } = result.value else {
                panic!("List window result")
            };
            value
        };
        let list_before = read_list();
        let ship_occurrence_key = list_before
            .rows
            .items
            .iter()
            .find_map(|row| match row {
                DatabaseListProjectionRow::Group {
                    occurrence_key,
                    group_key: Some(group_key),
                    ..
                } if group_key == "done" => Some(occurrence_key.clone()),
                _ => None,
            })
            .expect("Done List group");
        let list_expectation = DatabaseListProjectionExpectation {
            scope_key: list_before.projection.scope.canonical_key.clone(),
            schema_version: list_before.projection.scope.schema_version,
            revision: list_before.projection.revision,
            covered_commit_seq: list_before.projection.covered_commit_seq,
            effect_hash: list_before.projection.effect_hash.clone(),
        };
        let list_placement = LibraryBlockTransferDataSourcePlacement::ListOccurrence {
            view_id: LIST_VIEW.to_owned(),
            preferences_override: DatabaseViewPreferencesOverrideInput::default(),
            expected_projection: list_expectation.clone(),
            target: DatabaseListMoveTarget::Group {
                occurrence_key: ship_occurrence_key,
            },
        };
        let list_transfer = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "copy-wrapper-to-list-occurrence".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: LibraryBlockTransferLogicalIntent {
                            actor: serde_json::json!({ "kind": "test" }),
                            mode: LibraryBlockTransferMode::Copy,
                            root_block_ids: vec![roots.1.clone()],
                            causal_dependencies: Vec::new(),
                            source: LibraryBlockTransferSource::Page {
                                page_id: WRAP_PAGE.to_owned(),
                            },
                            target: LibraryBlockTransferTarget::DataSource {
                                data_source_id: DATA_SOURCE.to_owned(),
                                placement: Box::new(list_placement.clone()),
                            },
                            promotion_policy:
                                nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
                        },
                    },
                },
            )
            .expect("copy wrapper into a List occurrence");
        let list_result = list_transfer
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("List Block transfer result");
        let list_page_id = list_result.result_root_block_ids[0].clone();
        let list_undo_token = list_result
            .undo_token
            .clone()
            .expect("List Block transfer Undo token");
        kernel
            .readers()
            .read_default(|connection| {
                let status = connection.query_row(
                    "SELECT value.value_json FROM data_source_property_values value \
                     JOIN data_source_page_memberships membership \
                       ON membership.id = value.membership_id \
                      AND membership.data_source_id = value.data_source_id \
                     WHERE membership.page_block_id = ?1 AND value.property_id = 'status'",
                    [&list_page_id],
                    |row| row.get::<_, String>(0),
                )?;
                assert_eq!(status, "\"done\"");
                Ok(())
            })
            .expect("List group Property adoption");

        let page_count_before_stale = kernel
            .readers()
            .read_default(|connection| {
                connection
                    .query_row("SELECT count(*) FROM pages", [], |row| row.get::<_, i64>(0))
                    .map_err(Into::into)
            })
            .expect("Page count before stale List transfer");
        let stale_error = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "reject-stale-list-occurrence".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: LibraryBlockTransferLogicalIntent {
                            actor: serde_json::json!({ "kind": "test" }),
                            mode: LibraryBlockTransferMode::Copy,
                            root_block_ids: vec![roots.1.clone()],
                            causal_dependencies: Vec::new(),
                            source: LibraryBlockTransferSource::Page {
                                page_id: WRAP_PAGE.to_owned(),
                            },
                            target: LibraryBlockTransferTarget::DataSource {
                                data_source_id: DATA_SOURCE.to_owned(),
                                placement: Box::new(list_placement),
                            },
                            promotion_policy:
                                nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
                        },
                    },
                },
            )
            .expect_err("stale List projection must reject the whole transfer");
        assert_eq!(stale_error.code, CoreErrorCode::RevisionConflict);
        assert_eq!(
            kernel
                .readers()
                .read_default(|connection| {
                    connection
                        .query_row("SELECT count(*) FROM pages", [], |row| row.get::<_, i64>(0))
                        .map_err(Into::into)
                })
                .expect("Page count after stale List transfer"),
            page_count_before_stale
        );

        let list_undo = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "undo-list-occurrence-transfer".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::UndoBlockTransfer {
                        token: list_undo_token,
                    },
                },
            )
            .expect("undo List occurrence transfer");
        assert_eq!(
            list_undo
                .committed
                .value
                .block_transfer_undo
                .as_ref()
                .expect("List transfer Undo result")
                .removed_page_ids,
            [list_page_id]
        );

        let root_list = read_list();
        let root_transfer = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "copy-multiple-blocks-to-list-root".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: LibraryBlockTransferLogicalIntent {
                            actor: serde_json::json!({ "kind": "test" }),
                            mode: LibraryBlockTransferMode::Copy,
                            root_block_ids: vec![roots.1.clone(), WRAP_SIBLING.to_owned()],
                            causal_dependencies: Vec::new(),
                            source: LibraryBlockTransferSource::Page {
                                page_id: WRAP_PAGE.to_owned(),
                            },
                            target: LibraryBlockTransferTarget::DataSource {
                                data_source_id: DATA_SOURCE.to_owned(),
                                placement: Box::new(
                                    LibraryBlockTransferDataSourcePlacement::ListOccurrence {
                                        view_id: LIST_VIEW.to_owned(),
                                        preferences_override:
                                            DatabaseViewPreferencesOverrideInput::default(),
                                        expected_projection: DatabaseListProjectionExpectation {
                                            scope_key: root_list
                                                .projection
                                                .scope
                                                .canonical_key
                                                .clone(),
                                            schema_version: root_list
                                                .projection
                                                .scope
                                                .schema_version,
                                            revision: root_list.projection.revision,
                                            covered_commit_seq: root_list
                                                .projection
                                                .covered_commit_seq,
                                            effect_hash: root_list.projection.effect_hash.clone(),
                                        },
                                        target: DatabaseListMoveTarget::Root,
                                    },
                                ),
                            },
                            promotion_policy:
                                nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
                        },
                    },
                },
            )
            .expect("copy ordered Blocks to the List root");
        let root_result = root_transfer
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("root List transfer result");
        assert_eq!(root_result.result_root_block_ids.len(), 2);
        assert_eq!(
            root_result
                .transformation_evidence
                .iter()
                .map(|evidence| evidence.source_block_id.as_str())
                .collect::<Vec<_>>(),
            [roots.1.as_str(), WRAP_SIBLING]
        );
        let result_root_ids = root_result.result_root_block_ids.clone();
        let visible_root_order = read_list()
            .rows
            .items
            .into_iter()
            .filter_map(|row| match row {
                DatabaseListProjectionRow::Page {
                    summary, depth: 0, ..
                } if result_root_ids.contains(&summary.page_id) => Some(summary.page_id),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(visible_root_order, result_root_ids);
        for page_id in &root_result.result_root_block_ids {
            let status = kernel
                .readers()
                .read_default(|connection| {
                    connection
                        .query_row(
                            "SELECT value.value_json FROM data_source_property_values value \
                             JOIN data_source_page_memberships membership \
                               ON membership.id = value.membership_id \
                              AND membership.data_source_id = value.data_source_id \
                             WHERE membership.page_block_id = ?1 \
                               AND value.property_id = 'status'",
                            [page_id],
                            |row| row.get::<_, String>(0),
                        )
                        .map_err(Into::into)
                })
                .expect("root List status value");
            assert_eq!(status, serde_json::json!("triage").to_string());
        }
        library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "undo-multiple-list-root-transfer".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::UndoBlockTransfer {
                        token: root_result
                            .undo_token
                            .clone()
                            .expect("root List transfer Undo token"),
                    },
                },
            )
            .expect("undo root List transfer");

        let priority_presentation = DatabaseViewPreferencesOverrideInput {
            presentation_override: DatabaseViewPresentationOverrideInput {
                group: Some(DatabaseViewGroupOverrideInput::Property {
                    property_id: "priority".to_owned(),
                }),
                display: Some(DatabaseViewLayoutDisplayOverrideInput {
                    fields: None,
                    property_order: None,
                    show_empty_groups: Some(true),
                    show_description: None,
                }),
                ..Default::default()
            },
            ..Default::default()
        };
        let priority_window = database
            .read(
                &context,
                ModuleReadRequest {
                    contract_version: DATABASE_CONTRACT_VERSION,
                    read: DatabaseRead::ListWindow {
                        search_query: None,
                        target: DatabaseViewReadTarget::PresentedView {
                            view_id: LIST_VIEW.to_owned(),
                            preferences_override: Box::new(priority_presentation.clone()),
                        },
                        window: CollectionWindowRequest {
                            after: None,
                            first: Some(100),
                        },
                    },
                },
            )
            .expect("read Priority-grouped List");
        let DatabaseReadValue::ListWindow {
            value: priority_window,
        } = priority_window.value
        else {
            panic!("Priority List window result")
        };
        let medium_priority_group = priority_window
            .rows
            .items
            .iter()
            .find_map(|row| match row {
                DatabaseListProjectionRow::Group {
                    occurrence_key,
                    group_key: Some(group_key),
                    ..
                } if group_key == "p2-medium" => Some(occurrence_key.clone()),
                _ => None,
            })
            .expect("empty P2 Priority group");
        let priority_conflict = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "preserve-shorthand-on-list-group-conflict".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: LibraryBlockTransferLogicalIntent {
                            actor: serde_json::json!({ "kind": "test" }),
                            mode: LibraryBlockTransferMode::Move,
                            root_block_ids: vec![SHORTHAND_ROOT.to_owned()],
                            causal_dependencies: document_heads(&kernel, &[PROMOTE_DOCUMENT]),
                            source: LibraryBlockTransferSource::Document {
                                document_id: PROMOTE_DOCUMENT.to_owned(),
                            },
                            target: LibraryBlockTransferTarget::DataSource {
                                data_source_id: DATA_SOURCE.to_owned(),
                                placement: Box::new(
                                    LibraryBlockTransferDataSourcePlacement::ListOccurrence {
                                        view_id: LIST_VIEW.to_owned(),
                                        preferences_override: priority_presentation,
                                        expected_projection:
                                            DatabaseListProjectionExpectation {
                                                scope_key: priority_window
                                                    .projection
                                                    .scope
                                                    .canonical_key
                                                    .clone(),
                                                schema_version: priority_window
                                                    .projection
                                                    .scope
                                                    .schema_version,
                                                revision: priority_window.projection.revision,
                                                covered_commit_seq: priority_window
                                                    .projection
                                                    .covered_commit_seq,
                                                effect_hash: priority_window
                                                    .projection
                                                    .effect_hash
                                                    .clone(),
                                            },
                                        target: DatabaseListMoveTarget::Group {
                                            occurrence_key: medium_priority_group,
                                        },
                                    },
                                ),
                            },
                            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::TaskShorthandV1,
                        },
                    },
                },
            )
            .expect("preserve conflicting shorthand in a Priority group");
        let priority_conflict_result = priority_conflict
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("Priority conflict transfer result");
        let priority_conflict_page_id = &priority_conflict_result.result_root_block_ids[0];
        assert!(matches!(
            priority_conflict_result.transformation_evidence[0].promotion,
            nodex_core_contracts::library::LibraryBlockTransferPromotionEvidence::Preserved {
                reason: nodex_core_contracts::library::LibraryTaskShorthandPreservedReason::TargetPropertyConflict,
                ..
            }
        ));
        kernel
            .readers()
            .read_default(|connection| {
                let (title, priority) = connection.query_row(
                    "SELECT materialization.title, value.value_json FROM pages page \
                     JOIN document_materializations materialization \
                       ON materialization.document_id = page.document_id \
                     JOIN data_source_page_memberships membership \
                       ON membership.page_block_id = page.block_id \
                     JOIN data_source_property_values value \
                       ON value.membership_id = membership.id \
                      AND value.data_source_id = membership.data_source_id \
                      AND value.property_id = 'priority' \
                     WHERE page.block_id = ?1",
                    [priority_conflict_page_id],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )?;
                assert_eq!(title, "1XL(ui, unclear) Fix import");
                assert_eq!(priority, "\"p2-medium\"");
                Ok(())
            })
            .expect("literal conflict title and List group Priority");
        library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "undo-list-priority-conflict".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::UndoBlockTransfer {
                        token: priority_conflict_result
                            .undo_token
                            .clone()
                            .expect("Priority conflict Undo token"),
                    },
                },
            )
            .expect("undo Priority conflict transfer");

        let shorthand_transfer = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "promote-task-shorthand".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: LibraryBlockTransferLogicalIntent {
                            actor: serde_json::json!({ "kind": "test" }),
                            mode: LibraryBlockTransferMode::Move,
                            root_block_ids: vec![SHORTHAND_ROOT.to_owned()],
                            causal_dependencies: document_heads(&kernel, &[PROMOTE_DOCUMENT]),
                            source: LibraryBlockTransferSource::Document {
                                document_id: PROMOTE_DOCUMENT.to_owned(),
                            },
                            target: LibraryBlockTransferTarget::DataSource {
                                data_source_id: DATA_SOURCE.to_owned(),
                                placement: Box::new(LibraryBlockTransferDataSourcePlacement::Direct {
                                    view_id: VIEW.to_owned(),
                                    preferences_override: Default::default(),
                                    group_key: Some(Some("done".to_owned())),
                                    before_page_id: None,
                                    sorted_property_values: Vec::new(),
                                }),
                            },
                            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::TaskShorthandV1,
                        },
                    },
                },
            )
            .expect("promote task shorthand");
        let shorthand_result = shorthand_transfer
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("task shorthand result");
        assert!(
            shorthand_result.history.is_none(),
            "Schema-changing Promotion must not advertise symmetric history"
        );
        let shorthand_page_id = &shorthand_result.result_root_block_ids[0];
        let nodex_core_contracts::library::LibraryBlockTransferPromotionEvidence::Applied {
            priority_option_id,
            estimate_option_id,
            tag_names,
            tag_option_ids,
            created_tag_option_ids,
            ..
        } = &shorthand_result.transformation_evidence[0].promotion
        else {
            panic!("expected applied shorthand evidence")
        };
        assert_eq!(priority_option_id, "p1-high");
        assert_eq!(estimate_option_id.as_deref(), Some("xl"));
        assert_eq!(tag_names, &["ui", "unclear"]);
        assert_eq!(tag_option_ids.len(), 2);
        assert_eq!(created_tag_option_ids.len(), 2);
        kernel
            .readers()
            .read_default(|connection| {
                let title = connection.query_row(
                    "SELECT materialization.title FROM pages page JOIN document_materializations materialization ON materialization.document_id = page.document_id WHERE page.block_id = ?1",
                    [shorthand_page_id],
                    |row| row.get::<_, String>(0),
                )?;
                assert_eq!(title, "Fix import");
                let values = connection
                    .prepare(
                        "SELECT value.property_id, value.value_json FROM data_source_property_values value JOIN data_source_page_memberships membership ON membership.id = value.membership_id AND membership.data_source_id = value.data_source_id WHERE membership.page_block_id = ?1 ORDER BY value.property_id",
                    )?
                    .query_map([shorthand_page_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
                    .collect::<rusqlite::Result<BTreeMap<_, _>>>()?;
                assert_eq!(values.get("priority").map(String::as_str), Some("\"p1-high\""));
                assert_eq!(values.get("estimate").map(String::as_str), Some("\"xl\""));
                assert_eq!(values.get("status").map(String::as_str), Some("\"done\""));
                let stored_tags = serde_json::from_str::<Vec<String>>(&values["tags"]).expect("stored tags");
                assert_eq!(
                    stored_tags
                        .into_iter()
                        .collect::<std::collections::BTreeSet<_>>(),
                    tag_option_ids
                        .iter()
                        .cloned()
                        .collect::<std::collections::BTreeSet<_>>()
                );
                Ok(())
            })
            .expect("task shorthand Page values");
        let shorthand_undo_token = shorthand_result
            .undo_token
            .clone()
            .expect("task shorthand transfer Undo token");
        let shorthand_undo_request = ModuleApplyRequest {
            contract_version: LIBRARY_CONTRACT_VERSION,
            operation_id: "undo-promote-task-shorthand".to_owned(),
            store_epoch: StoreEpoch("epoch-1".to_owned()),
            intent: LibraryIntent::UndoBlockTransfer {
                token: shorthand_undo_token,
            },
        };
        let shorthand_undo = library
            .apply(&context, shorthand_undo_request.clone())
            .expect("undo task shorthand promotion");
        let undo_result = shorthand_undo
            .committed
            .value
            .block_transfer_undo
            .as_ref()
            .expect("Block transfer Undo result");
        assert_eq!(
            undo_result.restored_source_root_ids,
            vec![SHORTHAND_ROOT.to_owned()]
        );
        assert_eq!(
            undo_result.removed_page_ids,
            vec![shorthand_page_id.clone()]
        );
        let replayed_undo = library
            .apply(&context, shorthand_undo_request)
            .expect("replay task shorthand Undo");
        assert!(replayed_undo.committed.receipt.mutation.duplicate);
        kernel
            .readers()
            .read_default(|connection| {
                let source_tree = connection.query_row(
                    "SELECT block_tree_json FROM document_materializations WHERE document_id = ?1",
                    [PROMOTE_DOCUMENT],
                    |row| row.get::<_, String>(0),
                )?;
                assert!(source_tree.contains("1XL(ui, unclear) Fix import"));
                let promoted_page_count = connection.query_row(
                    "SELECT count(*) FROM pages WHERE block_id = ?1",
                    [shorthand_page_id],
                    |row| row.get::<_, i64>(0),
                )?;
                assert_eq!(promoted_page_count, 0);
                let tags_config = connection.query_row(
                    "SELECT config_json FROM data_source_properties \
                     WHERE data_source_id = ?1 AND id = 'tags'",
                    [DATA_SOURCE],
                    |row| row.get::<_, String>(0),
                )?;
                assert!(
                    created_tag_option_ids
                        .iter()
                        .all(|option_id| !tags_config.contains(option_id))
                );
                Ok(())
            })
            .expect("task shorthand Undo restored source and schema");

        let conflict_promotion = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "promote-task-shorthand-for-conflict".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: LibraryBlockTransferLogicalIntent {
                            actor: serde_json::json!({ "kind": "test" }),
                            mode: LibraryBlockTransferMode::Move,
                            root_block_ids: vec![SHORTHAND_ROOT.to_owned()],
                            causal_dependencies: document_heads(&kernel, &[PROMOTE_DOCUMENT]),
                            source: LibraryBlockTransferSource::Document {
                                document_id: PROMOTE_DOCUMENT.to_owned(),
                            },
                            target: LibraryBlockTransferTarget::DataSource {
                                data_source_id: DATA_SOURCE.to_owned(),
                                placement: Box::new(LibraryBlockTransferDataSourcePlacement::Direct {
                                    view_id: VIEW.to_owned(),
                                    preferences_override: Default::default(),
                                    group_key: Some(Some("done".to_owned())),
                                    before_page_id: None,
                                    sorted_property_values: Vec::new(),
                                }),
                            },
                            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::TaskShorthandV1,
                        },
                    },
                },
            )
            .expect("promote shorthand for conflict");
        let conflict_result = conflict_promotion
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("conflict promotion result");
        let conflict_document = conflict_result
            .document_commits
            .iter()
            .find(|commit| commit.document_id != PROMOTE_DOCUMENT)
            .expect("promoted Document receipt");
        let conflict_token = conflict_result
            .undo_token
            .clone()
            .expect("conflict promotion Undo token");
        documents
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: OWNED_DOCUMENT_CONTRACT_VERSION,
                    operation_id: "edit-promoted-task-title".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: OwnedDocumentIntent::ApplyOperationBatch {
                        document_id: conflict_document.document_id.clone(),
                        generation: conflict_document.generation,
                        expected_head_seq: conflict_document.head_seq,
                        operations: vec![ContractDocumentBlockOperation::SetTitle {
                            title: "Edited after promotion".to_owned(),
                        }],
                        actor: serde_json::json!({ "kind": "test" }),
                    },
                },
            )
            .expect("edit promoted Page title");
        let conflict = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "undo-edited-task-promotion".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::UndoBlockTransfer {
                        token: conflict_token,
                    },
                },
            )
            .expect_err("edited Page must fence Block transfer Undo");
        assert_eq!(conflict.code, CoreErrorCode::RevisionConflict);
        kernel
            .readers()
            .read_default(|connection| {
                let title = connection.query_row(
                    "SELECT title FROM document_materializations WHERE document_id = ?1",
                    [&conflict_document.document_id],
                    |row| row.get::<_, String>(0),
                )?;
                assert_eq!(title, "Edited after promotion");
                assert_eq!(
                    connection.query_row(
                        "SELECT count(*) FROM document_block_index \
                         WHERE document_id = ?1 AND block_id = ?2",
                        params![PROMOTE_DOCUMENT, SHORTHAND_ROOT],
                        |row| row.get::<_, i64>(0),
                    )?,
                    0
                );
                Ok(())
            })
            .expect("failed Undo leaves edited Page and source untouched");

        kernel
            .readers()
            .read_default(|connection| {
                let promoted_row = connection.query_row(
                    "SELECT block.type, block.library_id, block.placement_revision, \
                            block.metadata_revision, page.parent_kind, page.parent_id, \
                            materialization.title \
                     FROM blocks block JOIN pages page ON page.block_id = block.id \
                     JOIN document_materializations materialization ON materialization.document_id = page.document_id \
                     WHERE block.id = ?1",
                    [&roots.0],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, i64>(2)?,
                            row.get::<_, i64>(3)?,
                            row.get::<_, String>(4)?,
                            row.get::<_, String>(5)?,
                            row.get::<_, String>(6)?,
                        ))
                    },
                )?;
                assert_eq!(
                    promoted_row,
                    (
                        "page".to_owned(),
                        "library-1".to_owned(),
                        2,
                        2,
                        "library".to_owned(),
                        "library-1".to_owned(),
                        "Promoted title".to_owned(),
                    )
                );
                let ordered = connection
                    .prepare(
                        "SELECT block_id FROM library_block_placements \
                         WHERE library_id = 'library-1' ORDER BY rank_key, block_id",
                    )?
                    .query_map([], |row| row.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                let anchor_index = ordered.iter().position(|id| id == ANCHOR_PAGE).unwrap();
                assert_eq!(ordered[anchor_index - 1], *wrapper_page_id);
                assert_eq!(ordered[anchor_index - 2], roots.0);
                let copied_body = connection.query_row(
                    "SELECT materialization.block_tree_json FROM pages page \
                     JOIN document_materializations materialization ON materialization.document_id = page.document_id \
                     WHERE page.block_id = ?1",
                    [wrapper_page_id],
                    |row| row.get::<_, String>(0),
                )?;
                let copied_body: serde_json::Value =
                    serde_json::from_str(&copied_body).expect("body JSON");
                assert_eq!(copied_body[0]["id"], copied_task_id.as_str());
                assert_eq!(copied_body[0]["type"], "checkListItem");
                let source_task_present = connection.query_row(
                    "SELECT count(*) FROM document_block_index \
                     WHERE document_id = ?1 AND block_id = ?2",
                    params![WRAP_DOCUMENT, roots.1],
                    |row| row.get::<_, i64>(0),
                )?;
                assert_eq!(source_task_present, 1);
                let promoted_child = connection.query_row(
                    "SELECT entry.document_id, block.placement_revision \
                     FROM document_block_index entry \
                     JOIN blocks block ON block.id = entry.block_id \
                     WHERE entry.block_id = ?1",
                    [PROMOTE_CHILD],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
                )?;
                let promoted_document: String = connection.query_row(
                    "SELECT document_id FROM pages WHERE block_id = ?1", [&roots.0], |row| row.get(0),
                )?;
                assert_eq!(promoted_child, (promoted_document, 2));
                assert_eq!(
                    connection.query_row(
                        "SELECT lifecycle FROM blocks WHERE id = ?1",
                        [moved_wrapper_page_id],
                        |row| row.get::<_, String>(0),
                    )?,
                    "deleted"
                );
                let move_wrapper_source_blocks = connection
                    .prepare(
                        "SELECT block_id FROM document_block_index \
                         WHERE document_id = ?1 ORDER BY ordinal",
                    )?
                    .query_map([MOVE_WRAP_DOCUMENT], |row| row.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                assert_eq!(
                    move_wrapper_source_blocks,
                    vec![roots.2.clone(), MOVE_WRAP_CHILD.to_owned(), MOVE_WRAP_SIBLING.to_owned()],
                );
                let move_wrapper_source_tree = connection.query_row(
                    "SELECT block_tree_json FROM document_materializations WHERE document_id = ?1",
                    [MOVE_WRAP_DOCUMENT],
                    |row| row.get::<_, String>(0),
                )?;
                assert!(move_wrapper_source_tree.contains("Edited source after promotion"));
                let data_source_evidence = connection.query_row(
                    "SELECT block.library_id, block.placement_revision, \
                            page.parent_kind, page.parent_id, membership.revision, \
                            status.value_json, status.revision, json_extract(status.value_json, '$'), \
                            position.revision, projection.database_block_id, \
                            projection.view_id, \
                            (SELECT count(*) FROM library_block_placements WHERE block_id = block.id) \
                     FROM blocks block JOIN pages page ON page.block_id = block.id \
                     JOIN data_source_page_memberships membership \
                       ON membership.page_block_id = block.id AND membership.removed_at IS NULL \
                     JOIN data_source_property_values status \
                       ON status.membership_id = membership.id AND status.property_id = 'status' \
                     JOIN database_view_page_positions position \
                       ON position.page_block_id = block.id AND position.view_id = ?2 \
                     JOIN page_read_model projection ON projection.page_block_id = block.id \
                     WHERE block.id = ?1",
                    params![data_source_page_id, VIEW],
                    |row| {
                        Ok((
                            (
                                row.get::<_, String>(0)?,
                                row.get::<_, i64>(1)?,
                                row.get::<_, String>(2)?,
                                row.get::<_, String>(3)?,
                                row.get::<_, i64>(4)?,
                                row.get::<_, String>(5)?,
                            ),
                            (
                                row.get::<_, i64>(6)?,
                                row.get::<_, String>(7)?,
                                row.get::<_, i64>(8)?,
                                row.get::<_, String>(9)?,
                                row.get::<_, String>(10)?,
                                row.get::<_, i64>(11)?,
                            ),
                        ))
                    },
                )?;
                assert_eq!(
                    data_source_evidence,
                    (
                        (
                            "library-1".to_owned(),
                            2,
                            "data_source".to_owned(),
                            DATA_SOURCE.to_owned(),
                            1,
                            "\"done\"".to_owned(),
                        ),
                        (
                            2,
                            "done".to_owned(),
                            1,
                            DATABASE.to_owned(),
                            VIEW.to_owned(),
                            0,
                        ),
                    )
                );

                Ok(())
            })
            .expect("transformation evidence");

        let undone_copy = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "undo-copy-wrapper-to-library".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::UndoBlockTransfer {
                        token: wrapped_undo_token,
                    },
                },
            )
            .expect("undo copied wrapper");
        assert_eq!(
            undone_copy
                .committed
                .value
                .block_transfer_undo
                .as_ref()
                .expect("copy Undo result")
                .removed_page_ids,
            vec![wrapper_page_id.clone()]
        );
        kernel
            .readers()
            .read_default(|connection| {
                assert_eq!(
                    connection.query_row(
                        "SELECT block.lifecycle FROM pages page JOIN blocks block ON block.id = page.block_id WHERE page.block_id = ?1",
                        [wrapper_page_id],
                        |row| row.get::<_, String>(0),
                    )?,
                    "deleted"
                );
                assert_eq!(
                    connection.query_row(
                        "SELECT count(*) FROM document_block_index \
                         WHERE document_id = ?1 AND block_id = ?2",
                        params![WRAP_DOCUMENT, roots.1],
                        |row| row.get::<_, i64>(0),
                    )?,
                    1
                );
                Ok(())
            })
            .expect("copy Undo leaves source untouched");

        let return_to_library = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Move,
            root_block_ids: vec![data_source_page_id.clone()],
            causal_dependencies: Vec::new(),
            source: LibraryBlockTransferSource::DataSource {
                data_source_id: DATA_SOURCE.to_owned(),
            },
            target: LibraryBlockTransferTarget::Library {
                library_id: "library-1".to_owned(),
                before_block_id: Some(ANCHOR_PAGE.to_owned()),
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let returned = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "return-page-to-library".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: return_to_library,
                    },
                },
            )
            .expect("return Data Source Page to Library");
        let returned_result = returned
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("return result");
        assert_eq!(returned_result.document_commits, vec![]);
        assert!(matches!(
            &returned_result.final_locations[&data_source_page_id],
            LibraryBlockLocation::Library {
                library_id,
                rank_key,
            } if library_id == "library-1" && !rank_key.is_empty()
        ));
        assert_eq!(
            returned_result.final_location_revisions[&data_source_page_id],
            3
        );

        let return_to_data_source = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Move,
            root_block_ids: vec![data_source_page_id.clone()],
            causal_dependencies: Vec::new(),
            source: LibraryBlockTransferSource::Library {
                library_id: "library-1".to_owned(),
            },
            target: LibraryBlockTransferTarget::DataSource {
                data_source_id: DATA_SOURCE.to_owned(),
                placement: Box::new(LibraryBlockTransferDataSourcePlacement::Direct {
                    view_id: VIEW.to_owned(),
                    preferences_override: Default::default(),
                    group_key: Some(Some("done".to_owned())),
                    before_page_id: None,
                    sorted_property_values: Vec::new(),
                }),
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let returned = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "return-page-to-data-source".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: return_to_data_source,
                    },
                },
            )
            .expect("return Library Page to Data Source");
        let returned_result = returned
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("Data Source return result");
        assert_eq!(
            returned_result.final_locations[&data_source_page_id],
            LibraryBlockLocation::DataSource {
                database_id: DATABASE.to_owned(),
                data_source_id: DATA_SOURCE.to_owned(),
            }
        );
        assert_eq!(
            returned_result.final_location_revisions[&data_source_page_id],
            4
        );
        kernel
            .readers()
            .read_default(|connection| {
                let membership = connection.query_row(
                    "SELECT revision, removed_at FROM data_source_page_memberships \
                     WHERE page_block_id = ?1 AND data_source_id = ?2",
                    params![data_source_page_id, DATA_SOURCE],
                    |row| Ok((row.get::<_, i64>(0)?, row.get::<_, Option<String>>(1)?)),
                )?;
                assert_eq!(membership, (3, None));
                Ok(())
            })
            .expect("reactivated membership evidence");

        let move_into_page = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Move,
            root_block_ids: vec![data_source_page_id.clone()],
            causal_dependencies: Vec::new(),
            source: LibraryBlockTransferSource::DataSource {
                data_source_id: DATA_SOURCE.to_owned(),
            },
            target: LibraryBlockTransferTarget::Page {
                page_id: ANCHOR_PAGE.to_owned(),
                parent_block_id: None,
                before_block_id: None,
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let nested = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "move-data-source-page-into-page".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: move_into_page,
                    },
                },
            )
            .expect("move Data Source Page into Page");
        let nested_result = nested
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("nested Page result");
        assert_eq!(nested_result.document_commits.len(), 1);
        assert_eq!(
            nested_result.final_locations[&data_source_page_id],
            LibraryBlockLocation::Document {
                document_id: ANCHOR_DOCUMENT.to_owned(),
            }
        );
        assert_eq!(
            nested_result.final_location_revisions[&data_source_page_id],
            5
        );

        let LibraryReadValue::PageLifecyclePreflight { value: nested_page } = library
            .read(
                &context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageLifecyclePreflight {
                        page_id: data_source_page_id.clone(),
                    },
                },
            )
            .expect("read nested Page lifecycle authority")
            .value
        else {
            panic!("nested Page lifecycle preflight");
        };
        let nested_page = nested_page.page.expect("nested Page authority");
        let LibraryReadValue::PageLifecyclePreflight { value: host_page } = library
            .read(
                &context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageLifecyclePreflight {
                        page_id: ANCHOR_PAGE.to_owned(),
                    },
                },
            )
            .expect("read host Page lifecycle authority")
            .value
        else {
            panic!("host Page lifecycle preflight");
        };
        let host_page = host_page.page.expect("host Page authority");
        let nested_delete = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "delete-nested-page-lifecycle".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::ApplyPageLifecycle {
                        mutation: Box::new(LibraryPageLifecycleMutation::DeletePage {
                            page_id: data_source_page_id.clone(),
                            expected_metadata_revision: nested_page.metadata_revision,
                            expected_parent_revision: nested_page.parent_revision,
                            parent_document_head: Some(LibraryDocumentHead {
                                document_id: ANCHOR_DOCUMENT.to_owned(),
                                generation: host_page.document.generation,
                                head_seq: host_page.document.head_seq,
                            }),
                        }),
                    },
                },
            )
            .expect("delete nested Page through typed lifecycle");
        assert_eq!(
            nested_delete
                .committed
                .value
                .page_lifecycle
                .as_ref()
                .expect("nested Page delete receipt")
                .lifecycle,
            LibraryPageLifecycleState::Deleted
        );
        let nested_delete_manifest = kernel
            .readers()
            .read_default(|connection| {
                local_commit::read_manifest(connection, nested_delete.committed.commit_seq)
            })
            .expect("nested Page delete CommitManifest");
        assert!(
            nested_delete_manifest
                .projection_effects
                .iter()
                .any(|effect| {
                    matches!(
                        &effect.scope.scope,
                        LocalProjectionScope::Page { page_id, .. } if page_id == ANCHOR_PAGE
                    )
                })
        );
        assert!(
            !nested_delete_manifest
                .projection_effects
                .iter()
                .any(|effect| {
                    matches!(&effect.scope.scope, LocalProjectionScope::Project { .. })
                })
        );
        let host_head_after_delete = *nested_delete
            .committed
            .receipt
            .committed_revisions
            .get(&format!("documentHead:{ANCHOR_DOCUMENT}"))
            .expect("nested Page delete host head revision");
        kernel
            .readers()
            .read_default(|connection| {
                let shell_count = connection.query_row(
                    "SELECT count(*) FROM document_block_index \
                     WHERE document_id = ?1 AND block_id = ?2",
                    params![ANCHOR_DOCUMENT, data_source_page_id],
                    |row| row.get::<_, i64>(0),
                )?;
                assert_eq!(shell_count, 0);
                let lifecycle = connection.query_row(
                    "SELECT block.lifecycle, projection.lifecycle \
                     FROM blocks block \
                     JOIN page_read_model projection ON projection.page_block_id = block.id \
                     WHERE block.id = ?1",
                    [&data_source_page_id],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )?;
                assert_eq!(lifecycle, ("deleted".to_owned(), "deleted".to_owned()));
                Ok(())
            })
            .expect("nested Page lifecycle projections are deleted together");

        let nested_restore = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "restore-nested-page-lifecycle".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::ApplyPageLifecycle {
                        mutation: Box::new(LibraryPageLifecycleMutation::RestorePage {
                            page_id: data_source_page_id.clone(),
                            delete_operation_id: "delete-nested-page-lifecycle".to_owned(),
                            expected_metadata_revision: nested_delete
                                .committed
                                .value
                                .page_lifecycle
                                .as_ref()
                                .expect("nested Page delete receipt")
                                .metadata_revision,
                            expected_parent_revision: nested_delete
                                .committed
                                .value
                                .page_lifecycle
                                .as_ref()
                                .expect("nested Page delete receipt")
                                .parent_revision,
                            membership: None,
                            before_block_id: None,
                            parent_document_head: Some(LibraryDocumentHead {
                                document_id: ANCHOR_DOCUMENT.to_owned(),
                                generation: host_page.document.generation,
                                head_seq: host_head_after_delete,
                            }),
                        }),
                    },
                },
            )
            .expect("restore nested Page through typed lifecycle");
        assert_eq!(
            nested_restore
                .committed
                .value
                .page_lifecycle
                .as_ref()
                .expect("nested Page restore receipt")
                .lifecycle,
            LibraryPageLifecycleState::Active
        );
        kernel
            .readers()
            .read_default(|connection| {
                let shell_count = connection.query_row(
                    "SELECT count(*) FROM document_block_index \
                     WHERE document_id = ?1 AND block_id = ?2",
                    params![ANCHOR_DOCUMENT, data_source_page_id],
                    |row| row.get::<_, i64>(0),
                )?;
                assert_eq!(shell_count, 1);
                let lifecycle = connection.query_row(
                    "SELECT block.lifecycle, projection.lifecycle \
                     FROM blocks block \
                     JOIN page_read_model projection ON projection.page_block_id = block.id \
                     WHERE block.id = ?1",
                    [&data_source_page_id],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )?;
                assert_eq!(lifecycle, ("active".to_owned(), "active".to_owned()));
                Ok(())
            })
            .expect("nested Page lifecycle projections are restored together");

        let move_nested_to_library = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Move,
            root_block_ids: vec![data_source_page_id.clone()],
            causal_dependencies: document_heads(&kernel, &[ANCHOR_DOCUMENT]),
            source: LibraryBlockTransferSource::Page {
                page_id: ANCHOR_PAGE.to_owned(),
            },
            target: LibraryBlockTransferTarget::Library {
                library_id: "library-1".to_owned(),
                before_block_id: Some(ANCHOR_PAGE.to_owned()),
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let returned = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "move-nested-page-to-library".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: move_nested_to_library,
                    },
                },
            )
            .expect("move nested Page to Library");
        let returned_result = returned
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("nested Page Library result");
        assert_eq!(returned_result.document_commits.len(), 1);
        assert!(matches!(
            &returned_result.final_locations[&data_source_page_id],
            LibraryBlockLocation::Library { .. }
        ));
        assert_eq!(
            returned_result.final_location_revisions[&data_source_page_id],
            8
        );
        kernel
            .readers()
            .read_default(|connection| {
                let nested_shell_count = connection.query_row(
                    "SELECT count(*) FROM document_block_index \
                     WHERE document_id = ?1 AND block_id = ?2",
                    params![ANCHOR_DOCUMENT, data_source_page_id],
                    |row| row.get::<_, i64>(0),
                )?;
                assert_eq!(nested_shell_count, 0);
                Ok(())
            })
            .expect("nested Page shell deletion evidence");

        let move_library_page_into_document = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Move,
            root_block_ids: vec![data_source_page_id.clone()],
            causal_dependencies: document_heads(&kernel, &[WRAP_DOCUMENT]),
            source: LibraryBlockTransferSource::Library {
                library_id: "library-1".to_owned(),
            },
            target: LibraryBlockTransferTarget::Page {
                page_id: WRAP_PAGE.to_owned(),
                parent_block_id: None,
                before_block_id: None,
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let nested = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "move-library-page-into-document".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: move_library_page_into_document,
                    },
                },
            )
            .expect("move Library Page into Document");
        assert_eq!(
            nested
                .committed
                .value
                .block_transfer
                .as_ref()
                .expect("Library Page nesting result")
                .document_commits
                .len(),
            1
        );

        let move_between_pages = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Move,
            root_block_ids: vec![data_source_page_id.clone()],
            causal_dependencies: Vec::new(),
            source: LibraryBlockTransferSource::Page {
                page_id: WRAP_PAGE.to_owned(),
            },
            target: LibraryBlockTransferTarget::Page {
                page_id: ANCHOR_PAGE.to_owned(),
                parent_block_id: None,
                before_block_id: None,
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let moved = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "move-page-between-documents".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: move_between_pages,
                    },
                },
            )
            .expect("move Page between Documents");
        let moved_result = moved
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("Page-to-Page result");
        assert_eq!(moved_result.document_commits.len(), 2);
        assert_eq!(
            moved_result.final_location_revisions[&data_source_page_id],
            10
        );

        let cycle_intent = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Move,
            root_block_ids: vec![ANCHOR_PAGE.to_owned()],
            causal_dependencies: Vec::new(),
            source: LibraryBlockTransferSource::Library {
                library_id: "library-1".to_owned(),
            },
            target: LibraryBlockTransferTarget::Page {
                page_id: data_source_page_id.clone(),
                parent_block_id: None,
                before_block_id: None,
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let cycle = library
            .apply(
                &context,
                transfer_request("reject-page-ownership-cycle", cycle_intent),
            )
            .expect_err("Page ownership cycle must fail");
        assert_eq!(cycle.code, CoreErrorCode::InvalidInput);

        let recursive_copy = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Copy,
            root_block_ids: vec![ANCHOR_PAGE.to_owned()],
            causal_dependencies: Vec::new(),
            source: LibraryBlockTransferSource::Library {
                library_id: "library-1".to_owned(),
            },
            target: LibraryBlockTransferTarget::Library {
                library_id: "library-1".to_owned(),
                before_block_id: None,
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let copied = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "copy-recursive-page-ownership".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: recursive_copy,
                    },
                },
            )
            .expect("copy recursive Page ownership");
        let copied_result = copied
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("recursive Page copy result");
        assert!(copied_result.document_commits.len() >= 2);
        let copied_anchor = copied_result.copied_block_ids[ANCHOR_PAGE].clone();
        let copied_child = copied_result.copied_block_ids[&data_source_page_id].clone();
        assert_eq!(
            copied_result.result_root_block_ids,
            vec![copied_anchor.clone()]
        );
        assert!(matches!(
            &copied_result.final_locations[&copied_anchor],
            LibraryBlockLocation::Library { .. }
        ));
        kernel
            .readers()
            .read_default(|connection| {
                let copied_parent = connection.query_row(
                    "SELECT parent_kind, parent_id FROM pages WHERE block_id = ?1",
                    [&copied_child],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )?;
                assert_eq!(copied_parent, ("page".to_owned(), copied_anchor));
                Ok(())
            })
            .expect("recursive Page copy ownership evidence");

        let nested_multi_copy = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Copy,
            root_block_ids: vec![ANCHOR_PAGE.to_owned(), roots.0.clone()],
            causal_dependencies: Vec::new(),
            source: LibraryBlockTransferSource::Library {
                library_id: "library-1".to_owned(),
            },
            target: LibraryBlockTransferTarget::Page {
                page_id: WRAP_PAGE.to_owned(),
                parent_block_id: Some(roots.1.clone()),
                before_block_id: Some(WRAP_NESTED_ANCHOR.to_owned()),
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let target_head = kernel
            .readers()
            .read_default(|connection| {
                connection
                    .query_row(
                        "SELECT head_seq FROM documents WHERE id = ?1",
                        [WRAP_DOCUMENT],
                        |row| row.get::<_, i64>(0),
                    )
                    .map_err(StoreError::from)
            })
            .expect("target Document head before copy");
        let copied = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "copy-multiple-pages-into-nested-target".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: nested_multi_copy,
                    },
                },
            )
            .expect("copy multiple Pages into nested target");
        let copied_result = copied
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("nested multi-root Page copy result");
        let copied_anchor = copied_result.copied_block_ids[ANCHOR_PAGE].clone();
        let copied_promoted = copied_result.copied_block_ids[&roots.0].clone();
        assert_eq!(
            copied_result.result_root_block_ids,
            vec![copied_anchor.clone(), copied_promoted.clone()]
        );
        assert_eq!(
            copied_result
                .document_commits
                .iter()
                .filter(|commit| commit.document_id == WRAP_DOCUMENT)
                .count(),
            1
        );
        assert!(copied_result.document_commits.iter().any(|commit| {
            commit.document_id == WRAP_DOCUMENT
                && commit.base_head_seq == target_head
                && commit.head_seq == target_head + 1
        }));
        kernel
            .readers()
            .read_default(|connection| {
                for page_id in [&copied_anchor, &copied_promoted] {
                    let page_parent = connection.query_row(
                        "SELECT parent_kind, parent_id FROM pages WHERE block_id = ?1",
                        [page_id],
                        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                    )?;
                    assert_eq!(page_parent, ("page".to_owned(), WRAP_PAGE.to_owned()));
                    let document_parent = connection.query_row(
                        "SELECT parent_block_id FROM document_block_index \
                         WHERE document_id = ?1 AND block_id = ?2",
                        params![WRAP_DOCUMENT, page_id],
                        |row| row.get::<_, String>(0),
                    )?;
                    assert_eq!(document_parent, roots.1);
                }
                let nested_order = connection
                    .prepare(
                        "SELECT block_id FROM document_block_index \
                         WHERE document_id = ?1 AND parent_block_id = ?2 ORDER BY ordinal",
                    )?
                    .query_map(params![WRAP_DOCUMENT, roots.1], |row| {
                        row.get::<_, String>(0)
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                assert_eq!(
                    nested_order,
                    vec![
                        copied_anchor.clone(),
                        copied_promoted.clone(),
                        WRAP_NESTED_ANCHOR.to_owned()
                    ]
                );
                Ok(())
            })
            .expect("nested multi-root Page copy evidence");

        let move_to_data_source_intent = LibraryBlockTransferLogicalIntent {
            actor: serde_json::json!({ "kind": "test" }),
            mode: LibraryBlockTransferMode::Move,
            root_block_ids: vec![WRAP_NESTED_ANCHOR.to_owned()],
            causal_dependencies: Vec::new(),
            source: LibraryBlockTransferSource::Page {
                page_id: WRAP_PAGE.to_owned(),
            },
            target: LibraryBlockTransferTarget::DataSource {
                data_source_id: DATA_SOURCE.to_owned(),
                placement: Box::new(LibraryBlockTransferDataSourcePlacement::Direct {
                    view_id: VIEW.to_owned(),
                    preferences_override: Default::default(),
                    group_key: Some(Some("done".to_owned())),
                    before_page_id: None,
                    sorted_property_values: Vec::new(),
                }),
            },
            promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
        };
        let moved = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "move-wrapper-to-data-source".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: move_to_data_source_intent,
                    },
                },
            )
            .expect("move wrapper to Data Source");
        let moved_result = moved
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("moved Data Source result");
        let moved_commit = kernel
            .readers()
            .read_default(|connection| {
                local_commit::read_manifest(connection, moved.committed.commit_seq)
            })
            .expect("moved Data Source CommitManifest");
        assert_eq!(moved_result.document_commits.len(), 2);
        assert_eq!(moved_commit.physical_evidence.effect_count, 3);
        assert!(
            !moved_commit.delivery_atoms.is_empty()
                && moved_commit.delivery_atoms.iter().all(|atom| {
                    matches!(
                        atom.kind,
                        DeliveryAtomKind::LibraryNavigationChanged
                            | DeliveryAtomKind::ProjectWorkspaceChanged
                    )
                })
        );
        let promoted_page_id = moved_result
            .result_root_block_ids
            .first()
            .expect("promoted Page id");
        let view_effect = moved_commit
            .projection_effects
            .iter()
            .find(|effect| {
                matches!(
                    &effect.scope.scope,
                    LocalProjectionScope::DatabaseView { project_id, view_id, .. }
                        if project_id == "project-1" && view_id == VIEW
                )
            })
            .expect("exact Database View projection effect");
        assert!(view_effect.requires_read_at_least);
        assert!(matches!(
            &view_effect.patch,
            Some(LocalProjectionPatch::DatabaseRowUpsert { row, .. })
                if &row.page_id == promoted_page_id
        ));
        let shared_effect = moved_commit
            .projection_effects
            .iter()
            .find(|effect| {
                matches!(
                    &effect.scope.scope,
                    LocalProjectionScope::DatabaseView { project_id, view_id, .. }
                        if project_id == "project-shared" && view_id == VIEW
                )
            })
            .expect("shared Project projection gain effect");
        assert!(matches!(
            &shared_effect.patch,
            Some(LocalProjectionPatch::DatabaseRowUpsert { row, .. })
                if &row.page_id == promoted_page_id
        ));

        documents
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: OWNED_DOCUMENT_CONTRACT_VERSION,
                    operation_id: "shape-sole-block-source".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: OwnedDocumentIntent::ApplyOperationBatch {
                        document_id: SOLE_DOCUMENT.to_owned(),
                        generation: 1,
                        expected_head_seq: 1,
                        operations: vec![ContractDocumentBlockOperation::UpdateBlock {
                            block_id: roots.3.clone(),
                            patch: DocumentBlockUpdatePatch {
                                block_type: None,
                                props: None,
                                content: DocumentOptionalValue::Value {
                                    value: serde_json::json!([{
                                        "type": "text",
                                        "text": "Only task",
                                        "styles": {}
                                    }]),
                                },
                                unset_content: false,
                            },
                        }],
                        actor: serde_json::json!({ "kind": "test" }),
                    },
                },
            )
            .expect("shape sole Block source");
        let sole_transfer = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "move-sole-block-to-data-source".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::TransferBlocks {
                        intent: LibraryBlockTransferLogicalIntent {
                            actor: serde_json::json!({ "kind": "test" }),
                            mode: LibraryBlockTransferMode::Move,
                            root_block_ids: vec![roots.3.clone()],
                            causal_dependencies: document_heads(&kernel, &[SOLE_DOCUMENT]),
                            source: LibraryBlockTransferSource::Page {
                                page_id: SOLE_PAGE.to_owned(),
                            },
                            target: LibraryBlockTransferTarget::DataSource {
                                data_source_id: DATA_SOURCE.to_owned(),
                                placement: Box::new(
                                    LibraryBlockTransferDataSourcePlacement::Direct {
                                        view_id: VIEW.to_owned(),
                                        preferences_override: Default::default(),
                                        group_key: Some(Some("done".to_owned())),
                                        before_page_id: None,
                                        sorted_property_values: Vec::new(),
                                    },
                                ),
                            },
                            promotion_policy:
                                nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
                        },
                    },
                },
            )
            .expect("move the sole source Block to the Data Source");
        let sole_result = sole_transfer
            .committed
            .value
            .block_transfer
            .as_ref()
            .expect("sole Block transfer result");
        let sole_placeholder = kernel
            .readers()
            .read_default(|connection| {
                let mut statement = connection.prepare(
                    "SELECT block_id FROM document_block_index \
                     WHERE document_id = ?1 ORDER BY ordinal",
                )?;
                statement
                    .query_map([SOLE_DOCUMENT], |row| row.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(Into::into)
            })
            .expect("sole source editable remainder");
        assert_eq!(sole_placeholder.len(), 1);
        assert_ne!(sole_placeholder[0], roots.3);

        let sole_undo = library
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "undo-sole-block-transfer".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::UndoBlockTransfer {
                        token: sole_result
                            .undo_token
                            .clone()
                            .expect("sole Block transfer Undo token"),
                    },
                },
            )
            .expect("undo sole Block transfer");
        assert_eq!(
            sole_undo
                .committed
                .value
                .block_transfer_undo
                .as_ref()
                .expect("sole Block transfer Undo result")
                .restored_source_root_ids,
            vec![roots.3.clone()]
        );
        let restored_source_roots = kernel
            .readers()
            .read_default(|connection| {
                let mut statement = connection.prepare(
                    "SELECT block_id FROM document_block_index \
                     WHERE document_id = ?1 ORDER BY ordinal",
                )?;
                statement
                    .query_map([SOLE_DOCUMENT], |row| row.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(Into::into)
            })
            .expect("restored sole source roots");
        assert_eq!(restored_source_roots, vec![roots.3.clone()]);
    }

    #[test]
    fn page_property_batch_commits_intrinsic_fields_and_replays_rejections() {
        const NOW: &str = "2026-07-20T12:00:00.000Z";
        const DATABASE: &str = "019c1000-0000-7000-8000-000000000001";
        const SOURCE: &str = "019c1000-0000-7000-8000-000000000002";
        const VIEW: &str = "019c1000-0000-7000-8000-000000000003";
        const PAGE: &str = "019c1000-0000-7000-8000-000000000004";
        let persistent_context = BoundModuleContext {
            actor: nodex_core_contracts::Actor::Service {
                kind: nodex_core_contracts::ServiceKind::Maintenance,
            },
            authorizing_member_id: None,
            editor_history_owner: None,
            principal: None,
            agent_attribution: None,
            profile_id: ProfileId("profile-1".to_owned()),
            library_id: LibraryId("library-1".to_owned()),
            project_id: Some(ProjectId("project-1".to_owned())),
            connection_id: "connection:page-property".to_owned(),
            adapter: AdapterKind::Test,
        };
        let directory = tempdir().expect("Profile");
        let home = directory.path().canonicalize().expect("absolute Profile");
        let kernel = SqliteStoreKernel::open_test(&home).expect("fresh store");
        kernel
            .writer()
            .call(|connection| {
                with_immediate_transaction(connection, |transaction| {
                    transaction.execute(
                        "INSERT INTO profiles(id, created_at, updated_at) VALUES ('profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO libraries(id, profile_id, created_at, updated_at) \
                         VALUES ('library-1', 'profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO projects(id, library_id, name, created, updated) \
                         VALUES ('project-1', 'library-1', 'Properties', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) \
                         VALUES (1, 'epoch-1', ?1, ?1)",
                        [NOW],
                    )?;
                    Ok(())
                })
            })
            .expect("seed Library");
        let module = LibraryModule::new("profile-1", "library-1", &kernel);
        module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "property:create-database".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::CreateDatabase {
                        include_status: None,
                        database_id: DATABASE.to_owned(),
                        data_source_id: SOURCE.to_owned(),
                        view_id: VIEW.to_owned(),
                        name: "Tasks".to_owned(),
                        parent: LibraryWriteParent::Library { before: None },
                    },
                },
            )
            .expect("create Database");
        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE projects SET database_block_id = ?1 WHERE id = 'project-1'",
                    [DATABASE],
                )?;
                Ok(())
            })
            .expect("bind Database");
        module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "property:create-page".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::ApplyPageLifecycle {
                        mutation: Box::new(LibraryPageLifecycleMutation::CreatePage {
                            page_id: PAGE.to_owned(),
                            title: "Property Page".to_owned(),
                            rich_title: None,
                            markdown: String::new(),
                            status: Some(LibraryPageWorkflowStatus::Triage),
                            priority: None,
                            estimate: None,
                            due_date: None,
                            scheduled_start: None,
                            scheduled_end: None,
                            is_all_day: false,
                            recurrence: None,
                            reminders: Vec::new(),
                            schedule_timezone: None,
                            assignee: None,
                            run_in_target: "localProject".to_owned(),
                            run_in_local_path: None,
                            run_in_base_branch: None,
                            run_in_worktree_path: None,
                            run_in_environment_path: None,
                            before_block_id: None,
                            view_placement: LibraryPageLifecycleViewPlacement::End,
                            data_source_id: SOURCE.to_owned(),
                            tag_option_ids: vec!["o_AAAAAAAA".to_owned()],
                            new_tag_options: vec![LibraryPageLifecycleTagOption {
                                option_id: "o_AAAAAAAA".to_owned(),
                                name: "Native".to_owned(),
                            }],
                            expected_tags_property_revision: 1,
                        }),
                    },
                },
            )
            .expect("create Page");
        let request = ModuleApplyRequest {
            contract_version: LIBRARY_CONTRACT_VERSION,
            operation_id: "property:mixed".to_owned(),
            store_epoch: StoreEpoch("epoch-1".to_owned()),
            intent: LibraryIntent::ApplyBlockPropertyMutation {
                mutation: Box::new(LibraryBlockPropertyMutation {
                    actor: serde_json::json!({ "kind": "test" }),
                    client_session_id: Some("session:property".to_owned()),
                    fields: vec![
                        LibraryBlockPropertyFieldMutation::IntrinsicSet {
                            block_id: PAGE.to_owned(),
                            property_key: "run.target".to_owned(),
                            expected_revision: 1,
                            value: serde_json::json!("cloud"),
                        },
                        LibraryBlockPropertyFieldMutation::IntrinsicSet {
                            block_id: PAGE.to_owned(),
                            property_key: "run.localPath".to_owned(),
                            expected_revision: 1,
                            value: serde_json::json!("/tmp/nodex"),
                        },
                    ],
                }),
            },
        };
        let committed = module
            .apply(&persistent_context, request.clone())
            .expect("commit mixed Properties");
        let receipt = committed
            .committed
            .value
            .block_property_mutation
            .as_ref()
            .expect("Property receipt");
        let LibraryBlockPropertyMutationOutcome::Committed {
            fields,
            block_metadata_revisions,
        } = &receipt.outcome
        else {
            panic!("Property mutation committed")
        };
        assert_eq!(fields.len(), 2);
        assert_eq!(block_metadata_revisions.get(PAGE), Some(&2));
        assert!(committed.event.is_some());
        assert_eq!(committed.committed.receipt.operation_kind, "property_batch");
        let history = kernel
            .writer()
            .call(|connection| {
                history::page_history(connection, "library-1", Some("viewer"), PAGE, None, None)
            })
            .expect("read committed Page history");
        assert!(history.entries.iter().any(|entry| matches!(entry,
            nodex_core_contracts::library::LibraryPageHistoryEntry::BlockMutation {
                entry, mutation_kind: Some(kind), ..
            } if kind == "property_batch" && matches!(entry.evidence, nodex_core_contracts::library::LibraryPageHistoryEvidence::Verified)
        )), "committed property evidence must round-trip through History: {history:?}");

        let replay = module
            .apply(&persistent_context, request)
            .expect("replay mixed Properties");
        assert!(replay.committed.receipt.mutation.duplicate);
        assert!(replay.event.is_none());

        let rejected_request = ModuleApplyRequest {
            contract_version: LIBRARY_CONTRACT_VERSION,
            operation_id: "property:conflict".to_owned(),
            store_epoch: StoreEpoch("epoch-1".to_owned()),
            intent: LibraryIntent::ApplyBlockPropertyMutation {
                mutation: Box::new(LibraryBlockPropertyMutation {
                    actor: serde_json::json!({ "kind": "test" }),
                    client_session_id: None,
                    fields: vec![LibraryBlockPropertyFieldMutation::IntrinsicSet {
                        block_id: PAGE.to_owned(),
                        property_key: "run.target".to_owned(),
                        expected_revision: 1,
                        value: serde_json::json!("newWorktree"),
                    }],
                }),
            },
        };
        let rejected = module
            .apply(&persistent_context, rejected_request.clone())
            .expect("conflict has a durable rejected outcome");
        assert_eq!(
            rejected.committed.receipt.commit_seq,
            rejected.committed.commit_seq
        );
        let rejected_receipt = rejected
            .committed
            .value
            .block_property_mutation
            .as_ref()
            .expect("rejection receipt");
        assert!(matches!(
            &rejected_receipt.outcome,
            LibraryBlockPropertyMutationOutcome::Rejected { error }
                if error.code == LibraryBlockPropertyMutationErrorCode::PropertyConflict
                    && error.expected_revision == Some(1)
                    && error.actual_revision == Some(2)
        ));
        assert!(rejected.event.is_none());

        let unrelated = module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "property:after-conflict".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::ApplyBlockPropertyMutation {
                        mutation: Box::new(LibraryBlockPropertyMutation {
                            actor: serde_json::json!({ "kind": "test" }),
                            client_session_id: None,
                            fields: vec![LibraryBlockPropertyFieldMutation::IntrinsicSet {
                                block_id: PAGE.to_owned(),
                                property_key: "run.target".to_owned(),
                                expected_revision: 2,
                                value: serde_json::json!("localProject"),
                            }],
                        }),
                    },
                },
            )
            .expect("commit unrelated Property after rejection");
        assert!(unrelated.committed.commit_seq > rejected.committed.commit_seq);
        let rejected_replay = module
            .apply(&persistent_context, rejected_request)
            .expect("replay conflict after unrelated commit");
        assert_eq!(
            rejected_replay.committed.commit_seq,
            rejected.committed.commit_seq
        );
        assert_eq!(
            rejected_replay.committed.store_epoch,
            rejected.committed.store_epoch
        );
        assert!(rejected_replay.committed.receipt.mutation.duplicate);
        assert!(rejected_replay.event.is_none());

        kernel
            .readers()
            .read_default(|connection| {
                let evidence = connection.query_row(
                    "SELECT block.metadata_revision, intrinsic.value_json, intrinsic.revision, \
                       local_path.value_json, local_path.revision, \
                       (SELECT count(*) FROM change_log WHERE operation_id = 'property:mixed'), \
                       (SELECT count(*) FROM change_log WHERE operation_id = 'property:conflict'), \
                       (SELECT outcome FROM block_mutations WHERE mutation_id = 'property:conflict') \
                     FROM blocks block \
                     JOIN block_properties intrinsic ON intrinsic.block_id = block.id \
                       AND intrinsic.property_key = 'run.target' \
                     JOIN block_properties local_path ON local_path.block_id = block.id \
                       AND local_path.property_key = 'run.localPath' \
                     WHERE block.id = ?1",
                    [PAGE],
                    |row| {
                        Ok((
                            row.get::<_, i64>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, i64>(2)?,
                            row.get::<_, String>(3)?,
                            row.get::<_, i64>(4)?,
                            row.get::<_, i64>(5)?,
                            row.get::<_, i64>(6)?,
                            row.get::<_, String>(7)?,
                        ))
                    },
                )?;
                assert_eq!(
                    evidence,
                    (
                        3,
                        "\"localProject\"".to_owned(),
                        3,
                        "\"/tmp/nodex\"".to_owned(),
                        2,
                        1,
                        0,
                        "rejected".to_owned(),
                    )
                );
                let property_ledger_cursors = connection.query_row(
                    "SELECT change_log_seq, json_extract(result_json, '$.commitSeq') \
                     FROM block_mutations WHERE mutation_id = 'property:mixed'",
                    [],
                    |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
                )?;
                assert_eq!(
                    property_ledger_cursors,
                    (
                        committed.committed.event_sequence,
                        committed.committed.receipt.commit_seq,
                    )
                );
                Ok(())
            })
            .expect("Property authority evidence");

        let metadata_request = ModuleApplyRequest {
            contract_version: LIBRARY_CONTRACT_VERSION,
            operation_id: "property:metadata-orchestration".to_owned(),
            store_epoch: StoreEpoch("epoch-1".to_owned()),
            intent: LibraryIntent::ApplyPageMetadataProperties {
                database_intents: vec![DatabaseIntent::EditPropertyValues {
                    edits: [
                        ("scheduled_start", "2026-07-21T01:00:00.000Z"),
                        ("scheduled_end", "2026-07-21T02:00:00.000Z"),
                    ]
                    .into_iter()
                    .map(|(property_id, value)| DatabasePropertyValueMutation {
                        expected_membership_revision: None,
                        address: DatabasePagePropertyAddress {
                            page_id: PAGE.to_owned(),
                            data_source_id: SOURCE.to_owned(),
                            property_id: property_id.to_owned(),
                        },
                        edit: DatabasePropertyValueEdit::Replace {
                            expected_value_revision: 1,
                            value: DatabasePropertyValueInput::Datetime {
                                value: value.to_owned(),
                            },
                        },
                    })
                    .collect(),
                }],
                intrinsic_mutation: Box::new(LibraryBlockPropertyMutation {
                    actor: serde_json::json!({ "kind": "test" }),
                    client_session_id: None,
                    fields: vec![LibraryBlockPropertyFieldMutation::IntrinsicSet {
                        block_id: PAGE.to_owned(),
                        property_key: "schedule.isAllDay".to_owned(),
                        expected_revision: 1,
                        value: serde_json::json!(true),
                    }],
                }),
            },
        };
        let metadata = module
            .apply(&persistent_context, metadata_request.clone())
            .expect("commit atomic Page metadata Properties");
        assert!(metadata.event.is_some());
        let replay = module
            .apply(&persistent_context, metadata_request)
            .expect("replay atomic Page metadata Properties");
        assert!(replay.committed.receipt.mutation.duplicate);

        let arbitrary_database_intent = module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "property:metadata-arbitrary-database".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::ApplyPageMetadataProperties {
                        database_intents: vec![DatabaseIntent::DeleteView {
                            database_id: DATABASE.to_owned(),
                            view_id: VIEW.to_owned(),
                            expected_revision: 1,
                        }],
                        intrinsic_mutation: Box::new(LibraryBlockPropertyMutation {
                            actor: serde_json::json!({ "kind": "test" }),
                            client_session_id: None,
                            fields: vec![LibraryBlockPropertyFieldMutation::IntrinsicSet {
                                block_id: PAGE.to_owned(),
                                property_key: "schedule.isAllDay".to_owned(),
                                expected_revision: 2,
                                value: serde_json::json!(false),
                            }],
                        }),
                    },
                },
            )
            .expect_err("Page metadata orchestration rejects schema and View intents");
        assert_eq!(arbitrary_database_intent.code, CoreErrorCode::InvalidInput);

        let collision_database_intents = vec![DatabaseIntent::EditPropertyValues {
            edits: vec![DatabasePropertyValueMutation {
                expected_membership_revision: None,
                address: DatabasePagePropertyAddress {
                    page_id: PAGE.to_owned(),
                    data_source_id: SOURCE.to_owned(),
                    property_id: "scheduled_end".to_owned(),
                },
                edit: DatabasePropertyValueEdit::Replace {
                    expected_value_revision: 2,
                    value: DatabasePropertyValueInput::Datetime {
                        value: "2026-07-21T04:00:00.000Z".to_owned(),
                    },
                },
            }],
        }];
        DatabaseModule::new("profile-1", "library-1", &kernel)
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: DATABASE_CONTRACT_VERSION,
                    operation_id: "property:metadata-cross-module-collision".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: collision_database_intents.clone(),
                },
            )
            .expect("persist an independent Database receipt");
        let cross_module_collision = module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "property:metadata-cross-module-collision".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::ApplyPageMetadataProperties {
                        database_intents: collision_database_intents,
                        intrinsic_mutation: Box::new(LibraryBlockPropertyMutation {
                            actor: serde_json::json!({ "kind": "test" }),
                            client_session_id: None,
                            fields: vec![LibraryBlockPropertyFieldMutation::IntrinsicSet {
                                block_id: PAGE.to_owned(),
                                property_key: "schedule.isAllDay".to_owned(),
                                expected_revision: 2,
                                value: serde_json::json!(false),
                            }],
                        }),
                    },
                },
            )
            .expect_err("Library cannot claim an independent Database receipt");
        assert_eq!(
            cross_module_collision.code,
            CoreErrorCode::IdempotencyKeyReused
        );

        let rejected_metadata = module
            .apply(
                &persistent_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "property:metadata-rollback".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::ApplyPageMetadataProperties {
                        database_intents: vec![DatabaseIntent::EditPropertyValues {
                            edits: vec![DatabasePropertyValueMutation {
                                expected_membership_revision: None,
                                address: DatabasePagePropertyAddress {
                                    page_id: PAGE.to_owned(),
                                    data_source_id: SOURCE.to_owned(),
                                    property_id: "scheduled_start".to_owned(),
                                },
                                edit: DatabasePropertyValueEdit::Replace {
                                    expected_value_revision: 2,
                                    value: DatabasePropertyValueInput::Datetime {
                                        value: "2026-07-21T01:30:00.000Z".to_owned(),
                                    },
                                },
                            }],
                        }],
                        intrinsic_mutation: Box::new(LibraryBlockPropertyMutation {
                            actor: serde_json::json!({ "kind": "test" }),
                            client_session_id: None,
                            fields: vec![LibraryBlockPropertyFieldMutation::IntrinsicSet {
                                block_id: PAGE.to_owned(),
                                property_key: "schedule.timezone".to_owned(),
                                expected_revision: 1,
                                value: serde_json::json!(42),
                            }],
                        }),
                    },
                },
            )
            .expect_err("invalid intrinsic metadata rolls back Database edits");
        assert_eq!(rejected_metadata.code, CoreErrorCode::InvalidInput);
        kernel
            .readers()
            .read_default(|connection| {
                let evidence = connection.query_row(
                    "SELECT start.value_json, start.revision, all_day.value_json, all_day.revision, \
                       (SELECT count(*) FROM core_module_receipts \
                         WHERE operation_id = 'property:metadata-rollback') \
                     FROM data_source_page_memberships membership \
                     JOIN data_source_property_values start ON start.membership_id = membership.id \
                       AND start.data_source_id = membership.data_source_id \
                       AND start.property_id = 'scheduled_start' \
                     JOIN block_properties all_day ON all_day.block_id = membership.page_block_id \
                       AND all_day.property_key = 'schedule.isAllDay' \
                     WHERE membership.page_block_id = ?1 AND membership.removed_at IS NULL",
                    [PAGE],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, i64>(3)?,
                            row.get::<_, i64>(4)?,
                        ))
                    },
                )?;
                assert_eq!(
                    evidence,
                    (
                        "\"2026-07-21T01:00:00.000Z\"".to_owned(),
                        2,
                        "true".to_owned(),
                        2,
                        0,
                    )
                );
                Ok(())
            })
            .expect("atomic Page metadata evidence");

        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE projects SET lifecycle = 'archived' WHERE id = 'project-1'",
                    [],
                )?;
                Ok(())
            })
            .expect("archive local actor Project");
        let mut library_context = persistent_context.clone();
        library_context.project_id = None;
        let property_write = module
            .apply(
                &library_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "property:library-authority".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::ApplyBlockPropertyMutation {
                        mutation: Box::new(LibraryBlockPropertyMutation {
                            actor: serde_json::json!({ "kind": "test" }),
                            client_session_id: None,
                            fields: vec![LibraryBlockPropertyFieldMutation::IntrinsicSet {
                                block_id: PAGE.to_owned(),
                                property_key: "run.target".to_owned(),
                                expected_revision: 3,
                                value: serde_json::json!("cloud"),
                            }],
                        }),
                    },
                },
            )
            .expect("Library authority writes Properties without an active Project");
        assert!(matches!(
            property_write
                .committed
                .value
                .block_property_mutation
                .as_ref()
                .map(|receipt| &receipt.outcome),
            Some(LibraryBlockPropertyMutationOutcome::Committed { .. })
        ));
        kernel
            .readers()
            .read_default(|connection| {
                let (metadata_revision, indexed_metadata_revision) = connection.query_row(
                    "SELECT block.metadata_revision, schedule.source_metadata_revision \
                     FROM blocks block \
                     JOIN scheduled_page_index schedule ON schedule.page_block_id = block.id \
                     WHERE block.id = ?1",
                    [PAGE],
                    |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
                )?;
                assert_eq!(indexed_metadata_revision, metadata_revision);
                Ok(())
            })
            .expect("ordinary Property edits refresh scheduled Page source coordinates");
    }

    #[test]
    fn page_reference_candidates_and_backlinks_span_the_profile_library() {
        let directory = tempdir().expect("Profile");
        let home = directory.path().canonicalize().expect("absolute Profile");
        let kernel = SqliteStoreKernel::open_test(&home).expect("fresh store");
        kernel
            .writer()
            .call(|connection| {
                with_immediate_transaction(connection, |transaction| {
                    transaction.execute(
                        "INSERT INTO profiles(id, created_at, updated_at) VALUES ('profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO libraries(id, profile_id, created_at, updated_at) \
                         VALUES ('library-1', 'profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    for (project_id, name) in [("project-1", "Local"), ("project-2", "Foreign")] {
                        transaction.execute(
                            "INSERT INTO projects(id, library_id, name, created, updated) \
                             VALUES (?1, 'library-1', ?2, ?3, ?3)",
                            params![project_id, name, NOW],
                        )?;
                    }
                    transaction.execute(
                        "INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) \
                         VALUES (1, 'epoch-1', ?1, ?1)",
                        [NOW],
                    )?;
                    Ok(())
                })
            })
            .expect("seed authority");
        let module = LibraryModule::new("profile-1", "library-1", &kernel);
        let local_context = BoundModuleContext {
            actor: nodex_core_contracts::Actor::Service {
                kind: nodex_core_contracts::ServiceKind::Maintenance,
            },
            authorizing_member_id: None,
            editor_history_owner: None,
            principal: None,
            agent_attribution: None,
            profile_id: ProfileId("profile-1".to_owned()),
            library_id: LibraryId("library-1".to_owned()),
            project_id: Some(ProjectId("project-1".to_owned())),
            connection_id: "connection:local-references".to_owned(),
            adapter: AdapterKind::Test,
        };
        let foreign_context = BoundModuleContext {
            editor_history_owner: None,
            agent_attribution: None,
            project_id: Some(ProjectId("project-2".to_owned())),
            connection_id: "connection:foreign-references".to_owned(),
            ..local_context.clone()
        };
        for (context, operation_id, page_id, document_id, title) in [
            (
                &local_context,
                "create-reference-target",
                "page:target",
                "document:target",
                "Target",
            ),
            (
                &local_context,
                "create-local-source",
                "page:local",
                "document:local",
                "Local source",
            ),
            (
                &foreign_context,
                "create-foreign-source",
                "page:foreign",
                "document:foreign",
                "Foreign source",
            ),
        ] {
            module
                .apply(
                    context,
                    ModuleApplyRequest {
                        contract_version: LIBRARY_CONTRACT_VERSION,
                        operation_id: operation_id.to_owned(),
                        store_epoch: StoreEpoch("epoch-1".to_owned()),
                        intent: LibraryIntent::CreatePage {
                            page_id: page_id.to_owned(),
                            document_id: document_id.to_owned(),
                            title: title.to_owned(),
                            parent: LibraryWriteParent::Library { before: None },
                        },
                    },
                )
                .expect("create Page");
        }
        module
            .apply(
                &local_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "create-nested-reference-candidate".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::CreatePage {
                        page_id: "page:nested".to_owned(),
                        document_id: "document:nested".to_owned(),
                        title: "Nested candidate".to_owned(),
                        parent: LibraryWriteParent::Page {
                            page_id: "page:local".to_owned(),
                            expected_document_generation: 1,
                            expected_document_head_seq: 1,
                            before: None,
                            insertion: None,
                        },
                    },
                },
            )
            .expect("create nested Page candidate");

        let document_roots = kernel
            .readers()
            .read_default(|connection| {
                let root = |document_id: &str| {
                    connection.query_row(
                        "SELECT block.block_id, document.generation, document.head_seq \
                         FROM document_block_index block \
                         JOIN documents document ON document.id = block.document_id \
                         WHERE block.document_id = ?1 ORDER BY block.ordinal LIMIT 1",
                        [document_id],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                row.get::<_, i64>(1)?,
                                row.get::<_, i64>(2)?,
                            ))
                        },
                    )
                };
                Ok((root("document:local")?, root("document:target")?))
            })
            .expect("Page document roots");
        let documents = OwnedDocumentModule::new("profile-1", "library-1", &kernel);
        for (operation_id, document_id, document, text) in [
            (
                "seed-local-reference-content",
                "document:local",
                document_roots.0,
                "The selfonly projection note",
            ),
            (
                "seed-target-reference-content",
                "document:target",
                document_roots.1,
                "Another selfonly projection note",
            ),
        ] {
            documents
                .apply(
                    &local_context,
                    ModuleApplyRequest {
                        contract_version: OWNED_DOCUMENT_CONTRACT_VERSION,
                        operation_id: operation_id.to_owned(),
                        store_epoch: StoreEpoch("epoch-1".to_owned()),
                        intent: OwnedDocumentIntent::ApplyOperationBatch {
                            document_id: document_id.to_owned(),
                            generation: document.1,
                            expected_head_seq: document.2,
                            operations: vec![ContractDocumentBlockOperation::UpdateBlock {
                                block_id: document.0,
                                patch: DocumentBlockUpdatePatch {
                                    block_type: None,
                                    props: None,
                                    content: DocumentOptionalValue::Value {
                                        value: serde_json::json!([{
                                            "type": "text",
                                            "text": text,
                                            "styles": {}
                                        }]),
                                    },
                                    unset_content: false,
                                },
                            }],
                            actor: serde_json::json!({ "kind": "test" }),
                        },
                    },
                )
                .expect("seed Page body search content");
        }

        let content_only_self = module
            .read(
                &local_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageReferenceCandidates {
                        query: "selfonly".to_owned(),
                        limit: Some(1),
                        source_page_id: Some("page:local".to_owned()),
                    },
                },
            )
            .expect("read content-only self candidate");
        let LibraryReadValue::PageReferenceCandidates { items } = content_only_self.value else {
            panic!("content-only self candidate snapshot");
        };
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].page_id, "page:target");
        assert_eq!(
            items[0].match_source,
            LibraryPageReferenceMatchSource::Content,
        );

        let title_self = module
            .read(
                &local_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageReferenceCandidates {
                        query: "local source".to_owned(),
                        limit: Some(20),
                        source_page_id: Some("page:local".to_owned()),
                    },
                },
            )
            .expect("read title self candidate");
        let LibraryReadValue::PageReferenceCandidates { items } = title_self.value else {
            panic!("title self candidate snapshot");
        };
        assert_eq!(
            items.first().map(|item| item.page_id.as_str()),
            Some("page:local")
        );
        assert_eq!(
            items.first().map(|item| item.match_source),
            Some(LibraryPageReferenceMatchSource::Title),
        );

        let candidates = module
            .read(
                &local_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageReferenceCandidates {
                        query: String::new(),
                        limit: Some(20),
                        source_page_id: None,
                    },
                },
            )
            .expect("read authorized Page candidates");
        let LibraryReadValue::PageReferenceCandidates { items } = candidates.value else {
            panic!("Page candidate snapshot");
        };
        assert!(items.iter().any(|item| item.page_id == "page:target"));
        assert!(items.iter().any(|item| item.page_id == "page:local"));
        assert!(
            items
                .iter()
                .all(|item| item.match_source == LibraryPageReferenceMatchSource::Recent)
        );
        assert!(items.iter().any(|item| item.page_id == "page:foreign"));
        assert_eq!(
            items
                .iter()
                .find(|item| item.page_id == "page:nested")
                .map(|item| item.location_label.as_str()),
            Some("Local source"),
        );

        let fuzzy_candidates = module
            .read(
                &local_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageReferenceCandidates {
                        query: "nesed".to_owned(),
                        limit: Some(20),
                        source_page_id: None,
                    },
                },
            )
            .expect("fuzzy Page reference candidate search");
        let LibraryReadValue::PageReferenceCandidates { items } = fuzzy_candidates.value else {
            panic!("fuzzy Page candidate snapshot");
        };
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].page_id, "page:nested");

        kernel
            .writer()
            .call(|connection| {
                for (document_id, source_page_id, source_block_id) in [
                    ("document:local", "page:local", "block:local-reference"),
                    (
                        "document:foreign",
                        "page:foreign",
                        "block:foreign-reference",
                    ),
                ] {
                    connection.execute(
                        "INSERT INTO document_page_references( \
                           document_id, source_owner_block_id, source_block_id, target_page_id, \
                           presentation, occurrence_count, updated_at \
                         ) VALUES (?1, ?2, ?3, 'page:target', 'mention', 1, ?4)",
                        params![document_id, source_page_id, source_block_id, NOW],
                    )?;
                }
                Ok(())
            })
            .expect("seed normalized Page references");
        let backlinks = module
            .read(
                &local_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::PageBacklinks {
                        target_page_id: "page:target".to_owned(),
                        cursor: None,
                        limit: Some(20),
                    },
                },
            )
            .expect("read authorized backlinks");
        let LibraryReadValue::PageBacklinks {
            items,
            total,
            source_page_count,
            has_more,
            ..
        } = backlinks.value
        else {
            panic!("Page backlink snapshot");
        };
        assert_eq!(total, 2);
        assert_eq!(source_page_count, 2);
        assert!(!has_more);
        assert_eq!(items.len(), 2);
        assert!(items.iter().any(|item| item.source_page_id == "page:local"));
        assert!(
            items
                .iter()
                .any(|item| item.source_page_id == "page:foreign")
        );
    }
}
pub(crate) mod agent_execution;
mod agent_page_create;
mod agent_page_move;
mod agent_page_write;
mod agent_search;
mod block_transfer;
pub use block_transfer::BlockTransferMetrics;
mod canvas_mutation;
pub(crate) use canvas_mutation::rename_primary_canvas_if_named;
mod content;
pub(crate) mod cursor;
mod history;
pub(crate) use history::{
    require_canvas_lifecycle_read_access, require_canvas_read_access, require_canvas_write_access,
    require_page_read_access, require_page_write_access,
};
pub(crate) use page_copy::{OccurrencePageCloneInput, clone_page_for_occurrence};
mod mutation;
pub(crate) use mutation::validate_uuid_v7;
pub(crate) use mutation::{
    LibraryRootPosition, insert_library_placement, record_project_resource_renames,
    require_project_in_library,
};
mod location;
mod navigation;
pub(crate) mod ownership;
mod page_copy;
pub(crate) mod page_genesis;
mod page_lifecycle;
pub(crate) mod page_lifecycle_mutation;
mod page_property_mutation;
pub(crate) use page_property_mutation::{
    initialize_agent_work, parse_page_work, validate_agent_selection,
};
mod page_write_semantic;
mod primary_database;
pub(crate) use primary_database::rename_bound_primary_database_if_named;
mod structural_edit;

/// Creates only content whose resource closure was verified by the Document recovery owner.
pub(crate) fn create_recovery_copy(
    scope: &crate::infrastructure::durable_mutation::DurableMutationScope<'_>,
    context: &nodex_core_contracts::BoundModuleContext,
    owner_id: &str,
    document_id: &str,
    preview: &nodex_core_contracts::document::RecoveryPreview,
    assets_root: &std::path::Path,
    restored_files: &RestoredFiles,
) -> Result<(), crate::infrastructure::sqlite::StoreError> {
    match preview {
        nodex_core_contracts::document::RecoveryPreview::Document {
            rich_title,
            markdown,
            ..
        } => mutation::create_recovery_page(
            scope,
            context,
            owner_id,
            document_id,
            rich_title,
            markdown,
            restored_files,
        ),
        nodex_core_contracts::document::RecoveryPreview::Canvas { scene, .. } => {
            canvas_mutation::create_recovery_canvas(
                scope,
                context,
                owner_id,
                document_id,
                crate::document::parse_recovery_canvas(scene)?,
                assets_root,
                restored_files,
            )
        }
    }
}

// Inbox composes these Library-owned relocations into one decision LocalCommit.
pub(crate) use block_transfer::undo_page_relocation_in_scope as undo_inbox_page_in_scope;
pub(crate) use page_write_semantic::move_page_in_scope as move_inbox_page_in_scope;
