use std::collections::BTreeMap;

use super::*;
use crate::document::{BlockDocumentSchema, materialize_decoded_document};
use crate::infrastructure::document_repository::DocumentReadRepository;
use crate::infrastructure::sqlite::open_writer;

const NOW: &str = "2026-10-31T08:30:00.000Z";
const STALE: &str = r"Hello\, a (b) c\. (add it\, they) agree\!";

fn predecessor() -> (nodex_platform::test_support::TempDir, Connection) {
    open_fixture(include_bytes!("../../tests/fixtures/store-v199.db"))
}

fn open_fixture(bytes: &[u8]) -> (nodex_platform::test_support::TempDir, Connection) {
    let home = nodex_platform::test_support::tempdir().unwrap();
    let path = home.path().join("nodex.db");
    nodex_platform::private_fs::write(&path, bytes).unwrap();
    let connection = open_writer(&path).unwrap();
    (home, connection)
}

/// Storage-shape fixture: create retained heads with canonical Yrs authority and
/// stale text only. Their Block identity is already indexed by an owned Document.
fn plant_retained_heads(
    connection: &Connection,
    input_markdown: &str,
    stored_markdown: &str,
    derivation: i64,
) {
    let library: String = connection
        .query_row("SELECT id FROM libraries LIMIT 1", [], |r| r.get(0))
        .unwrap();
    let indexed_id: String = connection
        .query_row(
            "SELECT block_id FROM document_block_index LIMIT 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let page = crate::document::prepare_page_yjs_genesis_with_content(
        "document:serializer:seed",
        &[],
        input_markdown,
        &mut || indexed_id.clone(),
    )
    .unwrap();
    assert_ne!(
        page.materialization.markdown, stored_markdown,
        "fixture must require a serializer rebuild with either writer"
    );
    for schema in [
        BlockDocumentSchema::PageV4,
        BlockDocumentSchema::SyncedBlockV3,
        BlockDocumentSchema::ReusableTemplateV3,
    ] {
        let metadata = crate::document::schema_metadata(schema);
        let owner = metadata.owner_type.as_str();
        let id = format!("document:serializer:{owner}");
        let genesis = crate::document::prepare_yjs_clone_genesis(
            &id,
            owner,
            schema,
            None,
            &page.materialization.block_tree,
        )
        .unwrap();
        let value = &genesis.materialization;
        connection.execute(
            "INSERT INTO documents(id,library_id,generation,head_seq,schema_key,schema_version,state_vector,state_hash,readiness,authority,created_at,updated_at,sync_engine) VALUES (?1,?2,1,0,?3,?4,?5,'','ready','ydoc_primary',?6,?6,'yjs')",
            params![id,library,schema.schema_key(),schema.schema_version(),genesis.state_vector_v1,NOW],
        ).unwrap();
        connection.execute(
            "INSERT INTO document_snapshots(document_id,generation,snapshot_seq,state_vector,snapshot_update,snapshot_hash,schema_version,created_at) VALUES (?1,1,0,?2,?3,?4,?5,?6)",
            params![id,genesis.state_vector_v1,genesis.update_v1,crate::document::sha256(&genesis.update_v1),schema.schema_version(),NOW],
        ).unwrap();
        let title = serde_json::to_string(&value.rich_title).unwrap();
        connection.execute(
            "INSERT INTO document_materializations(document_id,generation,projected_seq,schema_version,title,title_rich_json,title_rich_hash,markdown,plain_text,preview,block_tree_json,references_json,asset_refs_json,updated_at,materialization_derivation_version) VALUES (?1,1,0,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
            params![id,schema.schema_version(),value.title,title,crate::document::sha256(title.as_bytes()),stored_markdown,value.plain_text,value.preview,serde_json::to_string(&value.block_tree).unwrap(),serde_json::to_string(&value.references).unwrap(),serde_json::to_string(&value.asset_refs).unwrap(),NOW,derivation],
        ).unwrap();
    }
}

