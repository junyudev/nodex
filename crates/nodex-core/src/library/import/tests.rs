use nodex_core_contracts::database::{
    DATABASE_CONTRACT_VERSION, DatabasePropertySystemRole, DatabaseRead, DatabaseReadValue,
    DatabaseViewReadTarget,
};
use nodex_core_contracts::library::{
    ImportContainerMode, LIBRARY_CONTRACT_VERSION, LibraryContentReference, LibraryFileLifecycle,
    LibraryFileUsageFilter, LibraryNavigationNode, LibraryNavigationParent,
    LibraryPageReferencePresentation, LibraryWriteParent,
};
use nodex_core_contracts::{
    Actor, CoreErrorCode, LibraryId, ModuleApplyRequest, ModuleReadRequest, ProfileId, ServiceKind,
    StoreEpoch,
};
use nodex_import::*;
use nodex_markdown::{Block, BlockKind, Inline};
use nodex_platform::test_support::{TempDir, tempdir};
use serde_json::json;

use crate::infrastructure::store::SqliteStoreKernel;

use super::*;

const NOW: &str = "2026-11-29T00:00:00.000Z";

struct Fixture {
    _home: TempDir,
    source: TempDir,
    kernel: SqliteStoreKernel,
    library: LibraryModule,
    context: BoundModuleContext,
}

impl Fixture {
    fn new() -> Self {
        let home = tempdir().unwrap();
        let source = tempdir().unwrap();
        std::fs::write(source.path().join("note.md"), "Notes").unwrap();
        let kernel = SqliteStoreKernel::open_test(&home.path().canonicalize().unwrap()).unwrap();
        kernel.writer().call(|connection| {
            connection.execute("INSERT INTO profiles(id, created_at, updated_at) VALUES ('profile-1', ?1, ?1)", [NOW])?;
            connection.execute("INSERT INTO libraries(id, profile_id, created_at, updated_at) VALUES ('library-1', 'profile-1', ?1, ?1)", [NOW])?;
            connection.execute("INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) VALUES (1, 'epoch-1', ?1, ?1)", [NOW])?;
            Ok(())
        }).unwrap();
        let library = LibraryModule::new("profile-1", "library-1", &kernel);
        let context = BoundModuleContext {
            actor: Actor::Service {
                kind: ServiceKind::Maintenance,
            },
            adapter: AdapterKind::NativeCli,
            profile_id: ProfileId("profile-1".into()),
            library_id: LibraryId("library-1".into()),
            connection_id: "import-test".into(),
            authorizing_member_id: None,
            project_id: None,
            principal: None,
            editor_history_owner: None,
            agent_attribution: None,
        };
        Self {
            _home: home,
            source,
            kernel,
            library,
            context,
        }
    }

    fn apply(&self, operation: &str, intent: LibraryIntent) -> LibraryApplyOutcome {
        self.library
            .apply(&self.context, request(operation, intent))
            .unwrap()
    }

    fn start(&self, destination: ImportDestination) -> ImportSummary {
        self.apply("start", self.start_intent(destination))
            .committed
            .value
            .import
            .unwrap()
    }

    fn start_intent(&self, destination: ImportDestination) -> LibraryIntent {
        LibraryIntent::StartImport {
            source_path: self.source.path().display().to_string(),
            source_kind: ImportSourceKind::Markdown,
            destination,
            options: Default::default(),
        }
    }

    fn plan(&self, f: impl FnOnce(&mut dyn IdAllocator) -> Plan) {
        assert!(
            self.library
                .maintain_with(|_, _, _, ids| Ok(f(ids)))
                .unwrap()
        );
    }

    fn drain(&self) {
        for _ in 0..50 {
            if !self.library.maintain_imports().unwrap() {
                return;
            }
        }
        panic!("Import did not reach a terminal state");
    }

    fn report(&self, import_id: &str) -> ImportReport {
        let LibraryReadValue::Import { value } = self.read(LibraryRead::Import {
            import_id: import_id.to_owned(),
        }) else {
            panic!("Missing import report")
        };
        value
    }

    fn read(&self, read: LibraryRead) -> LibraryReadValue {
        self.library
            .read(
                &self.context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read,
                },
            )
            .unwrap()
            .value
    }

    fn children(&self, parent: LibraryNavigationParent) -> Vec<LibraryNavigationNode> {
        let LibraryReadValue::Children { items, .. } = self.read(LibraryRead::Children {
            parent,
            cursor: None,
            limit: None,
            force_include_target: None,
        }) else {
            panic!("Missing Library children")
        };
        items
    }

    fn document_roots(&self, document_id: String) -> Vec<(String, String)> {
        self.kernel
            .readers()
            .read_default(move |connection| {
                Ok(mutation::load_parent_document(connection, &document_id)?
                    .base_materialization
                    .block_tree
                    .into_iter()
                    .map(|block| (block.id, block.block_type))
                    .collect())
            })
            .unwrap()
    }
}

