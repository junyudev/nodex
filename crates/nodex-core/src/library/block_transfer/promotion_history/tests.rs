//! Public-operation coverage for the source-forest comparison boundary.

use super::*;
use crate::document::OwnedDocumentModule;
use crate::infrastructure::sqlite::with_immediate_transaction;
use crate::infrastructure::store::SqliteStoreKernel;
use crate::library::LibraryModule;
use nodex_core_contracts::document::{
    DocumentBlockOperation as Operation, DocumentBlockUpdatePatch, DocumentOptionalValue,
    EditorHistoryBlockChange, EditorHistoryBlockState, EditorHistoryPatch, OwnedDocumentIntent,
};
use nodex_core_contracts::library::{
    LibraryIntent, LibraryStructuralEditCommand, LibraryWriteParent,
};
use nodex_core_contracts::{
    AdapterKind, CoreError, CoreErrorCode, LIBRARY_CONTRACT_VERSION, LibraryId, ModuleApplyRequest,
    OWNED_DOCUMENT_CONTRACT_VERSION, ProfileId, ProjectId, StoreEpoch,
};

const PAGE: &str = "018f0000-0000-7000-8000-000000009101";
const DATABASE: &str = "018f0000-0000-7000-8000-000000009102";
const DATA_SOURCE: &str = "018f0000-0000-7000-8000-000000009103";
const VIEW: &str = "018f0000-0000-7000-8000-000000009104";
const SIBLING: &str = "018f0000-0000-7000-8000-000000009105";
const CHILD: &str = "018f0000-0000-7000-8000-000000009106";
const DOCUMENT: &str = "document:promotion-source-guard";

fn context() -> BoundModuleContext {
    BoundModuleContext {
        actor: nodex_core_contracts::Actor::Service {
            kind: nodex_core_contracts::ServiceKind::Maintenance,
        },
        authorizing_member_id: None,
        profile_id: ProfileId("profile".into()),
        library_id: LibraryId("library".into()),
        project_id: Some(ProjectId("project".into())),
        connection_id: "promotion-guard-test".into(),
        adapter: AdapterKind::Test,
        editor_history_owner: None,
        principal: None,
        agent_attribution: None,
    }
}

struct Fixture {
    _directory: nodex_platform::test_support::TempDir,
    kernel: SqliteStoreKernel,
    library: LibraryModule,
    documents: OwnedDocumentModule,
    root: String,
    context: BoundModuleContext,
}

impl Fixture {
    fn new() -> Self {
        Self::new_with_context(context())
    }

    fn new_with_context(context: BoundModuleContext) -> Self {
        let directory = nodex_platform::test_support::tempdir().unwrap();
        let kernel = SqliteStoreKernel::open_test(directory.path()).unwrap();
        kernel.writer().call(|connection| with_immediate_transaction(connection, |transaction| {
            transaction.execute_batch("INSERT INTO profiles(id, created_at, updated_at) VALUES ('profile', 'now', 'now');
                INSERT INTO libraries(id, profile_id, created_at, updated_at) VALUES ('library', 'profile', 'now', 'now');
                INSERT INTO projects(id, library_id, name, created, updated) VALUES ('project', 'library', 'Promotion history', 'now', 'now');
                INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) VALUES (1, 'epoch', 'now', 'now');")?;
            Ok(())
        })).unwrap();
        let library = LibraryModule::new("profile", "library", &kernel);
        let documents = OwnedDocumentModule::new("profile", "library", &kernel);
        let mut fixture = Self {
            _directory: directory,
            kernel,
            library,
            documents,
            root: String::new(),
            context,
        };
        fixture
            .apply(LibraryIntent::CreatePage {
                page_id: PAGE.into(),
                document_id: DOCUMENT.into(),
                title: "Source title".into(),
                parent: LibraryWriteParent::Library { before: None },
            })
            .unwrap();
        fixture
            .apply(LibraryIntent::CreateDatabase {
                include_status: None,
                database_id: DATABASE.into(),
                data_source_id: DATA_SOURCE.into(),
                view_id: VIEW.into(),
                name: "Target".into(),
                parent: LibraryWriteParent::Library { before: None },
            })
            .unwrap();
        fixture.root = fixture.source().block_tree[0].id.clone();
        fixture.edit(vec![
            text_update(&fixture.root, "Promote"),
            Operation::InsertBlock {
                block: paragraph(SIBLING, "Sibling"),
                parent_block_id: None,
                before_block_id: None,
            },
            Operation::InsertBlock {
                block: paragraph(CHILD, "Child"),
                parent_block_id: Some(fixture.root.clone()),
                before_block_id: None,
            },
        ]);
        fixture
    }

