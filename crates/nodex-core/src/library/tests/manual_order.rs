//! Public Library order lifecycle coverage; only physical rebalance is driven
//! directly through storage to exercise the retained-generation seam.

use super::*;
use nodex_core_contracts::database::{
    DatabaseDataEditUndoRecipe, DatabaseOperationOutcome, DatabasePropertySchema, DatabaseReceipt,
    DatabaseViewNullOrder, DatabaseViewSort, DatabaseViewSortDirection, DatabaseViewSortField,
};
use nodex_core_contracts::library::{
    LibraryFileChange, LibraryNavigationNode, LibraryPageContent, LibraryPagePromotionPolicy,
    LibraryPlacedResourceTarget, LibraryPlacementAnchor, LibraryStructuralEditCommand,
    LibraryStructuralHistoryToken, LibraryStructuralReplacement, LibraryStructuralReplacementBlock,
    LibraryStructuralSelection,
};

const DATABASE: &str = "018f0000-0000-7000-8000-000000009001";
const SOURCE: &str = "018f0000-0000-7000-8000-000000009002";
const VIEW: &str = "018f0000-0000-7000-8000-000000009003";
const PAGE: &str = "018f0000-0000-7000-8000-000000009004";

fn context() -> BoundModuleContext {
    BoundModuleContext {
        project_id: Some(ProjectId("project-1".into())),
        ..super::context()
    }
}

fn fixture() -> (
    nodex_platform::test_support::TempDir,
    SqliteStoreKernel,
    LibraryModule,
    DatabaseModule,
) {
    let directory = tempdir().unwrap();
    let kernel = SqliteStoreKernel::open_test(&directory.path().canonicalize().unwrap()).unwrap();
    kernel.writer().call(|connection| {
        with_immediate_transaction(connection, |transaction| {
            transaction.execute("INSERT INTO profiles(id, created_at, updated_at) VALUES ('profile-1', ?1, ?1)", [NOW])?;
            transaction.execute("INSERT INTO libraries(id, profile_id, created_at, updated_at) VALUES ('library-1', 'profile-1', ?1, ?1)", [NOW])?;
            transaction.execute("INSERT INTO projects(id, library_id, name, created, updated) VALUES ('project-1', 'library-1', 'Order lifecycle', ?1, ?1)", [NOW])?;
            transaction.execute("INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) VALUES (1, 'epoch-1', ?1, ?1)", [NOW])?;
            Ok(())
        })
    }).unwrap();
    let library = LibraryModule::new("profile-1", "library-1", &kernel);
    let database = DatabaseModule::new("profile-1", "library-1", &kernel);
    apply(
        &library,
        "create-database",
        LibraryIntent::CreateDatabase {
            include_status: None,
            database_id: DATABASE.into(),
            data_source_id: SOURCE.into(),
            view_id: VIEW.into(),
            name: "Order lifecycle".into(),
            parent: LibraryWriteParent::Library { before: None },
        },
    );
    (directory, kernel, library, database)
}

fn apply(library: &LibraryModule, operation: &str, intent: LibraryIntent) -> LibraryApplyOutcome {
    library
        .apply(
            &context(),
            ModuleApplyRequest {
                contract_version: LIBRARY_CONTRACT_VERSION,
                operation_id: operation.into(),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent,
            },
        )
        .unwrap_or_else(|error| panic!("{operation}: {error:?}"))
}

fn create_page(library: &LibraryModule, page: &str) {
    apply(
        library,
        &format!("create-page-{}", &page[page.len() - 4..]),
        LibraryIntent::CreatePage {
            page_id: page.into(),
            document_id: format!("document:{page}"),
            title: "Order entry".into(),
            parent: LibraryWriteParent::Library { before: None },
        },
    );
}

fn content(library: &LibraryModule, page: &str) -> LibraryPageContent {
    let result = library
        .read(
            &context(),
            ModuleReadRequest {
                contract_version: LIBRARY_CONTRACT_VERSION,
                read: LibraryRead::PageContent {
                    page_id: page.into(),
                },
            },
        )
        .unwrap();
    let LibraryReadValue::PageContent { value } = result.value else {
        panic!("Page content")
    };
    *value
}

fn document_blocks(kernel: &SqliteStoreKernel, library: &LibraryModule, page: &str) -> Vec<String> {
    let document = content(library, page).document_id;
    kernel
        .readers()
        .read_default(move |connection| {
            let mut statement = connection.prepare(
                "SELECT block_id FROM document_block_index WHERE document_id = ?1 ORDER BY ordinal",
            )?;
            let rows = statement.query_map([document], |row| row.get::<_, String>(0))?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })
        .unwrap()
}

fn target() -> LibraryBlockTransferTarget {
    group_target(SOURCE, VIEW, None)
}