fn request(operation: &str, intent: LibraryIntent) -> ModuleApplyRequest<LibraryIntent> {
    ModuleApplyRequest {
        contract_version: LIBRARY_CONTRACT_VERSION,
        store_epoch: StoreEpoch("epoch-1".into()),
        operation_id: operation.to_owned(),
        intent,
    }
}

fn path(path: &str) -> SourcePath {
    SourcePath::new(path).unwrap()
}

fn page(ids: &mut dyn IdAllocator, key: &str, parent: PlanParent) -> PlanPage {
    PlanPage {
        id: ids.id(IdRole::Page, key),
        document_id: ids.id(IdRole::Document, key),
        parent,
        title: key.to_owned(),
        body: Vec::new(),
        values: Vec::new(),
        origin: Origin {
            path: path(key),
            source_id: Some(key.to_owned()),
            ..Origin::default()
        },
    }
}

fn plan(items: Vec<PlanItem>) -> Plan {
    Plan {
        kind: SourceKind::Markdown,
        name: "Imported notes".into(),
        items,
        totals: Totals::default(),
        notices: Vec::new(),
    }
}

#[test]
fn import_commits_native_content_in_order_and_resumes_with_fresh_worker() {
    let mut fixture = Fixture::new();
    let host = "existing-host";
    fixture.apply(
        "create_host",
        LibraryIntent::CreatePage {
            page_id: host.into(),
            document_id: "host-document".into(),
            title: "Existing".into(),
            parent: LibraryWriteParent::Library { before: None },
        },
    );
    let destination = ImportDestination::Page {
        page_id: host.into(),
    };
    let started = fixture.start(destination.clone());
    assert_eq!(started.state, ImportState::Planning);
    let replay = fixture.apply("start", fixture.start_intent(destination));
    assert!(replay.committed.receipt.mutation.duplicate);
    assert_eq!(replay.committed.value.import.as_ref(), Some(&started));

    let file_bytes = b"GIF89a";
    std::fs::write(fixture.source.path().join("picture.gif"), file_bytes).unwrap();

    let mut ids = worker::ImportIds(&started.import_id);
    let mut parent = page(&mut ids, "root", PlanParent::Destination);
    let nested = PlanParent::Page {
        page_id: parent.id.clone(),
    };
    let mut first = page(&mut ids, "first", nested.clone());
    let second = page(&mut ids, "second", nested.clone());
    let anchor = ids.id(IdRole::Block, "first#heading");
    let file = ids.id(IdRole::File, "picture.gif");
    let image = Block::new(BlockKind::Image {
        url: format!("nodex://files/{file}"),
        caption: String::new(),
        width: None,
    });
    parent.body.push(image.clone());
    first.body = vec![
        Block {
            id: Some(anchor.clone()),
            kind: BlockKind::Heading {
                level: 1,
                toggleable: false,
                text: vec![Inline::PageMention {
                    page: second.id.clone(),
                }],
                colors: Default::default(),
            },
            children: Vec::new(),
        },
        image,
    ];
    let canvas = ids.id(IdRole::Canvas, "drawing");
    let database_id = ids.id(IdRole::Database, "books");
    let source_id = ids.id(IdRole::DataSource, "books");
    let references_db = ids.id(IdRole::Database, "references");
    let references_source = ids.id(IdRole::DataSource, "references");
    let references_view = ids.id(IdRole::View, "references");
    let reference_status = ids.id(IdRole::Property, "reference-status");
    let reference_status_option = ids.id(IdRole::Option, "unfiled");
    let view_id = ids.id(IdRole::View, "reading");
    let board_id = ids.id(IdRole::View, "board");
    let selected = ids.id(IdRole::Property, "format");
    let option = ids.id(IdRole::Option, "paperback");
    let tag = ids.id(IdRole::Option, "books-tag");
    let relation = ids.id(IdRole::Property, "related");
    let mut row = page(
        &mut ids,
        "row",
        PlanParent::DataSource {
            data_source_id: source_id.clone(),
        },
    );
    let mut other_row = page(
        &mut ids,
        "other row",
        PlanParent::DataSource {
            data_source_id: references_source.clone(),
        },
    );
    other_row.values = vec![PlanValue::Property {
        property_id: reference_status.clone(),
        value: PlanPropertyValue::Select {
            option_id: reference_status_option.clone(),
        },
    }];
    row.values = vec![
        PlanValue::Property {
            property_id: selected.clone(),
            value: PlanPropertyValue::Select {
                option_id: option.clone(),
            },
        },
        PlanValue::Tags {
            option_ids: vec![tag.clone()],
        },
        PlanValue::Status {
            stage: WorkflowStage::Doing,
        },
    ];
    fixture.plan(|_| plan(vec![
        PlanItem::File(PlanFile { id: file.clone(), path: path("picture.gif"), name: "picture.gif".into(),
            mime: None, size: file_bytes.len() as u64, origin: Origin { path: path("picture.gif"), ..Origin::default() } }),
        PlanItem::Page(parent.clone()),
        PlanItem::Page(first.clone()),
        PlanItem::Page(second.clone()),
        PlanItem::Database(PlanDatabase {
            id: database_id.clone(), data_source_id: source_id.clone(), parent: nested.clone(), title: "Books".into(),
            workflow: Some(PlanWorkflow { names: [(WorkflowStage::Doing, "Reading".into())].into() }),
            tags: vec![PlanOption { id: tag.clone(), name: "books".into(), color: Some("blue".into()) }],
            properties: vec![
                PlanProperty { id: selected.clone(), name: "Format".into(), schema: PlanPropertySchema::Select,
                    options: vec![PlanOption { id: option.clone(), name: "Paperback".into(), color: None }] },
                PlanProperty { id: relation.clone(), name: "Related".into(), schema: PlanPropertySchema::Relation {
                    target_data_source_id: references_source.clone(), many: true,
                }, options: Vec::new() },
            ],
            views: vec![
                PlanView { id: view_id.clone(), name: "Reading list".into(), layout: PlanViewLayout::List,
                    group_by: None, shown: vec![selected.clone()] },
                PlanView { id: board_id.clone(), name: "By stage".into(), layout: PlanViewLayout::Board,
                    group_by: Some("status".into()), shown: vec![selected.clone()] },
            ], origin: Origin { path: path("Books"), ..Origin::default() },
        }),
        PlanItem::Page(row.clone()),
        PlanItem::Database(PlanDatabase {
            id: references_db.clone(), data_source_id: references_source.clone(), parent: nested.clone(),
            title: "References".into(), workflow: None, tags: Vec::new(),
            properties: vec![PlanProperty {
                id: reference_status.clone(), name: "status".into(), schema: PlanPropertySchema::Select,
                options: vec![PlanOption { id: reference_status_option.clone(), name: "Unfiled".into(), color: None }],
            }],
            views: vec![PlanView {
                id: references_view.clone(), name: "References".into(), layout: PlanViewLayout::List,
                group_by: None, shown: vec![reference_status.clone()],
            }],
            origin: Origin { path: path("References"), ..Default::default() },
        }),
        PlanItem::Page(other_row.clone()),
        PlanItem::Relations(PlanRelations { page_id: row.id.clone(), property_id: relation.clone(), target_page_ids: vec![other_row.id.clone()] }),
        PlanItem::FileEntry(PlanFileEntry { page_id: second.id.clone(), file_id: file.clone(), path: "assets/picture.gif".into() }),
        PlanItem::Canvas(PlanCanvas { id: canvas.clone(), parent: nested, title: "Drawing".into(),
            elements: json!([{"id":"text","type":"text","version":1,"versionNonce":0,"isDeleted":false,"text":"Hello"}]),
            files: Default::default(), origin: Origin { path: path("drawing"), ..Origin::default() } }),
    ]));
    assert!(fixture.library.maintain_imports().unwrap());
    let after_file = fixture.report(&started.import_id).summary;
    assert_eq!(after_file.progress.done, 1);
    assert_eq!(after_file.progress.files, 1);
    assert!(after_file.root_page_id.is_none());
    fixture.library = LibraryModule::new("profile-1", "library-1", &fixture.kernel);
    fixture.drain();
    let report = fixture.report(&started.import_id);
    assert_eq!(report.summary.state, ImportState::Completed);
    assert_eq!(
        report.summary.root_page_id.as_deref(),
        Some(parent.id.as_str())
    );
    assert_eq!(
        report.summary.progress,
        ImportProgress {
            total: 12,
            done: 12,
            failed: 0,
            pages: 5,
            databases: 2,
            files: 1
        },
        "{:?}",
        report.failures
    );
    let root_children: Vec<_> = fixture
        .document_roots(parent.document_id.clone())
        .into_iter()
        .filter(|(_, kind)| matches!(kind.as_str(), "page" | "database" | "canvas"))
        .map(|(id, _)| id)
        .collect();
    assert_eq!(
        root_children,
        [
            first.id.clone(),
            second.id.clone(),
            database_id.clone(),
            references_db,
            canvas
        ]
    );
    assert_eq!(
        fixture
            .document_roots("host-document".into())
            .last()
            .unwrap()
            .0,
        parent.id
    );
    assert_eq!(
        fixture.document_roots(first.document_id.clone())[0].0,
        anchor
    );
    let root = started.import_id.clone();
    fixture.kernel.readers().read_default(move |connection| {
        let mentions: i64 = connection.query_row(
            "SELECT count(*) FROM document_page_references WHERE document_id=?1 AND target_page_id=?2 AND presentation='mention'",
            params![first.document_id, second.id], |row| row.get(0),
        )?;
        assert_eq!(mentions, 1);
        for page_id in [parent.id, first.id] {
            let body_uses: i64 = connection.query_row(
                "SELECT count(*) FROM block_asset_refs WHERE owner_block_id = ?1 AND file_id = ?2",
                params![page_id, file], |row| row.get(0),
            )?;
            assert_eq!(body_uses, 1);
        }
        let attachments: i64 = connection.query_row(
            "SELECT count(*) FROM page_file_entries WHERE page_id = ?1 AND file_id = ?2 AND logical_path = 'assets/picture.gif'",
            params![second.id, file], |row| row.get(0),
        )?;
        assert_eq!(attachments, 1);
        let file_metadata = crate::library::files::metadata(connection, "library-1", &file)?;
        assert_eq!(file_metadata.mime_type, "image/gif");
        assert_eq!(file_metadata.byte_length, 6);
        let (view, layout): (String, String) = connection.query_row(
            "SELECT container.default_view_id, view.layout FROM database_containers container
             JOIN database_views view ON view.id = container.default_view_id WHERE container.block_id = ?1",
            [&database_id], |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!((view, layout), (view_id, "list".into()));
        let status = crate::library::page_lifecycle::read_page_workflow_status(connection, &row.id)?.unwrap();
        assert_eq!(status.option_id, nodex_core_contracts::library::LibraryPageWorkflowStatus::Doing);
        assert_eq!(status.label, "Reading");
        let has_status: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM data_source_properties WHERE data_source_id = ?1 AND id = 'status')",
            [&references_source], |row| row.get(0),
        )?;
        assert!(!has_status);
        assert!(crate::library::page_lifecycle::read_page_workflow_status(connection, &other_row.id)?.is_none());
        let (status_count, completed_at, category): (i64, Option<String>, String) = connection.query_row(
            "SELECT (SELECT count(*) FROM data_source_property_values status
                     WHERE status.data_source_id = membership.data_source_id
                       AND status.membership_id = membership.id AND status.property_id = 'status'),
                    membership.completed_at, json_extract(value.value_json, '$')
             FROM data_source_page_memberships membership
             JOIN data_source_property_values value ON value.data_source_id = membership.data_source_id
               AND value.membership_id = membership.id AND value.property_id = ?2
             WHERE membership.page_block_id = ?1 AND membership.removed_at IS NULL",
            params![other_row.id, reference_status], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        assert_eq!((status_count, completed_at, category), (0, None, reference_status_option));
        let (layout, group, shown): (String, Option<String>, String) = connection.query_row(
            "SELECT layout, config_json ->> '$.presentation.group.propertyId',
                    config_json ->> '$.presentation.display.fields[0].propertyId'
             FROM database_views WHERE id = ?1",
            [&references_view], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        assert_eq!((layout, group, shown), ("list".into(), None, reference_status));
        let active_values: i64 = connection.query_row(
            "SELECT count(*) FROM data_source_property_values v
             JOIN data_source_page_memberships m ON m.id = v.membership_id
             WHERE m.page_block_id = ?1 AND v.property_id IN (?2, 'tags')",
            params![row.id, selected], |r| r.get(0),
        )?;
        assert_eq!(active_values, 2);
        let edges: i64 = connection.query_row(
            "SELECT count(*) FROM data_source_relation_edges
             WHERE source_data_source_id = ?1 AND property_id = ?2 AND target_page_block_id = ?3",
            params![source_id, relation, other_row.id], |r| r.get(0),
        )?;
        assert_eq!(edges, 1);
        let done: i64 = connection.query_row(
            "SELECT count(*) FROM library_import_items WHERE import_id = ?1 AND payload_json IS NULL",
            [root], |r| r.get(0),
        )?;
        assert_eq!(done, 12);
        Ok(())
    }).unwrap();
}