    fn apply(&self, intent: LibraryIntent) -> Result<LibraryApplyOutcome, CoreError> {
        self.library.apply(
            &self.context,
            ModuleApplyRequest {
                contract_version: LIBRARY_CONTRACT_VERSION,
                operation_id: crate::domain::identity::random_uuid_v7().unwrap(),
                store_epoch: StoreEpoch("epoch".into()),
                intent,
            },
        )
    }

    fn head(&self) -> LibraryBlockTransferDocumentHead {
        self.kernel
            .readers()
            .read_default(|connection| {
                let authority = read_document_authority(connection, DOCUMENT)?.unwrap();
                Ok(LibraryBlockTransferDocumentHead {
                    document_id: DOCUMENT.into(),
                    generation: authority.head.generation,
                    expected_head_seq: authority.head.head_seq,
                })
            })
            .unwrap()
    }

    fn source(&self) -> DocumentMaterialization {
        self.kernel
            .readers()
            .read_default(|connection| {
                crate::library::mutation::load_parent_document(connection, DOCUMENT)
                    .map(|parent| parent.base_materialization)
            })
            .unwrap()
    }

    fn edit(&self, operations: Vec<Operation>) {
        let head = self.head();
        self.documents
            .apply(
                &self.context,
                ModuleApplyRequest {
                    contract_version: OWNED_DOCUMENT_CONTRACT_VERSION,
                    operation_id: crate::domain::identity::random_uuid_v7().unwrap(),
                    store_epoch: StoreEpoch("epoch".into()),
                    intent: OwnedDocumentIntent::ApplyOperationBatch {
                        document_id: DOCUMENT.into(),
                        generation: head.generation,
                        expected_head_seq: head.expected_head_seq,
                        operations,
                        actor: serde_json::json!({ "kind": "test" }),
                    },
                },
            )
            .unwrap();
    }

    fn promotion_undone(&self) -> LibraryStructuralHistoryToken {
        self.promotion_undone_for(&self.root)
    }

    fn promotion_undone_for(&self, root: &str) -> LibraryStructuralHistoryToken {
        let token = self.promote(root);
        self.reverse(token)
            .committed
            .value
            .structural_edit
            .unwrap()
            .history
            .unwrap()
    }

    fn promotion_intent(
        &self,
        root: &str,
        head: LibraryBlockTransferDocumentHead,
    ) -> LibraryIntent {
        LibraryIntent::TransferBlocks {
            intent: LibraryBlockTransferLogicalIntent {
                actor: serde_json::json!({ "kind": "test" }),
                mode: LibraryBlockTransferMode::Move,
                root_block_ids: vec![root.into()],
                causal_dependencies: vec![head],
                source: LibraryBlockTransferSource::Document {
                    document_id: DOCUMENT.into(),
                },
                target: LibraryBlockTransferTarget::DataSource {
                    data_source_id: DATA_SOURCE.into(),
                    placement: Box::new(LibraryBlockTransferDataSourcePlacement::Direct {
                        view_id: VIEW.into(),
                        preferences_override: Default::default(),
                        group_key: None,
                        before_page_id: None,
                        sorted_property_values: Vec::new(),
                    }),
                },
                promotion_policy: LibraryPagePromotionPolicy::Literal,
            },
        }
    }

    fn promote(&self, root: &str) -> LibraryStructuralHistoryToken {
        self.apply(self.promotion_intent(root, self.head()))
            .unwrap()
            .committed
            .value
            .block_transfer
            .unwrap()
            .history
            .unwrap()
    }

    fn reverse(&self, token: LibraryStructuralHistoryToken) -> LibraryApplyOutcome {
        self.apply(LibraryIntent::ReverseStructuralEdit { token })
            .unwrap()
    }

    fn active_rows(&self) -> i64 {
        self.kernel.readers().read_default(|connection|
            connection.query_row("SELECT count(*) FROM data_source_page_memberships WHERE data_source_id = ?1 AND removed_at IS NULL", [DATA_SOURCE], |row| row.get(0)).map_err(Into::into)
        ).unwrap()
    }
}

fn rich_text(text: &str) -> Value {
    serde_json::json!([{ "type": "text", "text": text, "styles": {} }])
}

fn paragraph(id: &str, text: &str) -> Value {
    serde_json::json!({ "id": id, "type": "paragraph", "props": {}, "content": rich_text(text), "children": [] })
}