// Physical maintenance is deliberately the only direct post-bootstrap mutation.
fn rebalance(kernel: &SqliteStoreKernel, database: &DatabaseModule) {
    let before = generation(kernel);
    kernel
        .writer()
        .call(|connection| {
            assert_eq!(connection.execute(
            "UPDATE database_view_order_state SET pending_generation = generation_clock + 1,
             generation_clock = generation_clock + 1, phase = 'rebalance', cursor_rank = '',
             cursor_page_id = '', next_ordinal = 0, source_revision = order_revision
             WHERE view_id = ?1 AND phase = 'ready'", [VIEW])?, 1);
            Ok(())
        })
        .unwrap();
    for _ in 0..100 {
        if !database.maintain_view_orders().unwrap() {
            break;
        }
    }
    let after = generation(kernel);
    assert!(after.0 > before.0, "physical generation advances");
    assert_eq!(after.1, before.1, "semantic reset epoch is unchanged");
}

fn generation(kernel: &SqliteStoreKernel) -> (i64, i64) {
    kernel.readers().read_default(|connection| Ok(connection.query_row(
        "SELECT active_generation, semantic_reset_epoch FROM database_view_order_state WHERE view_id = ?1",
        [VIEW], |row| Ok((row.get(0)?, row.get(1)?)),
    )?)).unwrap()
}

fn promotion_round_trip(mode: LibraryBlockTransferMode) {
    let (directory, kernel, library, database) = fixture();
    create_page(&library, PAGE);
    let initial = content(&library, PAGE);
    let document = initial.document_id.clone();
    let lookup = document.clone();
    let root = kernel
        .readers()
        .read_default(move |connection| {
            Ok(connection.query_row(
        "SELECT block_id FROM document_block_index WHERE document_id = ?1 ORDER BY ordinal LIMIT 1",
        [lookup], |row| row.get::<_, String>(0),
    )?)
        })
        .unwrap();
    let bytes = b"shared file bytes";
    let hash = crate::document::sha256(bytes);
    nodex_platform::private_fs::create_dir_all(directory.path().join("assets")).unwrap();
    nodex_platform::private_fs::write(
        directory.path().join("assets").join(format!("{hash}.blob")),
        bytes,
    )
    .unwrap();
    let blob_hash = hash.clone();
    kernel.writer().call(move |connection| {
        connection.execute("INSERT INTO managed_blobs(content_hash, physical_asset_name, byte_length, created_at) VALUES (?1, ?2, ?3, ?4)", params![blob_hash, format!("{blob_hash}.blob"), bytes.len() as i64, NOW])?;
        Ok(())
    }).unwrap();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    library
        .register_prepared_file_blob(
            &context(),
            "epoch-1",
            "create-file",
            "receipt",
            &hash,
            &format!("{hash}.blob"),
            bytes.len() as u64,
            now + 60_000,
        )
        .unwrap();
    apply(
        &library,
        "create-file",
        LibraryIntent::ApplyFileChange {
            change: LibraryFileChange::Create {
                file_id: "shared-file".into(),
                default_name: "before.png".into(),
                mime_type: "image/png".into(),
                prepared_blob_receipt_id: "receipt".into(),
            },
            turn_id: None,
        },
    );
    let root = apply(
        &library,
        "place-image",
        LibraryIntent::ApplyStructuralEdit {
            command: Box::new(LibraryStructuralEditCommand::ReplaceSelection {
                selection: LibraryStructuralSelection {
                    source_document_id: document.clone(),
                    root_block_ids: vec![root],
                    source_head: LibraryDocumentHead {
                        document_id: document.clone(),
                        generation: initial.document_generation,
                        head_seq: initial.document_head_seq,
                    },
                },
                replacement: LibraryStructuralReplacement::Blocks {
                    blocks: vec![
                        LibraryStructuralReplacementBlock {
                            block_type: "image".into(),
                            props: std::collections::BTreeMap::from([(
                                "url".into(),
                                serde_json::json!("nodex://files/shared-file"),
                            )]),
                            content: None,
                            children: Vec::new(),
                        },
                        LibraryStructuralReplacementBlock {
                            block_type: "paragraph".into(),
                            props: Default::default(),
                            content: Some(serde_json::json!([])),
                            children: Vec::new(),
                        },
                    ],
                },
            }),
        },
    )
    .committed
    .value
    .structural_edit
    .unwrap()
    .result_root_block_ids[0]
        .clone();
    let promoted = apply(
        &library,
        "promote",
        LibraryIntent::TransferBlocks {
            intent: LibraryBlockTransferLogicalIntent {
                actor: serde_json::json!({"kind": "test"}),
                mode,
                root_block_ids: vec![root],
                causal_dependencies: document_heads(&kernel, &[&document]),
                source: LibraryBlockTransferSource::Document {
                    document_id: document,
                },
                target: target(),
                promotion_policy: LibraryPagePromotionPolicy::Literal,
            },
        },
    )
    .committed
    .value
    .block_transfer
    .unwrap();
    let promoted_page = promoted.result_root_block_ids[0].clone();
    let before = content(&library, &promoted_page);
    let undone = apply(
        &library,
        "undo-promotion",
        LibraryIntent::UndoBlockTransfer {
            token: promoted.undo_token.unwrap(),
        },
    )
    .committed
    .value
    .block_transfer_undo
    .unwrap();
    apply(
        &library,
        "rename-shared-file",
        LibraryIntent::ApplyFileChange {
            change: LibraryFileChange::Rename {
                file_id: "shared-file".into(),
                expected_revision: 1,
                default_name: "current.png".into(),
            },
            turn_id: None,
        },
    );
    rebalance(&kernel, &database);
    apply(
        &library,
        "redo-promotion",
        LibraryIntent::ReverseStructuralEdit {
            token: undone
                .history
                .expect("promotion supports symmetric history"),
        },
    );
    let after = content(&library, &promoted_page);
    assert_eq!(after.page_id, before.page_id);
    assert_eq!(after.document_id, before.document_id);
    assert_eq!(after.body_markdown, before.body_markdown);
    assert_eq!(after.title, before.title);
    assert!(after.body_markdown.contains("nodex://files/shared-file"));
    let file = library
        .read(
            &context(),
            ModuleReadRequest {
                contract_version: LIBRARY_CONTRACT_VERSION,
                read: LibraryRead::File {
                    file_id: "shared-file".into(),
                },
            },
        )
        .unwrap();
    let LibraryReadValue::File { value: file } = file.value else {
        panic!("shared File")
    };
    assert_eq!(file.default_name, "current.png");
    assert_eq!(file.revision, 2);
}

#[test]
fn copied_promotion_redo_survives_physical_order_rebalance() {
    promotion_round_trip(LibraryBlockTransferMode::Copy);
}

#[test]
fn moved_promotion_redo_survives_physical_order_rebalance() {
    promotion_round_trip(LibraryBlockTransferMode::Move);
}

fn ordered_pages(database: &DatabaseModule) -> Vec<String> {
    ordered_pages_in(database, VIEW)
}

fn ordered_pages_in(database: &DatabaseModule, view: &str) -> Vec<String> {
    view_rows(database, view)
        .into_iter()
        .map(|row| row.page_id)
        .collect()
}

fn view_rows(
    database: &DatabaseModule,
    view: &str,
) -> Vec<nodex_core_contracts::database::DatabaseRowSummary> {
    let result = database
        .read(
            &context(),
            ModuleReadRequest {
                contract_version: DATABASE_CONTRACT_VERSION,
                read: DatabaseRead::ViewWindow {
                    search_query: None,
                    target: DatabaseViewReadTarget::View {
                        view_id: view.into(),
                    },
                    window: Default::default(),
                    group_scope: None,
                },
            },
        )
        .unwrap();
    let DatabaseReadValue::ViewWindow { value } = result.value else {
        panic!("View window")
    };
    value.rows.items
}

#[test]
fn whole_database_clipboard_copy_preserves_explicit_and_implicit_order() {
    use nodex_core_contracts::database::DatabasePagePosition;
    use nodex_core_contracts::library::LibraryStructuralTarget;
    const HOST: &str = "018f0000-0000-7000-8000-000000009020";
    const TARGET_PAGE: &str = "018f0000-0000-7000-8000-000000009021";
    const NESTED_DB: &str = "018f0000-0000-7000-8000-000000009022";
    const NESTED_SOURCE: &str = "018f0000-0000-7000-8000-000000009023";
    const INITIAL_VIEW: &str = "018f0000-0000-7000-8000-000000009024";
    const MIXED_VIEW: &str = "018f0000-0000-7000-8000-000000009025";
    const ROWS: [&str; 5] = [
        "018f0000-0000-7000-8000-000000009026",
        "018f0000-0000-7000-8000-000000009027",
        "018f0000-0000-7000-8000-000000009028",
        "018f0000-0000-7000-8000-000000009029",
        "018f0000-0000-7000-8000-000000009030",
    ];
    let (_directory, kernel, library, database) = fixture();
    create_page(&library, HOST);
    create_page(&library, TARGET_PAGE);
    let host = content(&library, HOST);
    apply(
        &library,
        "create-embedded-database",
        LibraryIntent::CreateDatabase {
            include_status: None,
            database_id: NESTED_DB.into(),
            data_source_id: NESTED_SOURCE.into(),
            view_id: INITIAL_VIEW.into(),
            name: "Complete ordered Database".into(),
            parent: LibraryWriteParent::Page {
                page_id: HOST.into(),
                expected_document_generation: host.document_generation,
                expected_document_head_seq: host.document_head_seq,
                before: None,
                insertion: None,
            },
        },
    );
    let populate = |pages: &[&str]| {
        for page in pages {
            create_page(&library, page);
            apply(
                &library,
                &format!("populate-embedded-database-{}", &page[page.len() - 4..]),
                LibraryIntent::TransferBlocks {
                    intent: LibraryBlockTransferLogicalIntent {
                        actor: serde_json::json!({"kind": "test"}),
                        mode: LibraryBlockTransferMode::Move,
                        root_block_ids: vec![(*page).into()],
                        causal_dependencies: Vec::new(),
                        source: LibraryBlockTransferSource::Library {
                            library_id: "library-1".into(),
                        },
                        target: LibraryBlockTransferTarget::DataSource {
                            data_source_id: NESTED_SOURCE.into(),
                            placement: Box::new(LibraryBlockTransferDataSourcePlacement::Direct {
                                view_id: INITIAL_VIEW.into(),
                                preferences_override: Default::default(),
                                group_key: None,
                                before_page_id: None,
                                sorted_property_values: Vec::new(),
                            }),
                        },
                        promotion_policy: LibraryPagePromotionPolicy::Literal,
                    },
                },
            );
        }
    };
    populate(&ROWS[..3]);
    database
        .apply(
            &super::context(),
            ModuleApplyRequest {
                contract_version: DATABASE_CONTRACT_VERSION,
                operation_id: "create-implicit-view".into(),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent: vec![DatabaseIntent::DuplicateView {
                    database_id: NESTED_DB.into(),
                    source_view_id: INITIAL_VIEW.into(),
                    expected_revision: 1,
                    new_view_id: MIXED_VIEW.into(),
                }],
            },
        )
        .unwrap();
    for _ in 0..100 {
        if !database.maintain_view_orders().unwrap() {
            break;
        }
    }
    let implicit = ordered_pages_in(&database, MIXED_VIEW);
    assert_eq!(implicit.len(), 3);
    database
        .apply(
            &context(),
            ModuleApplyRequest {
                contract_version: DATABASE_CONTRACT_VERSION,
                operation_id: "make-one-position-explicit".into(),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent: vec![DatabaseIntent::PositionPages {
                    view_id: MIXED_VIEW.into(),
                    pages: vec![DatabasePagePosition {
                        page_id: implicit[2].clone(),
                        expected_position_revision: 0,
                    }],
                    before_page_id: Some(implicit[0].clone()),
                }],
            },
        )
        .unwrap();
    // Positioning freezes the prior default run. Later arrivals stay implicit
    // in this View because the transfer explicitly positions only INITIAL_VIEW.
    populate(&ROWS[3..]);
    let expected = vec![
        implicit[2].clone(),
        implicit[0].clone(),
        implicit[1].clone(),
        ROWS[3].into(),
        ROWS[4].into(),
    ];
    assert_eq!(ordered_pages_in(&database, MIXED_VIEW), expected);
    let rows = view_rows(&database, MIXED_VIEW);
    assert_eq!(
        rows.iter()
            .filter(|row| row.position_revision.is_some())
            .count(),
        3
    );
    assert_eq!(
        rows.iter()
            .filter(|row| row.position_revision.is_none())
            .count(),
        2
    );
    let host = content(&library, HOST);
    let captured = apply(
        &library,
        "capture-complete-database",
        LibraryIntent::ApplyStructuralEdit {
            command: Box::new(LibraryStructuralEditCommand::CaptureClipboard {
                file_export_candidates: None,
                selection: LibraryStructuralSelection {
                    source_document_id: host.document_id.clone(),
                    root_block_ids: vec![NESTED_DB.into()],
                    source_head: LibraryDocumentHead {
                        document_id: host.document_id,
                        generation: host.document_generation,
                        head_seq: host.document_head_seq,
                    },
                },
            }),
        },
    )
    .committed
    .value
    .structural_edit
    .unwrap();
    let target = content(&library, TARGET_PAGE);
    let pasted = apply(
        &library,
        "paste-complete-database",
        LibraryIntent::ApplyStructuralEdit {
            command: Box::new(LibraryStructuralEditCommand::PasteClipboard {
                bundle: captured.clipboard.unwrap(),
                target: LibraryStructuralTarget {
                    target_document_id: target.document_id.clone(),
                    parent_block_id: None,
                    before_block_id: None,
                    target_head: LibraryDocumentHead {
                        document_id: target.document_id,
                        generation: target.document_generation,
                        head_seq: target.document_head_seq,
                    },
                },
            }),
        },
    )
    .committed
    .value
    .structural_edit
    .unwrap();
    let copied_database = pasted.copied_block_ids[NESTED_DB].clone();
    let source_view = database
        .read(
            &context(),
            ModuleReadRequest {
                contract_version: DATABASE_CONTRACT_VERSION,
                read: DatabaseRead::View {
                    view_id: MIXED_VIEW.into(),
                },
            },
        )
        .unwrap();
    let DatabaseReadValue::View { value: source_view } = source_view.value else {
        panic!("source View")
    };
    let copied_views = database
        .read(
            &context(),
            ModuleReadRequest {
                contract_version: DATABASE_CONTRACT_VERSION,
                read: DatabaseRead::ViewDescriptorWindow {
                    database_id: copied_database.clone(),
                    window: Default::default(),
                },
            },
        )
        .unwrap();
    let DatabaseReadValue::ViewDescriptorWindow { views } = copied_views.value else {
        panic!("copied Views")
    };
    assert_eq!(views.items.len(), 2);
    let copied_view = &views
        .items
        .iter()
        .find(|view| view.name == source_view.name)
        .unwrap()
        .view_id;
    let copied_order = expected
        .iter()
        .map(|page| pasted.copied_block_ids[page].clone())
        .collect::<Vec<_>>();
    assert_eq!(ordered_pages_in(&database, copied_view), copied_order);
    assert_eq!(ordered_pages_in(&database, MIXED_VIEW), expected);

    let rebalanced_view = copied_view.to_owned();
    let before_generation = kernel.writer().call(move |connection| {
        let before: (i64, i64) = connection.query_row(
            "SELECT active_generation, semantic_reset_epoch FROM database_view_order_state WHERE view_id = ?1",
            [&rebalanced_view], |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!(connection.execute(
            "UPDATE database_view_order_state SET pending_generation = generation_clock + 1,
             generation_clock = generation_clock + 1, phase = 'rebalance', cursor_rank = '',
             cursor_page_id = '', next_ordinal = 0, source_revision = order_revision
             WHERE view_id = ?1 AND phase = 'ready'", [&rebalanced_view])?, 1);
        Ok(before)
    }).unwrap();
    for _ in 0..100 {
        if !database.maintain_view_orders().unwrap() {
            break;
        }
    }
    let rebalanced_view = copied_view.to_owned();
    let after_generation = kernel.readers().read_default(move |connection| {
        Ok(connection.query_row(
            "SELECT active_generation, semantic_reset_epoch FROM database_view_order_state WHERE view_id = ?1",
            [&rebalanced_view], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
        )?)
    }).unwrap();
    assert!(after_generation.0 > before_generation.0);
    assert_eq!(after_generation.1, before_generation.1);
    let undone = apply(
        &library,
        "undo-rebalanced-database-paste",
        LibraryIntent::ReverseStructuralEdit {
            token: pasted.history.clone().expect("Database paste inverse"),
        },
    )
    .committed
    .value
    .structural_edit
    .unwrap();
    let missing = library
        .read(
            &context(),
            ModuleReadRequest {
                contract_version: LIBRARY_CONTRACT_VERSION,
                read: LibraryRead::PageContent {
                    page_id: pasted.copied_block_ids[ROWS[0]].clone(),
                },
            },
        )
        .expect_err("Undo retires the copied Database row");
    assert_eq!(missing.code, CoreErrorCode::NotFound);
    apply(
        &library,
        "redo-rebalanced-database-paste",
        LibraryIntent::ReverseStructuralEdit {
            token: undone.history.expect("Database paste Redo"),
        },
    );
    assert_eq!(ordered_pages_in(&database, copied_view), copied_order);
    assert_eq!(ordered_pages_in(&database, MIXED_VIEW), expected);
    for page in ROWS {
        let copied_page = &pasted.copied_block_ids[page];
        assert_ne!(copied_page, page);
        let original = content(&library, page);
        let copied = content(&library, copied_page);
        assert_ne!(copied.document_id, original.document_id);
        assert_eq!(
            copied.document_id,
            pasted.copied_document_ids[&original.document_id]
        );
        assert_eq!(copied.title, original.title);
        assert_eq!(copied.plain_text, original.plain_text);
    }
}

fn transfer(
    library: &LibraryModule,
    operation: &str,
    mode: LibraryBlockTransferMode,
    roots: &[&str],
    source: LibraryBlockTransferSource,
    target: LibraryBlockTransferTarget,
) -> Option<LibraryStructuralHistoryToken> {
    apply(
        library,
        operation,
        LibraryIntent::TransferBlocks {
            intent: LibraryBlockTransferLogicalIntent {
                actor: serde_json::json!({"kind": "test"}),
                mode,
                root_block_ids: roots.iter().map(|id| (*id).to_owned()).collect(),
                causal_dependencies: Vec::new(),
                source,
                target,
                promotion_policy: LibraryPagePromotionPolicy::Literal,
            },
        },
    )
    .committed
    .value
    .block_transfer
    .unwrap()
    .history
}

fn move_pages(
    library: &LibraryModule,
    operation: &str,
    roots: &[&str],
    source: LibraryBlockTransferSource,
    target: LibraryBlockTransferTarget,
) -> Option<LibraryStructuralHistoryToken> {
    transfer(
        library,
        operation,
        LibraryBlockTransferMode::Move,
        roots,
        source,
        target,
    )
}

fn reverse_move(
    library: &LibraryModule,
    operation: &str,
    token: LibraryStructuralHistoryToken,
) -> Result<LibraryStructuralHistoryToken, CoreError> {
    // A Library presentation can replay the original Project gesture.
    let committed = library
        .apply(
            &super::context(),
            ModuleApplyRequest {
                contract_version: LIBRARY_CONTRACT_VERSION,
                operation_id: operation.into(),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent: LibraryIntent::ReverseStructuralEdit { token },
            },
        )?
        .committed;
    Ok(committed
        .value
        .structural_edit
        .unwrap()
        .history
        .expect("opposite move"))
}

fn page_target(page: &str) -> LibraryBlockTransferTarget {
    LibraryBlockTransferTarget::Page {
        page_id: page.into(),
        parent_block_id: None,
        before_block_id: None,
    }
}

fn db_edit(database: &DatabaseModule, operation: &str, intent: DatabaseIntent) -> DatabaseReceipt {
    database
        .apply(
            &context(),
            ModuleApplyRequest {
                contract_version: DATABASE_CONTRACT_VERSION,
                operation_id: operation.into(),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent: vec![intent],
            },
        )
        .unwrap_or_else(|error| panic!("{operation}: {error:?}"))
        .committed
        .receipt
}

fn reversible_edit(
    database: &DatabaseModule,
    operation: &str,
    intent: DatabaseIntent,
) -> DatabaseDataEditUndoRecipe {
    let mut receipt = db_edit(database, operation, intent);
    let Some(DatabaseOperationOutcome::DataEdit {
        undo_recipe: Some(recipe),
        ..
    }) = receipt.operation_outcomes.pop()
    else {
        panic!("{operation}: expected a reversible Database edit");
    };
    *recipe
}

fn duplicate_view(database: &DatabaseModule, database_id: &str, view: &str, duplicate: &str) {
    db_edit(
        database,
        &format!("duplicate-{duplicate}"),
        DatabaseIntent::DuplicateView {
            database_id: database_id.into(),
            source_view_id: view.into(),
            expected_revision: 1,
            new_view_id: duplicate.into(),
        },
    );
    for _ in 0..100 {
        if !database.maintain_view_orders().unwrap() {
            break;
        }
    }
}

fn group_target(source: &str, view: &str, status: Option<&str>) -> LibraryBlockTransferTarget {
    LibraryBlockTransferTarget::DataSource {
        data_source_id: source.into(),
        placement: Box::new(LibraryBlockTransferDataSourcePlacement::Direct {
            view_id: view.into(),
            preferences_override: Default::default(),
            group_key: status.map(|id| Some(id.into())),
            before_page_id: None,
            sorted_property_values: Vec::new(),
        }),
    }
}

#[test]
fn dropped_cards_restore_each_views_order_and_keep_intervening_document_edits() {
    use nodex_core_contracts::database::DatabasePagePosition;
    const A: &str = "018f0000-0000-7000-8000-000000009005";
    const B: &str = "018f0000-0000-7000-8000-000000009006";
    const C: &str = "018f0000-0000-7000-8000-000000009007";
    const D: &str = "018f0000-0000-7000-8000-000000009008";
    const CHILD: &str = "018f0000-0000-7000-8000-000000009009";
    const OTHER_VIEW: &str = "018f0000-0000-7000-8000-000000008990";
    const NEW_VIEW: &str = "018f0000-0000-7000-8000-000000009010";
    let (_directory, kernel, library, database) = fixture();
    kernel
        .writer()
        .call(|connection| {
            crate::database::create_page_key_namespace(
                connection,
                "library-1",
                DATABASE,
                Some("DROP"),
                "Order lifecycle",
                NOW,
            )?;
            Ok(())
        })
        .unwrap();
    for id in [PAGE, A, B, C, D, CHILD] {
        create_page(&library, id);
    }
    let top = || LibraryBlockTransferSource::Library {
        library_id: "library-1".into(),
    };
    move_pages(&library, "add-child", &[CHILD], top(), page_target(B)).unwrap();
    move_pages(
        &library,
        "populate",
        &[A, B, C, D],
        top(),
        group_target(SOURCE, VIEW, Some("doing")),
    )
    .unwrap();
    duplicate_view(&database, DATABASE, VIEW, OTHER_VIEW);
    db_edit(
        &database,
        "move-c-first",
        DatabaseIntent::PositionPages {
            view_id: OTHER_VIEW.into(),
            pages: vec![DatabasePagePosition {
                page_id: C.into(),
                expected_position_revision: 0,
            }],
            before_page_id: Some(A.into()),
        },
    );
    let row = || {
        view_rows(&database, VIEW)
            .into_iter()
            .find(|row| row.page_id == B)
            .unwrap()
    };
    db_edit(
        &database,
        "priority",
        DatabaseIntent::EditPropertyValues {
            edits: vec![DatabasePropertyValueMutation {
                expected_membership_revision: Some(row().membership_revision),
                address: DatabasePagePropertyAddress {
                    data_source_id: SOURCE.into(),
                    page_id: B.into(),
                    property_id: "priority".into(),
                },
                edit: DatabasePropertyValueEdit::Replace {
                    expected_value_revision: row().database_value_revisions["priority"],
                    value: DatabasePropertyValueInput::Select {
                        option_id: "p1-high".into(),
                    },
                },
            }],
        },
    );
    let before = row();
    assert_eq!(before.database_values["status"], "doing");
    assert_eq!(before.database_values["priority"], "p1-high");
    assert_eq!(before.page_key.as_deref(), Some("DROP-2"));
    let check_cards = || {
        assert_eq!(ordered_pages(&database), [A, B, C, D]);
        assert_eq!(ordered_pages_in(&database, OTHER_VIEW), [C, A, B, D]);
        let after = row();
        assert_eq!(after.membership_id, before.membership_id);
        assert_eq!(after.document_id, before.document_id);
        assert_eq!(after.page_key, before.page_key);
        assert_eq!(after.task_parent_page_id, before.task_parent_page_id);
        assert_eq!(
            after.database_values["status"],
            before.database_values["status"]
        );
        assert_eq!(
            after.database_values["priority"],
            before.database_values["priority"]
        );
        assert_eq!(after.effective_group_key, before.effective_group_key);
    };
    check_cards();
    let blocks = |page: &str| document_blocks(&kernel, &library, page);
    let first = blocks(PAGE)[0].clone();
    let undo = move_pages(
        &library,
        "drop-cards",
        &[C, B],
        LibraryBlockTransferSource::DataSource {
            data_source_id: SOURCE.into(),
        },
        LibraryBlockTransferTarget::Document {
            document_id: content(&library, PAGE).document_id,
            parent_block_id: None,
            before_block_id: Some(first.clone()),
        },
    )
    .unwrap();
    assert_eq!(blocks(PAGE), [C, B, &first]);
    assert_eq!(ordered_pages(&database), [A, D]);
    let documents = OwnedDocumentModule::new("profile-1", "library-1", &kernel);
    let edit = |page: &str, paragraph: &str| {
        let current = content(&library, page);
        documents.apply(&context(), ModuleApplyRequest {
            contract_version: OWNED_DOCUMENT_CONTRACT_VERSION,
            operation_id: format!("edit-{page}"),
            store_epoch: StoreEpoch("epoch-1".into()),
            intent: OwnedDocumentIntent::ApplyOperationBatch {
                document_id: current.document_id, generation: current.document_generation,
                expected_head_seq: current.document_head_seq,
                operations: vec![
                    ContractDocumentBlockOperation::SetTitle { title: "Edited title".into() },
                    ContractDocumentBlockOperation::InsertBlock {
                        block: serde_json::json!({"id":paragraph,"type":"paragraph","props":{},
                            "content":[{"type":"text","text":"Keep this","styles":{}}],"children":[]}),
                        parent_block_id: None, before_block_id: None,
                    },
                ],
                actor: serde_json::json!({"kind":"test"}),
            },
        }).unwrap();
    };
    let tail = "018f0000-0000-7000-8000-000000009011";
    edit(PAGE, tail);
    edit(B, "018f0000-0000-7000-8000-000000009012");
    let edited_card = content(&library, B);
    assert!(blocks(B).iter().any(|id| id == CHILD));
    rebalance(&kernel, &database);
    let redo = reverse_move(&library, "undo-drop", undo.clone()).unwrap();
    assert_eq!(blocks(PAGE), [&first, tail]);
    check_cards();
    assert_eq!(
        reverse_move(&library, "consumed-drop", undo)
            .unwrap_err()
            .code,
        CoreErrorCode::RevisionConflict
    );
    let undo = reverse_move(&library, "redo-drop", redo).unwrap();
    assert_eq!(blocks(PAGE), [C, B, &first, tail]);
    assert_eq!(ordered_pages(&database), [A, D]);
    let redo = reverse_move(&library, "undo-again", undo).unwrap();
    assert_eq!(blocks(PAGE), [&first, tail]);
    check_cards();
    let restored = content(&library, B);
    assert_eq!(restored.title, "Edited title");
    assert_eq!(restored.body_markdown, edited_card.body_markdown);
    assert!(blocks(B).iter().any(|id| id == CHILD));

    let undo = reverse_move(&library, "redo-before-view-edits", redo).unwrap();
    duplicate_view(&database, DATABASE, VIEW, NEW_VIEW);
    let DatabaseReadValue::View { value: view } = database
        .read(
            &context(),
            ModuleReadRequest {
                contract_version: DATABASE_CONTRACT_VERSION,
                read: DatabaseRead::View {
                    view_id: VIEW.into(),
                },
            },
        )
        .unwrap()
        .value
    else {
        panic!("source View")
    };
    let mut definition = view.definition;
    definition.rules.sorts = vec![DatabaseViewSort {
        field: DatabaseViewSortField::Title,
        direction: DatabaseViewSortDirection::Desc,
        nulls: DatabaseViewNullOrder::Last,
    }];
    db_edit(
        &database,
        "rename-and-sort",
        DatabaseIntent::PutView {
            database_id: DATABASE.into(),
            data_source_id: SOURCE.into(),
            view_id: VIEW.into(),
            expected_revision: view.revision,
            name: "By title".into(),
            layout: view.layout,
            definition,
            is_default: true,
            before_view_id: None,
        },
    );
    db_edit(
        &database,
        "new-property",
        DatabaseIntent::PutProperty {
            data_source_id: SOURCE.into(),
            property_id: "p_notes000".into(),
            expected_data_source_revision: 1,
            expected_property_revision: 0,
            name: "Notes".into(),
            schema: DatabasePropertySchema::Text,
            before_property_id: None,
        },
    );
    db_edit(
        &database,
        "new-tag",
        DatabaseIntent::PutOption {
            data_source_id: SOURCE.into(),
            property_id: "tags".into(),
            option_id: "o_topic000".into(),
            name: "Review".into(),
            color: None,
            expected_property_revision: 1,
        },
    );
    db_edit(
        &database,
        "remove-view",
        DatabaseIntent::DeleteView {
            database_id: DATABASE.into(),
            view_id: OTHER_VIEW.into(),
            expected_revision: 1,
        },
    );
    reverse_move(&library, "restore-after-view-edits", undo).unwrap();
    assert_eq!(blocks(PAGE), [&first, tail]);
    assert_eq!(row().database_values["priority"], "p1-high");
    assert_eq!(ordered_pages_in(&database, NEW_VIEW), [A, B, C, D]);
    assert_eq!(ordered_pages(&database).last().map(String::as_str), Some(B));
}

#[test]
fn stacked_page_moves_replay_in_order_and_check_only_the_values_being_restored() {
    const A: &str = "018f0000-0000-7000-8000-000000009005";
    const B: &str = "018f0000-0000-7000-8000-000000009006";
    let (_directory, _kernel, library, database) = fixture();
    for id in [PAGE, A, B] {
        create_page(&library, id);
    }
    let top = || LibraryBlockTransferSource::Library {
        library_id: "library-1".into(),
    };
    let rows = || LibraryBlockTransferSource::DataSource {
        data_source_id: SOURCE.into(),
    };
    let children = || LibraryBlockTransferSource::Page {
        page_id: PAGE.into(),
    };
    let root = || LibraryBlockTransferTarget::Library {
        library_id: "library-1".into(),
        before_block_id: None,
    };
    move_pages(&library, "populate", &[A, B], top(), target()).unwrap();
    let undo_drop = move_pages(&library, "drop", &[A, B], rows(), page_target(PAGE)).unwrap();
    let dropped = content(&library, PAGE).body_markdown;
    let undo_out = move_pages(&library, "move-out", &[B], children(), root()).unwrap();
    let after = library_root_ids(&library);
    let redo_out = reverse_move(&library, "undo-out", undo_out).unwrap();
    assert_eq!(content(&library, PAGE).body_markdown, dropped);
    let redo_drop = reverse_move(&library, "undo-drop", undo_drop).unwrap();
    assert_eq!(ordered_pages(&database), [A, B]);
    let undo_drop = reverse_move(&library, "redo-drop", redo_drop).unwrap();
    assert_eq!(content(&library, PAGE).body_markdown, dropped);
    let undo_out = reverse_move(&library, "redo-out", redo_out).unwrap();
    assert_eq!(library_root_ids(&library), after);
    assert!(ordered_pages(&database).is_empty());
    let error = reverse_move(&library, "wrong-parent", undo_drop.clone()).unwrap_err();
    assert_eq!(error.code, CoreErrorCode::RevisionConflict);
    assert!(!error.retryable);
    reverse_move(&library, "undo-out-again", undo_out).unwrap();

    // A separate move changes B's retained Status and puts it back in the same Page.
    move_pages(
        &library,
        "change-status",
        &[B],
        children(),
        group_target(SOURCE, VIEW, Some("doing")),
    )
    .unwrap();
    assert_eq!(
        view_rows(&database, VIEW)[0].database_values["status"],
        "doing"
    );
    move_pages(&library, "return-child", &[B], rows(), page_target(PAGE)).unwrap();
    let before = content(&library, PAGE);
    assert_eq!(before.body_markdown, dropped);
    let error = reverse_move(&library, "reject-changed-value", undo_drop).unwrap_err();
    assert_eq!(error.code, CoreErrorCode::RevisionConflict);
    assert!(!error.retryable);
    assert_eq!(
        content(&library, PAGE).document_head_seq,
        before.document_head_seq
    );
    assert!(ordered_pages(&database).is_empty());
}

#[test]
fn reversing_moves_keeps_each_database_group_and_refuses_a_partial_return() {
    use nodex_core_contracts::database::DatabaseTaskParentPage;
    const SECOND: &str = "018f0000-0000-7000-8000-000000009005";
    const OTHER_SOURCE: &str = "018f0000-0000-7000-8000-000000009006";
    const OTHER_VIEW: &str = "018f0000-0000-7000-8000-000000009007";
    const OTHER_DATABASE: &str = "018f0000-0000-7000-8000-000000009008";
    const EXTRA_VIEW: &str = "018f0000-0000-7000-8000-000000009009";
    let (_directory, _kernel, library, database) = fixture();
    apply(
        &library,
        "second-board",
        LibraryIntent::CreateDatabase {
            include_status: Some(true),
            database_id: OTHER_DATABASE.into(),
            data_source_id: OTHER_SOURCE.into(),
            view_id: OTHER_VIEW.into(),
            name: "Backlog".into(),
            parent: LibraryWriteParent::Library { before: None },
        },
    );
    duplicate_view(&database, OTHER_DATABASE, OTHER_VIEW, EXTRA_VIEW);
    create_page(&library, PAGE);
    create_page(&library, SECOND);
    let before = library_root_ids(&library);
    let undo = move_pages(
        &library,
        "populate",
        &[PAGE, SECOND],
        LibraryBlockTransferSource::Library {
            library_id: "library-1".into(),
        },
        group_target(SOURCE, VIEW, Some("doing")),
    )
    .unwrap();
    let redo = reverse_move(&library, "return-to-library", undo).unwrap();
    assert_eq!(library_root_ids(&library), before);
    reverse_move(&library, "back-to-source", redo).unwrap();
    let snapshot = || {
        [VIEW, OTHER_VIEW, EXTRA_VIEW].map(|id| {
            view_rows(&database, id)
                .into_iter()
                .map(|row| {
                    (
                        row.page_id,
                        row.effective_group_key,
                        row.database_values["status"].clone(),
                        row.database_values["priority"].clone(),
                    )
                })
                .collect::<Vec<_>>()
        })
    };
    let initial = snapshot();
    assert_eq!(ordered_pages(&database), [PAGE, SECOND]);
    assert_eq!(
        view_rows(&database, VIEW)[0].database_values["status"],
        "doing"
    );
    let undo = move_pages(
        &library,
        "transfer",
        &[SECOND, PAGE],
        LibraryBlockTransferSource::DataSource {
            data_source_id: SOURCE.into(),
        },
        group_target(OTHER_SOURCE, OTHER_VIEW, Some("plan")),
    )
    .unwrap();
    let moved = snapshot();
    let rows = view_rows(&database, OTHER_VIEW);
    assert_eq!(ordered_pages_in(&database, OTHER_VIEW), [SECOND, PAGE]);
    assert_eq!(ordered_pages_in(&database, EXTRA_VIEW), [PAGE, SECOND]);
    assert_eq!(rows[0].database_values["status"], "plan");
    let status = reversible_edit(
        &database,
        "change-status",
        DatabaseIntent::EditPropertyValues {
            edits: rows
                .iter()
                .map(|row| DatabasePropertyValueMutation {
                    expected_membership_revision: Some(row.membership_revision),
                    address: DatabasePagePropertyAddress {
                        data_source_id: OTHER_SOURCE.into(),
                        page_id: row.page_id.clone(),
                        property_id: "status".into(),
                    },
                    edit: DatabasePropertyValueEdit::Replace {
                        expected_value_revision: row.database_value_revisions["status"],
                        value: DatabasePropertyValueInput::Select {
                            option_id: "triage".into(),
                        },
                    },
                })
                .collect(),
        },
    );
    let reorder = reversible_edit(
        &database,
        "reorder",
        DatabaseIntent::PositionPage {
            view_id: OTHER_VIEW.into(),
            page_id: PAGE.into(),
            before_page_id: Some(SECOND.into()),
            expected_position_revision: rows[1].position_revision.unwrap_or(0),
        },
    );
    let edited = snapshot();
    assert_eq!(ordered_pages_in(&database, OTHER_VIEW), [PAGE, SECOND]);
    assert_eq!(
        view_rows(&database, OTHER_VIEW)[0].database_values["status"],
        "triage"
    );
    let reverse = |operation, recipe| {
        reversible_edit(
            &database,
            operation,
            DatabaseIntent::ReverseDataEdit { recipe },
        )
    };
    let redo_order = reverse("undo-reorder", reorder);
    let redo_status = reverse("undo-status", status);
    assert_eq!(snapshot(), moved);
    let redo = reverse_move(&library, "undo-transfer", undo).unwrap();
    assert_eq!(snapshot(), initial);
    let undo = reverse_move(&library, "redo-transfer", redo).unwrap();
    assert_eq!(snapshot(), moved);
    reverse("redo-status", redo_status);
    reverse("redo-reorder", redo_order);
    assert_eq!(snapshot(), edited);

    // A return trip also preserves edits in the destination that were never undone.
    let redo = reverse_move(&library, "leave-edited-board", undo).unwrap();
    assert_eq!(snapshot(), initial);
    let undo = reverse_move(&library, "restore-edited-board", redo).unwrap();
    assert_eq!(snapshot(), edited);
    let rows = view_rows(&database, OTHER_VIEW);
    db_edit(
        &database,
        "make-parent",
        DatabaseIntent::SetTaskParent {
            data_source_id: OTHER_SOURCE.into(),
            pages: vec![DatabaseTaskParentPage {
                page_id: PAGE.into(),
                expected_value_revision: rows[0].task_parent_value_revision,
            }],
            parent_page_id: Some(SECOND.into()),
            before_page_id: None,
        },
    );
    assert_eq!(
        reverse_move(&library, "conflicting-hierarchy", undo)
            .unwrap_err()
            .code,
        CoreErrorCode::RevisionConflict
    );
    assert!(ordered_pages(&database).is_empty());
    assert!(
        move_pages(
            &library,
            "would-detach-child",
            &[SECOND],
            LibraryBlockTransferSource::DataSource {
                data_source_id: OTHER_SOURCE.into()
            },
            LibraryBlockTransferTarget::Library {
                library_id: "library-1".into(),
                before_block_id: None
            }
        )
        .is_none()
    );
}

#[test]
fn moving_subpages_replays_separate_runs_and_release_ends_the_return_trip() {
    const DEST: &str = "018f0000-0000-7000-8000-000000009005";
    const FIRST: &str = "018f0000-0000-7000-8000-000000009006";
    const GAP: &str = "018f0000-0000-7000-8000-000000009007";
    const LAST: &str = "018f0000-0000-7000-8000-000000009008";
    let (_directory, _kernel, library, _database) = fixture();
    for page in [PAGE, DEST, FIRST, GAP, LAST] {
        create_page(&library, page);
    }
    move_pages(
        &library,
        "put-children",
        &[FIRST, GAP, LAST],
        LibraryBlockTransferSource::Library {
            library_id: "library-1".into(),
        },
        page_target(PAGE),
    )
    .unwrap();
    let bodies = || [PAGE, DEST].map(|id| content(&library, id).body_markdown);
    let before = bodies();
    let undo = move_pages(
        &library,
        "move-children",
        &[LAST, FIRST],
        LibraryBlockTransferSource::Page {
            page_id: PAGE.into(),
        },
        page_target(DEST),
    )
    .unwrap();
    let after = bodies();
    assert_ne!(after, before);
    let redo = reverse_move(&library, "undo-children", undo).unwrap();
    assert_eq!(bodies(), before);
    let undo = reverse_move(&library, "redo-children", redo).unwrap();
    assert_eq!(bodies(), after);
    apply(
        &library,
        "release-children",
        LibraryIntent::ApplyStructuralEdit {
            command: Box::new(LibraryStructuralEditCommand::ReleaseHistory {
                tokens: vec![undo.clone()],
            }),
        },
    );
    assert_eq!(
        reverse_move(&library, "released-children", undo)
            .unwrap_err()
            .code,
        CoreErrorCode::RevisionConflict
    );
    assert_eq!(bodies(), after);
}

#[test]
fn an_identical_move_or_copy_can_be_made_again() {
    const DEST: &str = "018f0000-0000-7000-8000-000000009005";
    const CARD: &str = "018f0000-0000-7000-8000-000000009006";
    const TEXT: &str = "018f0000-0000-7000-8000-000000009007";
    let (_directory, kernel, library, database) = fixture();
    for page in [PAGE, DEST, CARD] {
        create_page(&library, page);
    }
    let inside = |page: &str| LibraryBlockTransferSource::Page {
        page_id: page.into(),
    };
    let board = || LibraryBlockTransferSource::DataSource {
        data_source_id: SOURCE.into(),
    };
    move_pages(
        &library,
        "populate",
        &[CARD],
        LibraryBlockTransferSource::Library {
            library_id: "library-1".into(),
        },
        target(),
    )
    .unwrap();
    for round in ["first", "second"] {
        let undo = move_pages(
            &library,
            &format!("{round}-drop"),
            &[CARD],
            board(),
            page_target(PAGE),
        )
        .unwrap();
        assert!(ordered_pages(&database).is_empty(), "{round}");
        reverse_move(&library, &format!("{round}-undo"), undo).unwrap();
        assert_eq!(ordered_pages(&database), [CARD], "{round}");
    }

    let current = content(&library, PAGE);
    OwnedDocumentModule::new("profile-1", "library-1", &kernel)
        .apply(
            &context(),
            ModuleApplyRequest {
                contract_version: OWNED_DOCUMENT_CONTRACT_VERSION,
                operation_id: "write-text".into(),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent: OwnedDocumentIntent::ApplyOperationBatch {
                    document_id: current.document_id,
                    generation: current.document_generation,
                    expected_head_seq: current.document_head_seq,
                    operations: vec![ContractDocumentBlockOperation::InsertBlock {
                        block: serde_json::json!({"id":TEXT,"type":"paragraph","props":{},
                            "content":[{"type":"text","text":"Moved text","styles":{}}],
                            "children":[]}),
                        parent_block_id: None,
                        before_block_id: None,
                    }],
                    actor: serde_json::json!({"kind":"test"}),
                },
            },
        )
        .unwrap();
    let texts = |page: &str| {
        content(&library, page)
            .body_markdown
            .matches("Moved text")
            .count()
    };
    for round in ["first", "second"] {
        move_pages(
            &library,
            &format!("{round}-text-away"),
            &[TEXT],
            inside(PAGE),
            page_target(DEST),
        );
        assert_eq!((texts(PAGE), texts(DEST)), (0, 1), "{round}");
        move_pages(
            &library,
            &format!("{round}-text-back"),
            &[TEXT],
            inside(DEST),
            page_target(PAGE),
        );
        assert_eq!((texts(PAGE), texts(DEST)), (1, 0), "{round}");
    }
    let before = document_blocks(&kernel, &library, PAGE).len();
    for (round, copies) in [("first", 1), ("second", 2)] {
        for (kind, root, source) in [("text", TEXT, inside(PAGE)), ("card", CARD, board())] {
            transfer(
                &library,
                &format!("{round}-{kind}-copy"),
                LibraryBlockTransferMode::Copy,
                &[root],
                source,
                page_target(PAGE),
            );
        }
        let after = document_blocks(&kernel, &library, PAGE).len();
        assert_eq!(after, before + 2 * copies, "{round}");
    }
}

#[test]
fn lost_view_neighbors_roll_back_every_row_and_the_document() {
    const LEFT: &str = "018f0000-0000-7000-8000-000000009009";
    const A: &str = "018f0000-0000-7000-8000-000000009005";
    const B: &str = "018f0000-0000-7000-8000-000000009006";
    const C: &str = "018f0000-0000-7000-8000-000000009007";
    const D: &str = "018f0000-0000-7000-8000-000000009008";
    let (_directory, _kernel, library, database) = fixture();
    for id in [PAGE, LEFT, A, B, C, D] {
        create_page(&library, id);
    }
    let top = || LibraryBlockTransferSource::Library {
        library_id: "library-1".into(),
    };
    let rows = || LibraryBlockTransferSource::DataSource {
        data_source_id: SOURCE.into(),
    };
    move_pages(&library, "populate", &[LEFT, A, B, C, D], top(), target()).unwrap();
    let undo = move_pages(&library, "drop", &[A, C], rows(), page_target(PAGE)).unwrap();
    // A can be restored before B. C first loses D and can still follow B.
    move_pages(
        &library,
        "remove-d",
        &[D],
        rows(),
        LibraryBlockTransferTarget::Library {
            library_id: "library-1".into(),
            before_block_id: None,
        },
    )
    .unwrap();
    let redo = reverse_move(&library, "restore-with-one-neighbor", undo).unwrap();
    assert_eq!(ordered_pages(&database), [LEFT, A, B, C]);
    let undo = reverse_move(&library, "drop-again", redo).unwrap();
    // A can still follow LEFT. C loses its only remaining neighbor, B.
    move_pages(
        &library,
        "remove-b",
        &[B],
        rows(),
        LibraryBlockTransferTarget::Library {
            library_id: "library-1".into(),
            before_block_id: None,
        },
    )
    .unwrap();
    let before = content(&library, PAGE);
    let error = reverse_move(&library, "lost-neighbor", undo).unwrap_err();
    assert_eq!(error.code, CoreErrorCode::RevisionConflict);
    assert!(!error.retryable);
    assert_eq!(ordered_pages(&database), [LEFT]);
    assert_eq!(
        content(&library, PAGE).document_head_seq,
        before.document_head_seq
    );
    assert_eq!(content(&library, PAGE).body_markdown, before.body_markdown);
}

#[test]
fn relocated_page_undo_restores_logical_neighbors_after_rebalance() {
    const MIDDLE: &str = "018f0000-0000-7000-8000-000000009005";
    const LAST: &str = "018f0000-0000-7000-8000-000000009006";
    let (_directory, kernel, library, database) = fixture();
    for page in [PAGE, MIDDLE, LAST] {
        create_page(&library, page);
    }
    move_pages(
        &library,
        "place-pages",
        &[PAGE, MIDDLE, LAST],
        LibraryBlockTransferSource::Library {
            library_id: "library-1".into(),
        },
        target(),
    )
    .unwrap();
    assert_eq!(ordered_pages(&database), [PAGE, MIDDLE, LAST]);
    let before = content(&library, MIDDLE);
    let moved = apply(
        &library,
        "move-middle-to-library",
        LibraryIntent::MovePage {
            page_id: MIDDLE.into(),
            destination: LibraryPageWriteDestination::Library { at: None },
            expected_etag: Some(prepare_page_move_etag(&library, &context(), MIDDLE)),
        },
    )
    .committed
    .value
    .block_transfer
    .unwrap();
    assert_eq!(ordered_pages(&database), [PAGE, LAST]);
    rebalance(&kernel, &database);
    apply(
        &library,
        "undo-middle-relocation",
        LibraryIntent::UndoPageRelocation {
            token: moved.undo_token.unwrap(),
        },
    );
    assert_eq!(ordered_pages(&database), [PAGE, MIDDLE, LAST]);
    let after = content(&library, MIDDLE);
    assert_eq!(after.document_id, before.document_id);
    assert_eq!(after.body_markdown, before.body_markdown);
}

fn library_roots(library: &LibraryModule) -> Vec<(String, i64)> {
    let result = library
        .read(
            &context(),
            ModuleReadRequest {
                contract_version: LIBRARY_CONTRACT_VERSION,
                read: LibraryRead::Children {
                    parent: LibraryNavigationParent::Library,
                    cursor: None,
                    limit: Some(20),
                    force_include_target: None,
                },
            },
        )
        .unwrap();
    let LibraryReadValue::Children { items, .. } = result.value else {
        panic!("Library children")
    };
    items
        .into_iter()
        .map(|node| match node {
            LibraryNavigationNode::Page {
                page_id,
                parent_revision,
                ..
            } => (page_id, parent_revision),
            LibraryNavigationNode::Database {
                database_id,
                location_revision,
                ..
            } => (database_id, location_revision),
            other => panic!("unexpected Library root {other:?}"),
        })
        .collect()
}

fn library_root_ids(library: &LibraryModule) -> Vec<String> {
    library_roots(library)
        .into_iter()
        .map(|(id, _)| id)
        .collect()
}

#[test]
fn created_roots_enter_first_while_placed_roots_keep_their_named_position() {
    const NEWER: &str = "018f0000-0000-7000-8000-000000009005";
    const ANCHORED: &str = "018f0000-0000-7000-8000-000000009006";
    let (_directory, _kernel, library, _database) = fixture();
    create_page(&library, PAGE);
    create_page(&library, NEWER);
    assert_eq!(library_root_ids(&library), [NEWER, PAGE, DATABASE]);

    let page_revision = library_roots(&library)
        .into_iter()
        .find_map(|(id, revision)| (id == PAGE).then_some(revision))
        .unwrap();
    apply(
        &library,
        "create-anchored-page",
        LibraryIntent::CreatePage {
            page_id: ANCHORED.into(),
            document_id: format!("document:{ANCHORED}"),
            title: "Anchored entry".into(),
            parent: LibraryWriteParent::Library {
                before: Some(LibraryPlacementAnchor {
                    block_id: PAGE.into(),
                    expected_location_revision: page_revision,
                }),
            },
        },
    );
    assert_eq!(
        library_root_ids(&library),
        [NEWER, ANCHORED, PAGE, DATABASE]
    );

    // Reordering an existing root without an anchor names the end of the list.
    let newer_revision = library_roots(&library)
        .into_iter()
        .find_map(|(id, revision)| (id == NEWER).then_some(revision))
        .unwrap();
    apply(
        &library,
        "move-newer-to-end",
        LibraryIntent::MoveBlock {
            target: LibraryPlacedResourceTarget::Page {
                page_id: NEWER.into(),
            },
            expected_location_revision: newer_revision,
            parent: LibraryWriteParent::Library { before: None },
        },
    );
    assert_eq!(
        library_root_ids(&library),
        [ANCHORED, PAGE, DATABASE, NEWER]
    );
}