#[test]
fn import_rolls_back_content_when_it_cannot_record_progress() {
    let mut fixture = Fixture::new();
    let start = fixture.start(ImportDestination::Library);
    let mut ids = worker::ImportIds(&start.import_id);
    let root = page(&mut ids, "root", PlanParent::Destination);
    fixture.plan(|_| plan(vec![PlanItem::Page(root.clone())]));
    fixture
        .kernel
        .writer()
        .call(|connection| {
            connection.execute_batch(
                "CREATE TRIGGER reject_import_progress BEFORE UPDATE OF done ON library_imports
             WHEN NEW.done > OLD.done
             BEGIN SELECT RAISE(ABORT, 'Import progress write interrupted'); END;",
            )?;
            Ok(())
        })
        .unwrap();

    let result = fixture.library.maintain_imports().unwrap_err();
    assert_eq!(result.code, StoreErrorCode::SqliteFailure);
    assert_eq!(fixture.report(&start.import_id).summary.progress.done, 0);
    let root_id = root.id.clone();
    let found = fixture
        .kernel
        .readers()
        .read_default(move |connection| {
            Ok(connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM pages WHERE block_id = ?1)",
                [root_id],
                |row| row.get::<_, bool>(0),
            )?)
        })
        .unwrap();
    assert!(!found);

    fixture
        .kernel
        .writer()
        .call(|connection| {
            connection.execute_batch("DROP TRIGGER reject_import_progress")?;
            Ok(())
        })
        .unwrap();
    fixture.library = LibraryModule::new("profile-1", "library-1", &fixture.kernel);
    fixture.drain();

    let completed = fixture.report(&start.import_id).summary;
    assert_eq!(completed.state, ImportState::Completed);
    assert_eq!(completed.progress.done, 1);
    assert_eq!(completed.root_page_id, Some(root.id));
}