fn text_update(id: &str, text: &str) -> Operation {
    Operation::UpdateBlock {
        block_id: id.into(),
        patch: DocumentBlockUpdatePatch {
            block_type: None,
            props: None,
            content: DocumentOptionalValue::Value {
                value: rich_text(text),
            },
            unset_content: false,
        },
    }
}

#[test]
fn promotion_undo_delivers_live_source_across_projects_and_retires_dormant_updates() {
    use crate::infrastructure::event_log::{CoreEventLog, DocumentLiveDelivery};

    let fixture = Fixture::new();
    let token = fixture.promote(&fixture.root);
    let undone = fixture.reverse(token);
    let result = undone.committed.value.structural_edit.as_ref().unwrap();
    let dormant_document = result
        .document_commits
        .iter()
        .find(|commit| commit.document_id != DOCUMENT)
        .expect("demotion retains its final Document commit")
        .document_id
        .clone();
    fixture.kernel.writer().call(|connection| {
        connection.execute(
            "INSERT INTO projects(id, library_id, name, created, updated) VALUES ('other-project', 'library', 'Other', 'now', 'now')",
            [],
        )?;
        Ok(())
    }).unwrap();
    let other_project = BoundModuleContext {
        project_id: Some(ProjectId("other-project".into())),
        ..context()
    };
    let log = CoreEventLog::new(fixture.kernel.readers());
    for inline in [false, true] {
        let packet = log
            .authorized_packet(undone.committed.commit_seq, &other_project, None, inline)
            .expect("demotion packet")
            .expect("source restoration packet");
        assert_eq!(packet.document_effects.len(), 1);
        assert_eq!(packet.document_effects[0].reference.document_id, DOCUMENT);
        assert_eq!(
            packet.document_effects[0].reference.result_head_seq,
            fixture.head().expected_head_seq
        );
        assert_eq!(packet.document_effects[0].inline_update.is_some(), inline);
    }
    let live = log
        .authorized_document_live_delivery(
            undone.committed.commit_seq,
            &other_project,
            DOCUMENT,
            &StoreEpoch("epoch".into()),
            "native-generation",
            0,
        )
        .expect("cross-Project exact Document subscription");
    let DocumentLiveDelivery::Packet(packet) = live else {
        panic!("source Document must receive its exact committed restoration");
    };
    assert_eq!(packet.document_effects.len(), 1);
    assert_eq!(packet.document_effects[0].reference.document_id, DOCUMENT);
    assert_eq!(
        log.authorized_document_live_delivery(
            undone.committed.commit_seq,
            &other_project,
            &dormant_document,
            &StoreEpoch("epoch".into()),
            "native-generation",
            0,
        )
        .expect("retired exact subscription"),
        DocumentLiveDelivery::DocumentUnavailable
    );
    fixture
        .kernel
        .readers()
        .read_default(|connection| {
            assert!(
                crate::document::read_document_authority(connection, &dormant_document).is_err(),
                "ordinary Document reads must retain strict canonical owner checks"
            );
            Ok(())
        })
        .unwrap();
    // A storage anomaly without exact demotion evidence must still stop delivery.
    fixture
        .kernel
        .writer()
        .call(move |connection| {
            connection.execute(
                "DELETE FROM structural_dormant_document_sources WHERE document_id = ?1",
                [&dormant_document],
            )?;
            Ok(())
        })
        .unwrap();
    assert_eq!(
        log.authorized_packet(undone.committed.commit_seq, &other_project, None, false,)
            .unwrap_err()
            .code,
        StoreErrorCode::StoreCorrupt
    );
}

#[test]
fn promotion_redo_accepts_a_semantic_text_history_round_trip() {
    let fixture = Fixture::new();
    let redo = fixture.promotion_undone();
    let before = fixture.source();
    let head = fixture.head();
    let sibling = &before.block_tree[1];
    let observed = EditorHistoryBlockState {
        block_type: sibling.block_type.clone(),
        props: sibling.props.clone(),
        content: sibling.content.clone(),
        parent_block_id: None,
        before_block_id: None,
    };
    let restored = EditorHistoryBlockState {
        content: Some(rich_text("Earlier text")),
        ..observed.clone()
    };
    let text_undo = fixture
        .apply(LibraryIntent::ApplyStructuralEdit {
            command: Box::new(LibraryStructuralEditCommand::RestoreEditorHistory {
                document_id: DOCUMENT.into(),
                generation: head.generation,
                patch: EditorHistoryPatch {
                    changes: vec![EditorHistoryBlockChange {
                        block_id: SIBLING.into(),
                        before: Some(restored),
                        after: Some(observed),
                    }],
                },
            }),
        })
        .unwrap()
        .committed
        .value
        .structural_edit
        .unwrap()
        .history
        .unwrap();
    fixture.reverse(text_undo);
    assert!(fixture.head().expected_head_seq > head.expected_head_seq);
    assert_eq!(fixture.source(), before);
    fixture.reverse(redo);
    assert_eq!(fixture.active_rows(), 1);
    assert_eq!(fixture.source().block_tree[0].id, SIBLING);
}

