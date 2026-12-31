use super::*;
use crate::infrastructure::sqlite::with_immediate_transaction;
use crate::infrastructure::store::SqliteStoreKernel;
use crate::library::LibraryModule;
use nodex_core_contracts::library::{LibraryDocumentHead, LibraryIntent, LibraryWriteParent};
use nodex_core_contracts::{
    AdapterKind, BoundEditorHistoryOwner, LIBRARY_CONTRACT_VERSION, LibraryId, ModuleApplyRequest,
    ProfileId, ProjectId, StoreEpoch,
};

const HOST: &str = "018f0000-0000-7000-8000-000000000781";
const HOST_DOCUMENT: &str = "document:storage-host";
const CHILD: &str = "018f0000-0000-7000-8000-000000000782";
const TARGET: &str = "018f0000-0000-7000-8000-000000000783";
const TARGET_DOCUMENT: &str = "document:storage-target";

#[derive(Debug)]
struct StorageBytes {
    active_inverse: i64,
    retained_receipt: i64,
    terminal_payload: i64,
    minimal_evidence: i64,
    page_history_body: i64,
}

fn storage_bytes(connection: &Connection) -> Result<StorageBytes, StoreError> {
    let sum = |sql| connection.query_row(sql, [], |row| row.get::<_, i64>(0));
    Ok(StorageBytes {
        active_inverse: sum(
            "SELECT coalesce(sum(octet_length(payload.payload_chunk)), 0) FROM structural_history_payloads payload JOIN structural_history_recipes recipe USING(recipe_operation_id) WHERE recipe.state = 'available'",
        )?,
        retained_receipt: sum(
            "SELECT coalesce(sum(bytes), 0) FROM (SELECT octet_length(result_json) AS bytes FROM core_module_receipts UNION ALL SELECT octet_length(result_json) FROM detached_module_receipts)",
        )?,
        terminal_payload: sum(
            "SELECT coalesce(sum(octet_length(payload.payload_chunk)), 0) FROM structural_history_payloads payload JOIN structural_history_recipes recipe USING(recipe_operation_id) WHERE recipe.state <> 'available'",
        )?,
        // Encoded semantic evidence bytes, not SQLite page allocation. Capability
        // markers and ledger action descriptors survive detachable body cleanup.
        minimal_evidence: sum(
            "SELECT coalesce(sum(bytes), 0) FROM (
              SELECT octet_length(json_array(recipe_operation_id, library_id, project_id, store_epoch, recipe_hash, payload_ref_json, state, created_at, consumed_at)) AS bytes FROM structural_history_recipes
              UNION ALL SELECT octet_length(json_array(mutation_id, project_id, store_epoch, mutation_kind, actor_json, request_hash, request_json, field_intents_json, outcome, result_json, change_log_seq, recorded_at)) FROM block_mutations)",
        )?,
        page_history_body: sum(
            "SELECT coalesce(sum(octet_length(full_update_blob)), 0) FROM document_versions",
        )?,
    })
}

fn request(id: &str, intent: LibraryIntent) -> ModuleApplyRequest<LibraryIntent> {
    ModuleApplyRequest {
        contract_version: LIBRARY_CONTRACT_VERSION,
        operation_id: id.to_owned(),
        store_epoch: StoreEpoch("epoch-1".to_owned()),
        intent,
    }
}

fn structural(
    id: &str,
    command: LibraryStructuralEditCommand,
) -> ModuleApplyRequest<LibraryIntent> {
    request(
        id,
        LibraryIntent::ApplyStructuralEdit {
            command: Box::new(command),
        },
    )
}