#[test]
fn import_preview_reports_source_failures_in_its_read_value() {
    let fixture = Fixture::new();
    let unsupported = fixture.source.path().join("document.txt");
    std::fs::write(&unsupported, "plain text").unwrap();
    let preview_failure = |path: &std::path::Path, expected| {
        let snapshot = fixture
            .library
            .read(
                &fixture.context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::ImportPreview {
                        source_path: path.display().to_string(),
                    },
                },
            )
            .unwrap();
        let LibraryReadValue::ImportPreview {
            value: ImportPreviewResult::Failed { code, message },
        } = snapshot.value
        else {
            panic!("Expected a typed preview failure")
        };
        assert_eq!(code, expected);
        assert!(!message.is_empty());
    };
    preview_failure(&unsupported, ImportPreviewFailureCode::Unsupported);
    preview_failure(
        &fixture.source.path().join("does-not-exist.md"),
        ImportPreviewFailureCode::NotFound,
    );
    #[cfg(unix)]
    {
        let unreadable = fixture.source.path().join("source-loop");
        std::os::unix::fs::symlink(&unreadable, &unreadable).unwrap();
        preview_failure(&unreadable, ImportPreviewFailureCode::Unreadable);
    }
}

#[test]
fn import_failure_isolates_items_and_retry_recovers_dependencies() {
    let fixture = Fixture::new();
    fixture.apply(
        "create_host",
        LibraryIntent::CreatePage {
            page_id: "earlier-root".into(),
            document_id: "earlier-doc".into(),
            title: "Earlier".into(),
            parent: LibraryWriteParent::Library { before: None },
        },
    );
    let start = fixture.start(ImportDestination::Library);
    let mut ids = worker::ImportIds(&start.import_id);
    let root = page(&mut ids, "root", PlanParent::Destination);
    let nested = PlanParent::Page {
        page_id: root.id.clone(),
    };
    let mut child = page(&mut ids, "with-attachment", nested.clone());
    let good = page(&mut ids, "independent", nested);
    let grandchild = page(
        &mut ids,
        "dependent",
        PlanParent::Page {
            page_id: child.id.clone(),
        },
    );
    let file_id = ids.id(IdRole::File, "missing.png");
    let resume_file_id = ids.id(IdRole::File, "resume.txt");
    child.body.push(Block::new(BlockKind::Image {
        url: format!("nodex://files/{file_id}"),
        caption: String::new(),
        width: None,
    }));
    fixture.plan(|_| {
        plan(vec![
            PlanItem::Page(root.clone()),
            PlanItem::File(PlanFile {
                id: resume_file_id,
                path: path("resume.txt"),
                name: "resume.txt".into(),
                mime: None,
                size: 3,
                origin: Origin {
                    path: path("resume.txt"),
                    ..Default::default()
                },
            }),
            PlanItem::File(PlanFile {
                id: file_id,
                path: path("missing.png"),
                name: "missing.png".into(),
                mime: None,
                size: 3,
                origin: Origin {
                    path: path("missing.png"),
                    ..Default::default()
                },
            }),
            PlanItem::Page(child.clone()),
            PlanItem::Page(grandchild.clone()),
            PlanItem::Page(good.clone()),
        ])
    });
    assert!(fixture.library.maintain_imports().unwrap());
    assert!(fixture.library.maintain_imports().unwrap());
    assert_eq!(fixture.report(&start.import_id).summary.progress.failed, 1);
    let canceled = fixture.apply(
        "cancel",
        LibraryIntent::CancelImport {
            import_id: start.import_id.clone(),
        },
    );
    assert_eq!(
        canceled.committed.value.import.unwrap().state,
        ImportState::Canceled
    );
    assert!(!fixture.library.maintain_imports().unwrap());
    assert_eq!(fixture.report(&start.import_id).summary.progress.done, 1);
    std::fs::write(fixture.source.path().join("resume.txt"), b"txt").unwrap();
    let resumed = fixture.apply(
        "resume",
        LibraryIntent::RetryImport {
            import_id: start.import_id.clone(),
        },
    );
    assert_eq!(
        resumed.committed.value.import.unwrap().state,
        ImportState::Running
    );
    assert!(fixture.library.maintain_imports().unwrap());
    let resumed_progress = fixture.report(&start.import_id).summary.progress;
    assert_eq!(resumed_progress.done, 2);
    assert_eq!(resumed_progress.failed, 0);
    fixture.drain();
    let failed = fixture.report(&start.import_id);
    assert_eq!(failed.summary.state, ImportState::Completed);
    assert_eq!(failed.summary.progress.failed, 3);
    assert_eq!(failed.failures[2].message, "Its parent was not imported");
    let roots = fixture.document_roots(root.document_id.clone());
    assert_eq!(roots.last().unwrap().0, good.id);
    let placed_first = fixture
        .kernel
        .readers()
        .read_default(move |connection| {
            Ok(connection.query_row(
                "SELECT block_id FROM library_block_placements ORDER BY rank_key LIMIT 1",
                [],
                |r| r.get::<_, String>(0),
            )?)
        })
        .unwrap();
    assert_eq!(placed_first, root.id);
    std::fs::write(fixture.source.path().join("missing.png"), b"png").unwrap();
    fixture.apply(
        "retry",
        LibraryIntent::RetryImport {
            import_id: start.import_id.clone(),
        },
    );
    fixture.drain();
    let fixed = fixture.report(&start.import_id);
    assert_eq!(fixed.summary.progress.done, 6);
    let children: Vec<_> = fixture
        .document_roots(root.document_id)
        .into_iter()
        .filter(|(_, kind)| kind == "page")
        .map(|(id, _)| id)
        .collect();
    assert_eq!(children, [child.id.clone(), good.id]);
    assert_eq!(fixed.summary.progress.failed, 0);
    assert!(fixed.failures.is_empty());
    assert_eq!(
        fixture.document_roots(child.document_id).last().unwrap().0,
        grandchild.id
    );
}