#[test]
fn promotion_redo_preserves_unrelated_source_fields_in_its_next_inverse() {
    let fixture = Fixture::new();
    let redo = fixture.promotion_undone();
    fixture.edit(vec![
        text_update(SIBLING, "Unrelated current text"),
        Operation::SetTitle {
            title: "Current title".into(),
        },
    ]);
    let before = fixture.source();
    let undo = fixture
        .reverse(redo)
        .committed
        .value
        .structural_edit
        .unwrap()
        .history
        .unwrap();
    let promoted = fixture.source();
    assert_eq!(promoted.title, "Current title");
    assert_eq!(promoted.block_tree, vec![before.block_tree[1].clone()]);
    fixture.reverse(undo);
    assert_eq!(fixture.source(), before);
    assert_eq!(fixture.active_rows(), 0);
}

#[test]
fn promotion_redo_rejects_changed_selected_content_descendants_and_placement_atomically() {
    for change in ["root", "child", "placement"] {
        let fixture = Fixture::new();
        let redo = fixture.promotion_undone();
        let operation = match change {
            "root" => text_update(&fixture.root, "Changed promoted text"),
            "child" => text_update(CHILD, "Changed child"),
            _ => Operation::MoveBlock {
                block_id: fixture.root.clone(),
                parent_block_id: None,
                before_block_id: None,
            },
        };
        fixture.edit(vec![operation]);
        let before = fixture.source();
        let head = fixture.head();
        let result = fixture.apply(LibraryIntent::ReverseStructuralEdit { token: redo });
        assert_eq!(
            result.unwrap_err().code,
            CoreErrorCode::RevisionConflict,
            "{change}"
        );
        assert_eq!(fixture.source(), before, "{change}");
        assert_eq!(
            fixture.head().expected_head_seq,
            head.expected_head_seq,
            "{change}"
        );
        assert_eq!(fixture.active_rows(), 0, "{change}");
    }
}

#[test]
fn promotion_redo_rejects_placement_drift_of_a_restored_roots_parent() {
    let fixture = Fixture::new();
    let redo = fixture.promotion_undone_for(CHILD);
    fixture.edit(vec![Operation::MoveBlock {
        block_id: fixture.root.clone(),
        parent_block_id: None,
        before_block_id: None,
    }]);
    let before = fixture.source();
    let head = fixture.head();
    let error = fixture
        .apply(LibraryIntent::ReverseStructuralEdit { token: redo })
        .unwrap_err();
    assert_eq!(error.code, CoreErrorCode::RevisionConflict);
    assert_eq!(fixture.source(), before);
    assert_eq!(fixture.head().expected_head_seq, head.expected_head_seq);
    assert_eq!(fixture.active_rows(), 0);
}

#[test]
fn promotion_undo_preserves_unrelated_edits_and_semantic_history_round_trips() {
    let fixture = Fixture::new();
    let undo = fixture.promote(&fixture.root);
    fixture.edit(vec![text_update(SIBLING, "Temporary")]);
    fixture.edit(vec![text_update(SIBLING, "Sibling")]);
    fixture.edit(vec![Operation::SetTitle {
        title: "Current title".into(),
    }]);
    let redo = fixture
        .reverse(undo)
        .committed
        .value
        .structural_edit
        .unwrap()
        .history
        .unwrap();
    let restored = fixture.source();
    assert_eq!(restored.title, "Current title");
    assert_eq!(restored.block_tree[0].id, fixture.root);
    assert_eq!(restored.block_tree[1].content, Some(rich_text("Sibling")));
    assert_eq!(fixture.active_rows(), 0);
    let undo = fixture
        .reverse(redo)
        .committed
        .value
        .structural_edit
        .unwrap()
        .history
        .unwrap();
    fixture.edit(vec![text_update(SIBLING, "New sibling text")]);
    fixture.reverse(undo);
    assert_eq!(
        fixture.source().block_tree[1].content,
        Some(rich_text("New sibling text"))
    );
}