/// A Library whose Host Page contains the Subpage these tests act on.
fn open_store(home: &Path) -> SqliteStoreKernel {
    let kernel = SqliteStoreKernel::open_test(home).expect("Store");
    kernel.writer().call(|connection| {
        with_immediate_transaction(connection, |transaction| {
            transaction.execute_batch("INSERT INTO profiles VALUES ('profile-1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
                INSERT INTO libraries(id,profile_id,created_at,updated_at) VALUES ('library-1', 'profile-1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
                INSERT INTO projects(id, library_id, name, created, updated) VALUES ('project-1', 'library-1', 'Storage lifetime', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
                INSERT INTO block_store_metadata VALUES (1, 'epoch-1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');")?;
            Ok(())
        })
    }).expect("Profile identities");
    let module = LibraryModule::new("profile-1", "library-1", &kernel);
    module
        .apply(
            &context(None),
            request(
                "storage:create-host",
                LibraryIntent::CreatePage {
                    page_id: HOST.to_owned(),
                    document_id: HOST_DOCUMENT.to_owned(),
                    title: "Host".to_owned(),
                    parent: LibraryWriteParent::Library { before: None },
                },
            ),
        )
        .expect("create host Page");
    module
        .apply(
            &context(None),
            request(
                "storage:create-child",
                LibraryIntent::CreatePage {
                    page_id: CHILD.to_owned(),
                    document_id: "document:storage-child".to_owned(),
                    title: "Retained title".to_owned(),
                    parent: LibraryWriteParent::Page {
                        page_id: HOST.to_owned(),
                        expected_document_generation: 1,
                        expected_document_head_seq: 1,
                        before: None,
                        insertion: None,
                    },
                },
            ),
        )
        .expect("create child Page");
    kernel
}

/// The authority a request arrives with, from a window of the desktop app if one is given.
fn context(window: Option<BoundEditorHistoryOwner>) -> BoundModuleContext {
    BoundModuleContext {
        actor: nodex_core_contracts::Actor::Service {
            kind: nodex_core_contracts::ServiceKind::Maintenance,
        },
        authorizing_member_id: None,
        adapter: if window.is_some() {
            AdapterKind::ElectronHost
        } else {
            AdapterKind::Test
        },
        editor_history_owner: window,
        principal: None,
        agent_attribution: None,
        profile_id: ProfileId("profile-1".to_owned()),
        library_id: LibraryId("library-1".to_owned()),
        project_id: Some(ProjectId("project-1".to_owned())),
        connection_id: "storage-lifetime".to_owned(),
    }
}

fn document_head(kernel: &SqliteStoreKernel, document_id: &str) -> LibraryDocumentHead {
    kernel
        .readers()
        .read_default(|connection| {
            Ok(connection.query_row(
                "SELECT generation, head_seq FROM documents WHERE id = ?1",
                [document_id],
                |row| {
                    Ok(LibraryDocumentHead {
                        document_id: document_id.to_owned(),
                        generation: row.get(0)?,
                        head_seq: row.get(1)?,
                    })
                },
            )?)
        })
        .expect("current Document head")
}

fn child_selection(kernel: &SqliteStoreKernel) -> LibraryStructuralSelection {
    LibraryStructuralSelection {
        source_document_id: HOST_DOCUMENT.to_owned(),
        root_block_ids: vec![CHILD.to_owned()],
        source_head: document_head(kernel, HOST_DOCUMENT),
    }
}

/// Lets a week go by for receipts and ended inverses, and maintenance collect what it may.
fn let_retention_expire(kernel: &SqliteStoreKernel, module: &LibraryModule) {
    // No receipt is deleted directly: expire retention metadata, then let the
    // Operational Journal retire receipts and history maintenance reclaim chunks.
    kernel
        .writer()
        .call(|connection| {
            connection.execute(
                "UPDATE module_receipt_retention_metadata SET expires_at_ms = issued_at_ms",
                [],
            )?;
            connection.execute(
                "UPDATE structural_history_payload_gc SET terminal_at_ms = 0, check_after_ms = 0",
                [],
            )?;
            Ok(())
        })
        .expect("controlled receipt expiry");
    for _ in 0..32 {
        kernel
            .writer()
            .call(|connection| {
                crate::infrastructure::operational_journal::run_bounded_pass(connection)?;
                Ok(())
            })
            .expect("bounded receipt collection");
        module
            .maintain_editor_history_owners(|_| true)
            .expect("bounded payload collection");
    }
}

#[test]
fn history_payload_storage_lifetime_preserves_replay_and_page_history() {
    let home = nodex_platform::test_support::tempdir().expect("disposable Profile");
    let kernel = open_store(home.path());
    let context = context(None);
    let module = LibraryModule::new("profile-1", "library-1", &kernel);
    let forward = structural(
        "storage:turn",
        LibraryStructuralEditCommand::TurnSelectionInto {
            selection: child_selection(&kernel),
            target: LibraryStructuralTurnIntoTarget::ToggleList,
        },
    );
    let committed = module
        .apply(&context, forward.clone())
        .expect("turn Page into toggle");
    let mut token = committed
        .committed
        .value
        .structural_edit
        .clone()
        .unwrap()
        .history
        .unwrap();
    for step in 0..4 {
        let inverse = request(
            &format!("storage:inverse-{step}"),
            LibraryIntent::ReverseStructuralEdit { token },
        );
        let result = module
            .apply(&context, inverse.clone())
            .expect("repeated Undo/Redo");
        let mut replay = module
            .apply(&context, inverse)
            .expect("exact inverse replay");
        assert!(replay.committed.receipt.mutation.duplicate);
        replay.committed.receipt.mutation.duplicate = false;
        assert_eq!(
            serde_json::to_value(&result.committed).unwrap(),
            serde_json::to_value(&replay.committed).unwrap()
        );
        token = result
            .committed
            .value
            .structural_edit
            .unwrap()
            .history
            .unwrap();
    }
    let checkpoint_head = document_head(&kernel, HOST_DOCUMENT).head_seq;
    crate::document::OwnedDocumentModule::new("profile-1", "library-1", &kernel)
        .apply(
            &context,
            ModuleApplyRequest {
                contract_version: nodex_core_contracts::OWNED_DOCUMENT_CONTRACT_VERSION,
                operation_id: "storage:checkpoint".to_owned(),
                store_epoch: StoreEpoch("epoch-1".to_owned()),
                intent: nodex_core_contracts::document::OwnedDocumentIntent::CreateCheckpoint {
                    document_id: HOST_DOCUMENT.to_owned(),
                    generation: 1,
                    expected_head_seq: checkpoint_head,
                    cause: "manual".to_owned(),
                    label: Some("Retained Page History".to_owned()),
                    actor: serde_json::json!({ "kind": "test" }),
                    revision_kind: Some(
                        nodex_core_contracts::document::DocumentRevisionKind::Manual,
                    ),
                    source_mutation_id: None,
                    source_change_seq: None,
                },
            },
        )
        .expect("public Page History checkpoint");
    let initial = kernel
        .readers()
        .read_default(|connection| storage_bytes(connection))
        .expect("active storage categories");
    assert!(
        initial.active_inverse > 0 && initial.terminal_payload > 0 && initial.retained_receipt > 0
    );
    assert!(initial.page_history_body > 0 && initial.minimal_evidence > 0);

    // Storage-lifetime subject: advance only terminal-payload eligibility. A
    // valid receipt still protects exact replay; the available inverse has no TTL.
    kernel
        .writer()
        .call(|connection| {
            connection.execute(
                "UPDATE structural_history_payload_gc SET terminal_at_ms = 0, check_after_ms = 0",
                [],
            )?;
            Ok(())
        })
        .expect("controlled payload horizon");
    for _ in 0..16 {
        module
            .maintain_editor_history_owners(|_| true)
            .expect("bounded maintenance");
    }
    let protected = kernel
        .readers()
        .read_default(|connection| storage_bytes(connection))
        .unwrap();
    assert_eq!(protected.active_inverse, initial.active_inverse);
    assert_eq!(protected.terminal_payload, initial.terminal_payload);
    let mut replay = module
        .apply(&context, forward)
        .expect("forward exact replay remains valid");
    assert!(replay.committed.receipt.mutation.duplicate);
    replay.committed.receipt.mutation.duplicate = false;
    assert_eq!(
        serde_json::to_value(&committed.committed).unwrap(),
        serde_json::to_value(&replay.committed).unwrap()
    );

    module
        .apply(
            &context,
            structural(
                "storage:release",
                LibraryStructuralEditCommand::ReleaseHistory {
                    tokens: vec![token.clone()],
                },
            ),
        )
        .expect("release last inverse");
    for _ in 0..16 {
        module
            .maintain_editor_history_owners(|_| true)
            .expect("release terminal roots");
    }
    let released = kernel
        .readers()
        .read_default(|connection| storage_bytes(connection))
        .unwrap();
    assert_eq!(released.active_inverse, 0);
    assert!(released.terminal_payload > 0);
    let history_before = kernel
        .readers()
        .read_default(|connection| {
            crate::library::history::page_history(
                connection,
                "library-1",
                Some("project-1"),
                HOST,
                None,
                Some(100),
            )
        })
        .expect("Page History before collection");
    let_retention_expire(&kernel, &module);
    let collected = kernel
        .readers()
        .read_default(|connection| storage_bytes(connection))
        .unwrap();
    assert_eq!(collected.active_inverse, 0);
    assert_eq!(collected.terminal_payload, 0);
    assert_eq!(collected.retained_receipt, 0);
    assert_eq!(collected.minimal_evidence, released.minimal_evidence);
    assert_eq!(collected.page_history_body, released.page_history_body);
    let history_after = kernel
        .readers()
        .read_default(|connection| {
            crate::library::history::page_history(
                connection,
                "library-1",
                Some("project-1"),
                HOST,
                None,
                Some(100),
            )
        })
        .expect("Page History after collection");
    assert_eq!(
        serde_json::to_value(history_before).unwrap(),
        serde_json::to_value(history_after).unwrap()
    );
    let issued_at_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis()
        + 1;
    let stale = module
        .apply(
            &context,
            request(
                &format!("cli-{issued_at_ms}-late-inverse"),
                LibraryIntent::ReverseStructuralEdit { token },
            ),
        )
        .expect_err("released capability stays terminal after payload collection");
    assert_eq!(
        stale.code,
        nodex_core_contracts::CoreErrorCode::RevisionConflict
    );
}

#[derive(Clone, Copy, Debug)]
enum UndoEndsWith {
    /// The Page was closed, or the window's history cleared.
    Page,
    /// Nothing of the window's history has been released yet when the paste comes.
    Window,
    /// The app has quit or crashed, and its history is released by the next one.
    App,
}

/// A Cut has two authorities. Its Undo belongs to the Page and window it was made in, its right to
/// move the originals to the clipboard, and that lasts until the next copy or cut. Undoing the Cut
/// takes the right away, redoing it gives it back.
#[test]
fn a_cut_still_moves_its_content_after_its_undo_has_ended() {
    let window = |id: &str| {
        context(Some(BoundEditorHistoryOwner {
            id: id.to_owned(),
            peer_pid: 42,
            peer_started: 7,
        }))
    };
    for (redone, ending) in [
        (false, UndoEndsWith::Page),
        (false, UndoEndsWith::Window),
        (false, UndoEndsWith::App),
        (true, UndoEndsWith::Page),
    ] {
        let home = nodex_platform::test_support::tempdir().expect("disposable Profile");
        let kernel = open_store(home.path());
        let module = LibraryModule::new("profile-1", "library-1", &kernel);
        let first = window("first");
        let apply = |context: &BoundModuleContext, request| {
            module
                .apply(context, request)
                .unwrap_or_else(|error| panic!("{ending:?}: {error:?}"))
                .committed
                .value
        };
        let edit = |context: &BoundModuleContext, id: &str, command| {
            apply(context, structural(id, command))
                .structural_edit
                .expect("structural result")
        };
        let copy = |context: &BoundModuleContext, id: &str| {
            let command = LibraryStructuralEditCommand::CaptureClipboard {
                file_export_candidates: None,
                selection: child_selection(&kernel),
            };
            edit(context, id, command).clipboard.expect("clipboard")
        };
        let cut_out = |context: &BoundModuleContext, id: &str, bundle: &_| {
            let command = LibraryStructuralEditCommand::DeleteSelection {
                selection: child_selection(&kernel),
                reason: LibraryStructuralDeleteReason::Cut {
                    bundle: Clone::clone(bundle),
                },
                direction: LibraryStructuralDeleteDirection::Backward,
            };
            edit(context, id, command).history.expect("Undo of the Cut")
        };
        let paste = |context: &BoundModuleContext, id: &str, bundle: &_| {
            let command = LibraryStructuralEditCommand::PasteClipboard {
                bundle: Clone::clone(bundle),
                target: LibraryStructuralTarget {
                    target_document_id: TARGET_DOCUMENT.to_owned(),
                    parent_block_id: None,
                    before_block_id: None,
                    target_head: document_head(&kernel, TARGET_DOCUMENT),
                },
            };
            edit(context, id, command)
        };
        let reversal =
            |id: &str, token| request(id, LibraryIntent::ReverseStructuralEdit { token });
        let reverse = |context: &BoundModuleContext, id: &str, token| {
            apply(context, reversal(id, token))
                .structural_edit
                .and_then(|result| result.history)
                .expect("the next inverse")
        };
        let parent = || {
            kernel
                .readers()
                .read_default(|connection| {
                    crate::infrastructure::store_validation::validate_store_semantics(connection)?;
                    Ok(connection.query_row(
                        "SELECT parent_id FROM page_read_model WHERE page_block_id = ?1",
                        [CHILD],
                        |row| row.get::<_, String>(0),
                    )?)
                })
                .expect("Subpage parent")
        };
        apply(
            &first,
            request(
                "storage:create-target",
                LibraryIntent::CreatePage {
                    page_id: TARGET.to_owned(),
                    document_id: TARGET_DOCUMENT.to_owned(),
                    title: "Target".to_owned(),
                    parent: LibraryWriteParent::Library { before: None },
                },
            ),
        );
        let bundle = copy(&first, "storage:capture");
        let mut cut = cut_out(&first, "storage:cut", &bundle);
        if redone {
            cut = reverse(&first, "storage:undo-cut", cut);
            let copied = paste(&first, "storage:paste-while-undone", &bundle);
            assert_ne!(copied.result_root_block_ids, [CHILD]);
            cut = reverse(&first, "storage:redo-cut", cut);
        }

        match ending {
            UndoEndsWith::Page => {
                edit(
                    &first,
                    "storage:release-cut",
                    LibraryStructuralEditCommand::ReleaseHistory {
                        tokens: vec![cut.clone()],
                    },
                );
            }
            UndoEndsWith::Window => {
                apply(
                    &BoundModuleContext {
                        project_id: None,
                        ..first.clone()
                    },
                    request("storage:close", LibraryIntent::CloseEditorHistoryOwner),
                );
            }
            UndoEndsWith::App => {
                module
                    .maintain_editor_history_owners(|_| false)
                    .expect("the earlier app is gone");
            }
        }
        let second = window("second");
        module
            .apply(&second, reversal("storage:late-undo", cut))
            .expect_err("the Cut can no longer be undone");
        if !matches!(ending, UndoEndsWith::Window) {
            let_retention_expire(&kernel, &module);
        }
        kernel
            .writer()
            .call(move |connection| {
                let summary = crate::document::run_block_retention_pass(connection, 0)?;
                assert_eq!(summary.collected_candidates, 0, "{ending:?}");
                Ok(())
            })
            .expect("the clipboard keeps what was cut");

        let moved = paste(&second, "storage:paste", &bundle);
        assert_eq!(moved.result_root_block_ids, [CHILD], "{ending:?}");
        assert!(moved.copied_block_ids.is_empty(), "{ending:?}");
        assert_eq!(parent(), TARGET, "{ending:?}");

        let copied = paste(&second, "storage:paste-again", &bundle);
        assert_ne!(copied.result_root_block_ids, [CHILD], "{ending:?}");

        let pasted = moved.history.expect("Undo of the paste");
        reverse(&second, "storage:undo-paste", pasted);
        assert_eq!(parent(), HOST, "{ending:?}");

        // Redone after another copy, a Cut has no clipboard left to move anything with.
        let replaced = copy(&second, "storage:capture-replaced");
        let cut = cut_out(&second, "storage:cut-replaced", &replaced);
        let undone = reverse(&second, "storage:undo-replaced", cut);
        let latest = copy(&second, "storage:capture-latest");
        reverse(&second, "storage:redo-replaced", undone);
        let copied = paste(&second, "storage:paste-latest", &latest);
        assert_ne!(copied.result_root_block_ids, [CHILD], "{ending:?}");
    }
}