#[test]
fn import_local_authority_and_planning_failure() {
    let fixture = Fixture::new();
    for adapter in [AdapterKind::RemoteMember, AdapterKind::LoopbackHttp] {
        let context = BoundModuleContext {
            adapter,
            ..fixture.context.clone()
        };
        let request = ModuleReadRequest {
            contract_version: LIBRARY_CONTRACT_VERSION,
            read: LibraryRead::ImportPreview {
                source_path: "/missing-source".into(),
            },
        };
        let denied = fixture.library.read(&context, request).unwrap_err();
        assert_eq!(denied.code, CoreErrorCode::Unauthorized);
        let intent = fixture.start_intent(ImportDestination::Library);
        let denied = fixture
            .library
            .apply(&context, self::request("forbidden", intent))
            .unwrap_err();
        assert_eq!(denied.code, CoreErrorCode::Unauthorized);
    }
    // An Agent acting for the local Owner may import for them.
    let owner: String = fixture
        .kernel
        .writer()
        .call(|connection| {
            Ok(connection.query_row(
                "SELECT member_id FROM local_profile_members WHERE library_id = 'library-1'",
                [],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    let agent = BoundModuleContext {
        actor: Actor::Agent {
            session_id: "session:import".into(),
            run_id: None,
            on_behalf_of: owner,
        },
        ..fixture.context.clone()
    };
    let preview = fixture.library.read(
        &agent,
        ModuleReadRequest {
            contract_version: LIBRARY_CONTRACT_VERSION,
            read: LibraryRead::ImportPreview {
                source_path: fixture.source.path().to_string_lossy().into_owned(),
            },
        },
    );
    assert!(preview.is_ok(), "{preview:?}");
    let started = fixture.start(ImportDestination::Library);
    assert!(
        fixture
            .library
            .maintain_with(|_, _, _, _| Err(ImportError::unsupported("No notes found")))
            .unwrap()
    );
    let summary = fixture.report(&started.import_id).summary;
    assert_eq!(summary.state, ImportState::Failed);
    assert_eq!(summary.error.as_deref(), Some("No notes found"));
    let retry = fixture.apply(
        "retry-plan",
        LibraryIntent::RetryImport {
            import_id: started.import_id.clone(),
        },
    );
    assert_eq!(
        retry.committed.value.import.unwrap().state,
        ImportState::Planning
    );
    fixture.plan(|ids| {
        plan(vec![PlanItem::Page(page(
            ids,
            "root",
            PlanParent::Destination,
        ))])
    });
    fixture.drain();
    assert_eq!(
        fixture.report(&started.import_id).summary.state,
        ImportState::Completed
    );
}

#[test]
fn import_real_obsidian_vault_as_pages_and_books_as_database() {
    let fixture = Fixture::new();
    let source_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../nodex-import/tests/fixtures/obsidian/Research Vault")
        .canonicalize()
        .unwrap()
        .into_os_string()
        .into_string()
        .unwrap();
    let LibraryReadValue::ImportPreview {
        value: ImportPreviewResult::Ready { preview },
    } = fixture.read(LibraryRead::ImportPreview {
        source_path: source_path.clone(),
    })
    else {
        panic!("Missing Obsidian preview")
    };
    assert_eq!(preview.kind, ImportSourceKind::Obsidian);
    assert_eq!(preview.outline.name, "Research Vault");
    assert!(preview.previous.is_empty());
    let books_suggestion = preview
        .outline
        .root
        .children
        .iter()
        .find(|node| node.title == "Books")
        .and_then(|node| node.database.as_ref())
        .expect("Books can become a Database");
    assert!(books_suggestion.keeps_folder_page);

    let nested = |page_id: &str| {
        fixture.children(LibraryNavigationParent::Page {
            page_id: page_id.to_owned(),
        })
    };
    let page = |children: &[LibraryNavigationNode], name: &str| {
        children
            .iter()
            .find_map(|node| match node {
                LibraryNavigationNode::Page { page_id, title, .. } if title == name => {
                    Some(page_id.clone())
                }
                _ => None,
            })
            .unwrap_or_else(|| panic!("Missing nested Page {name}"))
    };
    for (operation, mode) in [
        ("vault_pages", ImportContainerMode::Pages),
        ("vault_books", ImportContainerMode::Database),
    ] {
        let started = fixture
            .apply(
                operation,
                LibraryIntent::StartImport {
                    source_path: source_path.clone(),
                    source_kind: preview.kind,
                    destination: ImportDestination::Library,
                    options: ImportOptions {
                        modes: [("Books".to_owned(), mode)].into(),
                        skipped: ["Templates".to_owned()].into(),
                    },
                },
            )
            .committed
            .value
            .import
            .unwrap();
        fixture.drain();
        let report = fixture.report(&started.import_id);
        assert_eq!(report.summary.state, ImportState::Completed, "{report:?}");
        assert!(report.failures.is_empty(), "{:?}", report.failures);
        assert_eq!(report.summary.progress.done, report.summary.progress.total);
        let root = report.summary.root_page_id.unwrap();
        let roots = fixture.children(LibraryNavigationParent::Library);
        assert!(matches!(
            roots.first(),
            Some(LibraryNavigationNode::Page { page_id, title, .. })
                if page_id == &root && title == "Research Vault"
        ));

        let LibraryReadValue::PageDraftProjection { value: root_draft } =
            fixture.read(LibraryRead::PageDraftProjection {
                page_id: root.clone(),
            })
        else {
            panic!("Missing Research Vault body")
        };
        assert!(root_draft.page_files.files.iter().any(|item| {
            item.body_count > 0
                && item.attachment.is_none()
                && item.file.default_name == "pixel.png"
                && item.file.mime_type == "image/png"
        }));

        let top_level = nested(&root);
        let fieldwork = nested(&page(&top_level, "Fieldwork"));
        let fieldwork_titles: Vec<_> = fieldwork
            .iter()
            .filter_map(|node| match node {
                LibraryNavigationNode::Page { title, .. } => Some(title.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(fieldwork_titles, ["Surveys", "Site 2", "Site 10"]);

        let site = page(&fieldwork, "Site 2");
        let LibraryReadValue::PageContent { value: index } =
            fixture.read(LibraryRead::PageContent {
                page_id: page(&top_level, "Index"),
            })
        else {
            panic!("Missing Index body")
        };
        assert!(index.references.iter().any(|reference| matches!(
            reference,
            LibraryContentReference::Page { target_page_id, presentation: LibraryPageReferencePresentation::Mention, .. }
                if target_page_id == &site
        )));
        let LibraryReadValue::PageDraftProjection { value: draft } =
            fixture.read(LibraryRead::PageDraftProjection {
                page_id: site.clone(),
            })
        else {
            panic!("Missing Site 2 body")
        };
        let heading = draft
            .body_blocks
            .iter()
            .find(|block| {
                block.spans.iter().any(|span| {
                    draft.body_markdown[span.start..span.end].starts_with("# First Visit")
                })
            })
            .expect("Site 2 has its First Visit heading");
        let heading_url = format!("nodex://pages/{site}#{}", heading.block_id);
        assert!(index.body_markdown.contains(&heading_url));
        assert!(draft.page_files.files.iter().any(|item| {
            item.body_count > 0
                && item.file.default_name == "pixel.png"
                && item.file.mime_type == "image/png"
        }));

        let books_id = page(&top_level, "Books");
        let books = nested(&books_id);
        if mode == ImportContainerMode::Database {
            assert!(!top_level.iter().any(|node| match node {
                LibraryNavigationNode::Database { title, .. } => title == "Books",
                LibraryNavigationNode::Page { title, page_id, .. } => {
                    title == "Archive" || (title == "Books" && page_id != &books_id)
                }
                _ => false,
            }));
            let [
                LibraryNavigationNode::Database {
                    title,
                    default_view_id,
                    ..
                },
                LibraryNavigationNode::Page { title: archive, .. },
            ] = books.as_slice()
            else {
                panic!("Expected a Database followed by the Archive Page under Books");
            };
            assert_eq!(title, "Books");
            assert_eq!(archive, "Archive");
            let LibraryReadValue::PageContent { value: books_note } =
                fixture.read(LibraryRead::PageContent { page_id: books_id })
            else {
                panic!("Missing Books folder note");
            };
            assert!(
                books_note
                    .body_markdown
                    .contains("The bookshelf folder note.")
            );
            assert_obsidian_books_rows(&fixture, default_view_id.clone());
        } else {
            assert_eq!(books.len(), 6);
            assert!(matches!(
                &books[1..3],
                [LibraryNavigationNode::Page { title: first, .. },
                 LibraryNavigationNode::Page { title: second, .. }]
                    if first == "Atlas 2" && second == "Atlas 10"
            ));
        }
    }

    let LibraryReadValue::Files { value } = fixture.read(LibraryRead::Files {
        query: Some("Portable sketch-inline-image.png".to_owned()),
        lifecycle: LibraryFileLifecycle::Live,
        usage: LibraryFileUsageFilter::All,
        cursor: None,
        limit: None,
    }) else {
        panic!("Missing Library Files")
    };
    assert!(value.items.iter().any(|file| {
        file.default_name == "Portable sketch-inline-image.png"
            && file.mime_type == "image/png"
            && file.byte_length > 0
    }));
}

fn assert_obsidian_books_rows(fixture: &Fixture, view_id: String) {
    let database = crate::database::DatabaseModule::new("profile-1", "library-1", &fixture.kernel);
    let read = |read| {
        database
            .read(
                &fixture.context,
                ModuleReadRequest {
                    contract_version: DATABASE_CONTRACT_VERSION,
                    read,
                },
            )
            .unwrap()
            .value
    };
    let DatabaseReadValue::ViewWindow { value: books } = read(DatabaseRead::ViewWindow {
        target: DatabaseViewReadTarget::View { view_id },
        search_query: None,
        window: Default::default(),
        group_scope: None,
    }) else {
        panic!("Missing Books View")
    };
    let DatabaseReadValue::PropertyWindow { properties } = read(DatabaseRead::PropertyWindow {
        data_source_id: books.data_source_id,
        window: Default::default(),
    }) else {
        panic!("Missing Books Properties")
    };
    let rating = properties
        .items
        .iter()
        .find(|property| property.name == "rating")
        .unwrap();
    let status = properties
        .items
        .iter()
        .find(|property| property.system_role == Some(DatabasePropertySystemRole::Status))
        .expect("Books has the built-in Status Property");
    assert_eq!(books.rows.items.len(), 5);
    let stages: std::collections::BTreeMap<_, _> = books
        .rows
        .items
        .iter()
        .map(|row| {
            let stage = row.database_values[&status.property_id].as_str().unwrap();
            (row.title.as_str(), stage)
        })
        .collect();
    assert_eq!(
        stages,
        [
            ("Atlas 2", "doing"),
            ("Atlas 10", "done"),
            ("Field Guide", "plan"),
            ("Island", "review"),
            ("Watershed", "canceled"),
        ]
        .into(),
    );
    for (title, expected_rating) in [("Atlas 2", 4.5), ("Atlas 10", 4.0)] {
        let row = books
            .rows
            .items
            .iter()
            .find(|row| row.title == title)
            .unwrap();
        assert_eq!(
            row.database_values
                .get(&rating.property_id)
                .and_then(serde_json::Value::as_f64),
            Some(expected_rating)
        );
    }
}

#[test]
fn import_keeps_source_timestamps_in_the_store_canonical_form() {
    let fixture = Fixture::new();
    let started = fixture.start(ImportDestination::Library);
    fixture.plan(|ids| {
        let mut root = page(ids, "root", PlanParent::Destination);
        root.origin.created = Some("2024-01-07T20:10:00+08:00".into());
        root.origin.updated = Some("2024-01-07T12:10:00".into());
        plan(vec![PlanItem::Page(root)])
    });
    fixture.drain();
    assert_eq!(
        fixture.report(&started.import_id).summary.state,
        ImportState::Completed
    );
    let (created, updated) = fixture
        .kernel
        .writer()
        .call(|connection| {
            crate::infrastructure::store_validation::validate_current_store(connection)?;
            Ok(connection.query_row(
                "SELECT source_created_at, source_updated_at FROM library_import_items",
                [],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                    ))
                },
            )?)
        })
        .unwrap();
    assert_eq!(created.as_deref(), Some("2024-01-07T12:10:00.000Z"));
    assert_eq!(updated, None);
}