#[test]
fn promotion_undo_rejects_source_parent_placement_drift_atomically() {
    let fixture = Fixture::new();
    let undo = fixture.promote(CHILD);
    fixture.edit(vec![Operation::MoveBlock {
        block_id: fixture.root.clone(),
        parent_block_id: None,
        before_block_id: None,
    }]);
    let before = fixture.source();
    let head = fixture.head();
    let error = fixture
        .apply(LibraryIntent::ReverseStructuralEdit { token: undo })
        .unwrap_err();
    assert_eq!(error.code, CoreErrorCode::RevisionConflict);
    assert_eq!(fixture.source(), before);
    assert_eq!(fixture.head().expected_head_seq, head.expected_head_seq);
    assert_eq!(fixture.active_rows(), 1);
}

#[test]
fn promotion_undo_never_discards_edited_placeholder() {
    let fixture = Fixture::new();
    fixture.edit(vec![Operation::DeleteBlock {
        block_id: SIBLING.into(),
    }]);
    let undo = fixture.promote(&fixture.root);
    let placeholder = fixture.source().block_tree[0].id.clone();
    fixture.edit(vec![text_update(&placeholder, "Keep this text")]);
    let before = fixture.source();
    let error = fixture
        .apply(LibraryIntent::ReverseStructuralEdit {
            token: undo.clone(),
        })
        .unwrap_err();
    assert_eq!(error.code, CoreErrorCode::RevisionConflict);
    assert_eq!(fixture.source(), before);
    assert_eq!(fixture.active_rows(), 1);
    fixture.edit(vec![text_update(&placeholder, "")]);
    fixture.reverse(undo);
    assert_eq!(fixture.source().block_tree[0].id, fixture.root);
    assert_eq!(fixture.active_rows(), 0);
}

#[test]
fn promotion_undo_rejects_a_missing_restore_anchor_atomically() {
    let fixture = Fixture::new();
    let undo = fixture.promote(&fixture.root);
    fixture.edit(vec![
        Operation::InsertBlock {
            block: paragraph("018f0000-0000-7000-8000-000000009107", "Keep"),
            parent_block_id: None,
            before_block_id: None,
        },
        Operation::DeleteBlock {
            block_id: SIBLING.into(),
        },
    ]);
    let before = fixture.source();
    let head = fixture.head();
    let error = fixture
        .apply(LibraryIntent::ReverseStructuralEdit { token: undo })
        .unwrap_err();
    assert_eq!(error.code, CoreErrorCode::RevisionConflict);
    assert_eq!(fixture.source(), before);
    assert_eq!(fixture.head().expected_head_seq, head.expected_head_seq);
    assert_eq!(fixture.active_rows(), 1);
}

#[test]
fn library_routed_promotion_preserves_causal_source_and_inverse_history() {
    let fixture = Fixture::new_with_context(BoundModuleContext {
        project_id: None,
        ..context()
    });
    let before = fixture.source().block_tree;
    let promoted = fixture.promote(&fixture.root);
    assert_eq!(fixture.active_rows(), 1);
    let undone = fixture.reverse(promoted);
    assert_eq!(fixture.active_rows(), 0);
    assert_eq!(fixture.source().block_tree, before);
    let redo = undone
        .committed
        .value
        .structural_edit
        .unwrap()
        .history
        .unwrap();
    let redone = fixture.reverse(redo);
    assert_eq!(fixture.active_rows(), 1);
    let undo_again = redone
        .committed
        .value
        .structural_edit
        .unwrap()
        .history
        .unwrap();
    fixture.reverse(undo_again);
    assert_eq!(fixture.active_rows(), 0);
    assert_eq!(fixture.source().block_tree, before);
}

#[test]
fn library_routed_promotion_rejects_stale_causal_heads_before_publishing_pages() {
    let fixture = Fixture::new_with_context(BoundModuleContext {
        project_id: None,
        ..context()
    });
    let intent = fixture.promotion_intent(&fixture.root, fixture.head());
    fixture.edit(vec![text_update(SIBLING, "Later save")]);
    let before = fixture.source().block_tree;
    let head = fixture.head();
    let rejected = fixture.apply(intent).unwrap_err();
    assert_eq!(rejected.code, CoreErrorCode::RevisionConflict);
    assert_eq!(fixture.source().block_tree, before);
    assert_eq!(fixture.head().expected_head_seq, head.expected_head_seq);
    assert_eq!(fixture.active_rows(), 0);
}