fn plant_inbox_snapshot(connection: &Connection) -> (String, String, String) {
    use crate::workspace::inbox_content::MessageContent;
    let (page, library): (String, String) = connection
        .query_row(
            "SELECT block_id,library_id FROM pages ORDER BY block_id LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    connection.execute("INSERT INTO inbox_entries(page_id,library_id,seq,submitted_at,source_kind,updated_at) VALUES (?1,?2,1,?3,'user',?3)",params![page,library,NOW]).unwrap();
    let content = MessageContent {
        markdown: format!("{STALE}\n\n![<div>](nodex://files/frozen)"),
        images: vec![
            nodex_core_contracts::inbox::ProjectWorkspaceInboxMessageImage {
                source: "nodex://files/frozen".into(),
                file_id: "frozen".into(),
                content_hash: "a".repeat(64),
            },
        ],
    };
    let mut frozen: crate::workspace::FrozenSuggestionInput = serde_json::from_value(
        v194_inbox_frozen_input(connection, &library, &page, content, 0).unwrap(),
    )
    .unwrap();
    // The old Agent body is an equivalent exact spelling, independent of the live Page.
    let expected_body = frozen.input.body.clone();
    frozen.input.body = frozen.input.body.replacen("Hello,", r"Hello\,", 1);
    let basis = serde_json::to_string(&vec![frozen.input.basis.clone()]).unwrap();
    let inputs = serde_json::to_string(&vec![frozen]).unwrap();
    connection.execute("INSERT INTO inbox_suggestion_requests(request_id,library_id,mode,state,basis_json,created_at,updated_at,inputs_json) VALUES ('request:serializer',?1,'auto','pending',?2,?3,?3,?4)",params![library,basis,NOW,inputs]).unwrap();
    connection.execute("INSERT INTO inbox_suggestion_request_pages(request_id,page_id,position) VALUES ('request:serializer',?1,0)",[&page]).unwrap();
    for (proposal, value) in [
        ("proposal:serializer", basis.clone()),
        (
            "proposal:stale",
            json!([{"page_id":page,"content_hash":"0".repeat(64)}]).to_string(),
        ),
    ] {
        connection.execute("INSERT INTO inbox_proposals(proposal_id,library_id,origin,state,action_json,summary,basis_json,created_at,updated_at) VALUES (?1,?2,'user','open','{\"type\":\"keep\"}','Keep',?3,?4,?4)",params![proposal,library,value,NOW]).unwrap();
    }
    connection.execute("INSERT INTO inbox_handoffs(proposal_id,store_epoch,final_text,launch_id,message_id) SELECT 'proposal:serializer',store_epoch,?1,'launch:serializer','message:serializer' FROM block_store_metadata WHERE id=1",[format!("Authored dispatch\n> {STALE}")]).unwrap();
    (page, basis, expected_body)
}

fn rows(connection: &Connection, query: &str) -> Vec<Vec<rusqlite::types::Value>> {
    let mut statement = connection.prepare(query).unwrap();
    let columns = statement.column_count();
    statement
        .query_map([], |row| (0..columns).map(|i| row.get(i)).collect())
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

/// Compare all durable tables, including FTS backing tables, execution receipts,
/// immutable history, File bindings, recovery packages, indexes and timestamps.
/// Later upgrades change Session ordering and work state; their migration tests cover those tables.
const STRUCTURAL_UPGRADES_AFTER_SERIALIZER: &str = "'project_sessions','workspace_sidebar_lanes','workspace_sidebar_positions','managed_chats','nodex_decision_runs','coordinator','coordinator_managed_sessions','coordinator_work_events','coordinator_event_batches','inbox_routing_deliveries'";

/// Tables, and planner statistics for them, that the serializer upgrade must leave intact.
fn unaffected(connection: &Connection) -> BTreeMap<String, Vec<Vec<rusqlite::types::Value>>> {
    let tables = connection.prepare(&format!("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('document_materializations','core_store_migration_history','inbox_suggestion_requests','inbox_proposals','core_automation_firings',{STRUCTURAL_UPGRADES_AFTER_SERIALIZER}) ORDER BY name")).unwrap().query_map([],|r|r.get::<_,String>(0)).unwrap().collect::<rusqlite::Result<Vec<_>>>().unwrap();
    tables
        .into_iter()
        .map(|name| {
            // The link's original fields are unchanged; report columns first appear in v203.
            let columns = if name == "project_session_pages" {
                "session_id,page_id,linked_at"
            } else {
                "*"
            };
            let count = connection
                .prepare(&format!("SELECT {columns} FROM \"{name}\""))
                .unwrap()
                .column_count();
            let order = (1..=count)
                .map(|n| n.to_string())
                .collect::<Vec<_>>()
                .join(",");
            let only_stable = if name.starts_with("sqlite_stat") {
                format!(" WHERE tbl NOT IN ({STRUCTURAL_UPGRADES_AFTER_SERIALIZER})")
            } else {
                String::new()
            };
            let values = rows(
                connection,
                &format!("SELECT {columns} FROM \"{name}\"{only_stable} ORDER BY {order}"),
            );
            (name, values)
        })
        .collect()
}

#[test]
fn serializer_upgrade_rebuilds_exact_text_without_content_or_identity_changes() {
    let (home, mut connection) = predecessor();
    plant_retained_heads(&connection, STALE, STALE, 4);
    let (page, old_basis, expected_body) = plant_inbox_snapshot(&connection);
    assert_eq!(validate_profile_clone_source(&connection).unwrap(), 199);
    let before = unaffected(&connection);
    assert!(!before["document_block_index"].is_empty());
    assert!(!before["block_search_units"].is_empty());
    assert!(!before["document_versions"].is_empty());
    let fields = "SELECT document_id,generation,projected_seq,schema_version,title,title_rich_json,title_rich_hash,plain_text,preview,block_tree_json,references_json,asset_refs_json,updated_at FROM document_materializations ORDER BY document_id";
    let materializations = rows(&connection, fields);
    let request_fields = rows(
        &connection,
        "SELECT request_id,state,created_at,updated_at,generation FROM inbox_suggestion_requests",
    );
    let proposal_fields = rows(
        &connection,
        "SELECT proposal_id,revision,state,created_at,updated_at FROM inbox_proposals ORDER BY proposal_id",
    );
    let expected = DocumentReadRepository::new(&connection)
        .live_yjs_heads()
        .unwrap()
        .into_iter()
        .map(|head| {
            let repository = DocumentReadRepository::new(&connection);
            let snapshot = repository
                .latest_snapshot(&head.id, head.generation, head.head_seq)
                .unwrap()
                .unwrap();
            let mut engine = crate::document::YrsDocumentEngine::from_full_state_v1(
                &head.id,
                &snapshot.snapshot_update,
            )
            .unwrap();
            for update in repository
                .updates_between(
                    &head.id,
                    head.generation,
                    snapshot.snapshot_seq,
                    head.head_seq,
                )
                .unwrap()
            {
                let candidate = engine.prepare_update_v1(&update.update_blob).unwrap();
                engine.commit_candidate(candidate).unwrap();
            }
            let schema =
                BlockDocumentSchema::from_identity(&head.schema_key, head.schema_version).unwrap();
            let decoded =
                crate::document::decode_block_document(engine.document(), schema).unwrap();
            (
                head.id,
                materialize_decoded_document(&decoded).unwrap().markdown,
            )
        })
        .collect::<BTreeMap<_, _>>();
    let epoch = crate::document::read_store_epoch(&connection).unwrap();
    let stale_etag = crate::document::mint_document_projection_etags(
        &connection,
        None,
        &epoch,
        "document:serializer:page",
        json!([]),
        STALE,
    )
    .unwrap()
    .1;
    // The serializer's preservation contract is checked at its own migration boundary;
    // later steps may backfill workflow schema or retire rebuildable delivery evidence.
    with_schema_rebuild_transaction(&mut connection, |c| {
        migrate_markdown_serialization(
            c,
            &MigrationContext {
                source_revision: 199,
                target_revision: 200,
                backup_name: "serializer-fixture.db".into(),
                source_schema_fingerprint: published_format(199)?.schema_fingerprint,
                target_schema_fingerprint: published_format(200)?.schema_fingerprint,
                completed_at_unix_ms: 1,
            },
        )
    })
    .unwrap();
    assert_eq!(unaffected(&connection), before);
    let prepared = prepare_profile_store(&mut connection, home.path()).unwrap();
    assert_eq!(prepared.migrated_from_version, Some(200));
    assert_eq!(prepared.schema_version, CURRENT_STORE_REVISION);
    assert_eq!(rows(&connection, fields), materializations);
    assert_eq!(
        rows(
            &connection,
            "SELECT request_id,state,created_at,updated_at,generation FROM inbox_suggestion_requests"
        ),
        request_fields
    );
    assert_eq!(
        rows(
            &connection,
            "SELECT proposal_id,revision,state,created_at,updated_at FROM inbox_proposals ORDER BY proposal_id"
        ),
        proposal_fields
    );
    for head in DocumentReadRepository::new(&connection)
        .live_yjs_heads()
        .unwrap()
    {
        let row = DocumentReadRepository::new(&connection)
            .materialization(&head.id)
            .unwrap()
            .unwrap();
        assert_eq!(row.markdown, expected[&head.id]);
    }
    let row = DocumentReadRepository::new(&connection)
        .materialization("document:serializer:page")
        .unwrap()
        .unwrap();
    let actual_etag = crate::document::mint_document_projection_etags(
        &connection,
        None,
        &epoch,
        &row.document_id,
        row.rich_title.clone(),
        &row.markdown,
    )
    .unwrap()
    .1;
    let expected_etag = crate::document::mint_document_projection_etags(
        &connection,
        None,
        &epoch,
        &row.document_id,
        row.rich_title,
        &expected[&row.document_id],
    )
    .unwrap()
    .1;
    assert_eq!(actual_etag, expected_etag);
    assert_ne!(actual_etag, stale_etag);
    let saved: String = connection.query_row("SELECT inputs_json FROM inbox_suggestion_requests WHERE request_id='request:serializer'",[],|r|r.get(0)).unwrap();
    let frozen: Vec<crate::workspace::FrozenSuggestionInput> =
        serde_json::from_str(&saved).unwrap();
    let canonical = nodex_markdown::write(
        &nodex_markdown::read(
            &format!("{STALE}\n\n![<div>](nodex://files/frozen)"),
            nodex_markdown::ReadOptions::EXACT,
        )
        .unwrap(),
    );
    assert_eq!(frozen[0].content.markdown, canonical);
    assert_eq!(frozen[0].input.body, expected_body);
    assert_eq!(frozen[0].content.images[0].content_hash, "a".repeat(64));
    assert_eq!(
        frozen[0].input.basis.content_hash,
        frozen[0].content.fingerprint()
    );
    let new_basis = serde_json::to_value(vec![frozen[0].input.basis.clone()]).unwrap();
    assert_ne!(
        serde_json::from_str::<Value>(&old_basis).unwrap(),
        new_basis
    );
    for query in [
        "SELECT basis_json FROM inbox_suggestion_requests WHERE request_id='request:serializer'",
        "SELECT basis_json FROM inbox_proposals WHERE proposal_id='proposal:serializer'",
    ] {
        assert_eq!(
            serde_json::from_str::<Value>(
                &connection
                    .query_row(query, [], |r| r.get::<_, String>(0))
                    .unwrap()
            )
            .unwrap(),
            new_basis
        );
    }
    assert_eq!(
        connection
            .query_row(
                "SELECT basis_json FROM inbox_proposals WHERE proposal_id='proposal:stale'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
        json!([{"page_id":page,"content_hash":"0".repeat(64)}]).to_string()
    );
    crate::document::integrity::validate_restore_documents(&connection).unwrap();
    let backups = fs::read_dir(home.path().join("backups")).unwrap().count();
    let all_current = rows(
        &connection,
        "SELECT * FROM document_materializations ORDER BY document_id",
    );
    let after_upgrades = unaffected(&connection);
    drop(connection);
    let mut connection = open_writer(&home.path().join("nodex.db")).unwrap();
    assert_eq!(
        prepare_profile_store(&mut connection, home.path())
            .unwrap()
            .migrated_from_version,
        None
    );
    assert_eq!(
        rows(
            &connection,
            "SELECT * FROM document_materializations ORDER BY document_id"
        ),
        all_current
    );
    assert_eq!(unaffected(&connection), after_upgrades);
    assert_eq!(
        fs::read_dir(home.path().join("backups")).unwrap().count(),
        backups
    );
    assert_eq!(connection.query_row("SELECT count(*) FROM core_store_migration_history WHERE source_revision=199 AND target_revision=200",[],|r|r.get::<_,i64>(0)).unwrap(),1);
}

#[test]
fn serializer_preflight_rejects_frozen_content_and_unaffected_projection_corruption() {
    for mutation in [
        "UPDATE document_materializations SET plain_text='Different content' WHERE document_id LIKE 'document:serializer:%'",
        "UPDATE inbox_suggestion_requests SET inputs_json=json_set(inputs_json,'$[0].content.markdown','Different content')",
        "UPDATE inbox_suggestion_requests SET inputs_json=json_set(inputs_json,'$[0].input.body','Different content')",
    ] {
        let (home, mut connection) = predecessor();
        plant_retained_heads(&connection, STALE, STALE, 4);
        plant_inbox_snapshot(&connection);
        connection.execute(mutation, []).unwrap();
        assert_eq!(
            validate_profile_clone_source(&connection).unwrap_err().code,
            StoreErrorCode::StoreCorrupt
        );
        assert_eq!(
            prepare_profile_store(&mut connection, home.path())
                .unwrap_err()
                .code,
            StoreErrorCode::StoreCorrupt
        );
        assert_eq!(
            connection
                .query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            199
        );
        assert!(!home.path().join("backups").exists());
    }
}

#[test]
fn serializer_failure_rolls_back_inbox_text_document_text_and_revision_together() {
    let (home, mut connection) = predecessor();
    plant_retained_heads(&connection, STALE, STALE, 4);
    plant_inbox_snapshot(&connection);
    let before = rows(
        &connection,
        "SELECT * FROM document_materializations ORDER BY document_id",
    );
    let inbox = rows(&connection, "SELECT * FROM inbox_suggestion_requests");
    let history = rows(
        &connection,
        "SELECT * FROM core_store_migration_history ORDER BY target_revision",
    );
    connection.execute_batch("CREATE TRIGGER reject_serializer BEFORE UPDATE ON document_materializations BEGIN SELECT RAISE(ABORT,'serializer failure'); END").unwrap();
    let format = published_format(199).unwrap();
    let result = with_schema_rebuild_transaction(&mut connection, |transaction| {
        migrate_markdown_serialization(
            transaction,
            &MigrationContext {
                source_revision: 199,
                target_revision: 200,
                backup_name: "rollback.db".into(),
                source_schema_fingerprint: format.schema_fingerprint,
                target_schema_fingerprint: format.schema_fingerprint,
                completed_at_unix_ms: 1_793_145_600_000,
            },
        )
    });
    assert!(result.is_err());
    assert_eq!(
        rows(
            &connection,
            "SELECT * FROM document_materializations ORDER BY document_id"
        ),
        before
    );
    assert_eq!(
        rows(&connection, "SELECT * FROM inbox_suggestion_requests"),
        inbox
    );
    assert_eq!(
        rows(
            &connection,
            "SELECT * FROM core_store_migration_history ORDER BY target_revision"
        ),
        history
    );
    assert_eq!(
        connection
            .query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        199
    );
    connection
        .execute_batch("DROP TRIGGER reject_serializer")
        .unwrap();
    prepare_profile_store(&mut connection, home.path()).unwrap();
}

#[test]
fn skill_mention_migration_preserves_the_predecessors_literal_directives() {
    let (home, mut connection) = predecessor();
    prepare_profile_store(&mut connection, home.path()).unwrap();
    rewind_quiet_automation_runs(&connection).unwrap();
    connection.pragma_update(None, "user_version", 207).unwrap();
    connection
        .execute(
            "DELETE FROM core_store_migration_history WHERE target_revision>207",
            [],
        )
        .unwrap();
    connection
        .execute(
            "UPDATE document_materializations SET materialization_derivation_version=5",
            [],
        )
        .unwrap();
    let literal = r#"Example :skill{name="review"} with $5 and $HOME."#;
    let escaped = r#"Example \:skill{name="review"} with $5 and $HOME."#;
    plant_retained_heads(&connection, escaped, literal, 5);

    assert_eq!(validate_profile_clone_source(&connection).unwrap(), 207);
    let before = rows(
        &connection,
        "SELECT document_id,block_tree_json,plain_text FROM document_materializations ORDER BY document_id",
    );
    let prepared = prepare_profile_store(&mut connection, home.path()).unwrap();
    assert_eq!(prepared.migrated_from_version, Some(207));
    let after = rows(
        &connection,
        "SELECT document_id,block_tree_json,plain_text FROM document_materializations ORDER BY document_id",
    );
    assert_eq!(after, before);
    let repository = DocumentReadRepository::new(&connection);
    for head in repository
        .live_yjs_heads()
        .unwrap()
        .into_iter()
        .filter(|head| head.id.starts_with("document:serializer:"))
    {
        let markdown = repository
            .materialization(&head.id)
            .unwrap()
            .unwrap()
            .markdown;
        assert_eq!(markdown, escaped);
    }
}

#[test]
fn inline_color_projection_upgrade_preserves_collaborative_state() {
    let (home, mut connection) = predecessor();
    prepare_profile_store(&mut connection, home.path()).unwrap();
    super::rewind_inbox_tidy_to_v229(&connection).unwrap();
    connection.pragma_update(None, "user_version", 228).unwrap();
    connection
        .execute(
            "DELETE FROM core_store_migration_history WHERE target_revision>228",
            [],
        )
        .unwrap();
    connection
        .execute(
            "UPDATE document_materializations SET materialization_derivation_version=6",
            [],
        )
        .unwrap();

    let colored = r#":span[Highlight]{color="red" background="yellow"}more"#;
    let uncolored = "Highlightmore";
    plant_retained_heads(&connection, colored, uncolored, 6);
    connection
        .execute(
            "UPDATE document_materializations SET plain_text=?1, preview=?1,
             block_tree_json = json_set(block_tree_json,
             '$[0].content[0].styles.textColor', json('{\"stringValue\":\"red\"}'),
             '$[0].content[0].styles.backgroundColor', json('{\"stringValue\":\"yellow\"}'))
             WHERE document_id LIKE 'document:serializer:%'",
            [uncolored],
        )
        .unwrap();

    assert_eq!(validate_profile_clone_source(&connection).unwrap(), 228);
    let snapshot_query =
        "SELECT * FROM document_snapshots ORDER BY document_id, generation, snapshot_seq";
    let snapshots = rows(&connection, snapshot_query);
    let prepared = prepare_profile_store(&mut connection, home.path()).unwrap();
    assert_eq!(prepared.migrated_from_version, Some(228));
    validate_restore_documents(&connection).unwrap();
    assert_eq!(rows(&connection, snapshot_query), snapshots);

    let repository = DocumentReadRepository::new(&connection);
    for owner in ["page", "synced_block_source", "reusable_template_source"] {
        let row = repository
            .materialization(&format!("document:serializer:{owner}"))
            .unwrap()
            .unwrap();
        assert_eq!(row.markdown, colored);
        assert_eq!(
            row.block_tree[0]["content"][0]["styles"],
            json!({"backgroundColor":"yellow", "textColor":"red"})
        );
    }
}

/// This Store passed the original inline color upgrade. Its Yrs heads and
/// Markdown are current, but the two adjacent runs still share one text token.
fn color_predecessor() -> (nodex_platform::test_support::TempDir, Connection) {
    open_fixture(include_bytes!("../../tests/fixtures/store-v231.db"))
}

#[test]
fn upgrades_prior_color_migrations_without_touching_document_history() {
    for revision in [229, 231] {
        let (home, mut connection) = color_predecessor();
        if revision == 229 {
            rewind_inbox_tidy_to_v229(&connection).unwrap();
            connection
                .pragma_update(None, "user_version", revision)
                .unwrap();
            connection
                .execute(
                    "DELETE FROM core_store_migration_history WHERE target_revision>229",
                    [],
                )
                .unwrap();
        }
        let durable =
            "SELECT document_id,generation,projected_seq,block_tree_json,markdown,updated_at
                       FROM document_materializations ORDER BY document_id";
        let before = rows(&connection, durable);
        assert_eq!(
            validate_profile_clone_source(&connection).unwrap(),
            revision
        );
        let prepared = prepare_profile_store(&mut connection, home.path()).unwrap();
        assert_eq!(prepared.migrated_from_version, Some(revision));
        assert_eq!(rows(&connection, durable), before);
        validate_restore_documents(&connection).unwrap();
        let row = DocumentReadRepository::new(&connection)
            .materialization("document:serializer:page")
            .unwrap()
            .unwrap();
        assert_eq!(row.plain_text, "Highlight more");
        assert_eq!(row.preview, row.plain_text);
        assert_eq!(
            prepare_profile_store(&mut connection, home.path())
                .unwrap()
                .migrated_from_version,
            None
        );
        connection.execute(
            "UPDATE document_materializations SET plain_text='Highlightmore', preview='Highlightmore'
             WHERE document_id='document:serializer:page'",
            [],
        ).unwrap();
        assert_eq!(
            validate_restore_documents(&connection).unwrap_err().code,
            StoreErrorCode::StoreCorrupt
        );
    }
}

#[test]
fn color_repair_rejects_mixed_or_unrelated_projections_before_backup() {
    for mutation in [
        "preview='Highlight more'",
        "plain_text='unrelated'",
        "markdown='unrelated'",
    ] {
        let (home, mut connection) = color_predecessor();
        connection.execute(
            &format!("UPDATE document_materializations SET {mutation} WHERE document_id='document:serializer:page'"),
            [],
        ).unwrap();
        assert_eq!(
            prepare_profile_store(&mut connection, home.path())
                .unwrap_err()
                .code,
            StoreErrorCode::StoreCorrupt
        );
        assert!(!home.path().join("backups").exists());
    }
}
