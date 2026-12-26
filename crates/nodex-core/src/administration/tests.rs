use nodex_platform::private_fs::symlink;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

use nodex_core_contracts::administration::{
    BackupJobPhase, BackupJobState, BackupTrigger, MaintenanceTask, SchemaOwner,
    StoreAdministrationEvent, StoreAdministrationIntent, StoreAdministrationRead,
    StoreAdministrationReadValue, StoreIntegrity, StoreReadiness,
};
use nodex_core_contracts::collection::CollectionWindowRequest;
use nodex_core_contracts::{
    AdapterKind, BoundModuleContext, CoreErrorCode, LibraryId, ModuleApplyRequest,
    ModuleReadRequest, ProfileId, STORE_ADMINISTRATION_CONTRACT_VERSION, StoreEpoch,
};
use nodex_platform::test_support::TempDir;

use crate::infrastructure::schema::CURRENT_STORE_REVISION;
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode, with_immediate_transaction};
use crate::infrastructure::store::SqliteStoreKernel;

use super::StoreAdministrationModule;

const PROFILE_ID: &str = "profile:administration-test";
const LIBRARY_ID: &str = "library:administration-test";
const STORE_EPOCH: &str = "epoch:administration-test";

fn write_execution(home: &Path, contents: &[u8]) {
    nodex_platform::private_fs::create_dir_all(home.join("agent-runtime/.writer.lock")).unwrap();
    nodex_platform::private_fs::write(home.join("agent-runtime/agent-runtime.sqlite"), contents)
        .unwrap();
}

#[test]
fn content_backups_restore_assets_without_reading_or_replacing_execution() {
    for legacy in [false, true] {
        let fixture = Fixture::new();
        nodex_platform::private_fs::create_dir_all(fixture.home().join("assets")).unwrap();
        nodex_platform::private_fs::write(
            fixture.home().join("assets/content.bin"),
            b"captured content",
        )
        .unwrap();
        write_execution(fixture.home(), b"busy execution at capture");
        let created = fixture.create_backup("backup:content-only", None, true);
        let backup_id = created.committed.value.backup_id.unwrap();
        let published = fixture.home().join("backups").join(&backup_id);
        assert!(!published.join("agent-runtime").exists());
        let manifest_path = published.join("manifest.json");
        let mut manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(&manifest_path).unwrap()).unwrap();
        assert!(manifest.get("executionBytes").is_none());
        assert!(
            manifest["integrityEvidence"]
                .get("executionTreeSha256")
                .is_none()
        );
        if legacy {
            manifest["version"] = serde_json::json!(4);
            manifest["executionBytes"] = serde_json::json!(999);
            manifest["totalBytes"] =
                serde_json::json!(manifest["totalBytes"].as_u64().unwrap() + 999);
            // Deliberately invalid old execution evidence is not content evidence.
            manifest["integrityEvidence"]["executionTreeSha256"] =
                serde_json::json!("obsolete digest");
            nodex_platform::private_fs::write(
                &manifest_path,
                serde_json::to_vec(&manifest).unwrap(),
            )
            .unwrap();
            nodex_platform::private_fs::create_dir(published.join("agent-runtime")).unwrap();
            symlink(
                fixture.home().join("agent-runtime"),
                published.join("agent-runtime/current-runtime-alias"),
            )
            .unwrap();
            nodex_platform::private_fs::write(
                published.join("agent-runtime/agent-runtime.sqlite"),
                b"invalid legacy execution database",
            )
            .unwrap();
        }
        let record = super::backup::list_backup_inventory(fixture.home())
            .unwrap()
            .remove(0)
            .record;
        assert_eq!(record.backup_id, backup_id);
        // Cloning consumes the same published content, never its execution subtree.
        let parent = tempfile::tempdir().unwrap();
        let target = parent.path().join("cloned");
        let prepared = super::prepare_profile_clone(super::ProfileCloneRequest {
            source_profile_home: fixture.home().to_path_buf(),
            target_profile_home: target.clone(),
            backup: super::ProfileCloneBackupSelection::Id(backup_id.clone()),
        })
        .unwrap();
        let receipt = prepared.store_receipt().clone();
        prepared.publish(&receipt).unwrap();
        assert_eq!(
            fs::read(target.join("assets/content.bin")).unwrap(),
            b"captured content"
        );
        assert!(!target.join("agent-runtime").exists());
        nodex_platform::private_fs::write(
            fixture.home().join("assets/content.bin"),
            b"current content",
        )
        .unwrap();
        write_execution(fixture.home(), b"current busy execution");
        let restored = fixture.restore_backup("restore:content-only", &backup_id, true);
        assert_eq!(
            fs::read(fixture.home().join("assets/content.bin")).unwrap(),
            b"captured content"
        );
        assert_eq!(
            fs::read(fixture.home().join("agent-runtime/agent-runtime.sqlite")).unwrap(),
            b"current busy execution"
        );
        assert!(fixture.home().join("agent-runtime/.writer.lock").exists());
        let safety = fixture
            .home()
            .join("backups")
            .join(restored.committed.value.safety_backup_id.unwrap());
        assert_eq!(
            fs::read(safety.join("assets/content.bin")).unwrap(),
            b"current content"
        );
        assert!(!safety.join("agent-runtime").exists());
        // Deletion removes the obsolete payload along with its published package.
        super::backup::validate_backup_for_deletion(fixture.home(), &backup_id).unwrap();
        super::backup::publish_backup_deletions(fixture.home(), "delete:old-backup", &[backup_id])
            .unwrap();
        assert!(!published.exists());
    }
}

fn backups_read() -> StoreAdministrationRead {
    StoreAdministrationRead::Backups {
        window: CollectionWindowRequest {
            after: None,
            first: Some(200),
        },
    }
}

struct Fixture {
    _home: TempDir,
    kernel: SqliteStoreKernel,
    module: StoreAdministrationModule,
}

impl Fixture {
    fn new() -> Self {
        Self::new_with_project_and_hook(true, |_| Ok(()))
    }

    fn new_without_project() -> Self {
        Self::new_with_project_and_hook(false, |_| Ok(()))
    }

    fn new_with_hook(
        hook: impl Fn(&str) -> Result<(), StoreError> + Send + Sync + 'static,
    ) -> Self {
        Self::new_with_project_and_hook(true, hook)
    }

    fn new_with_project_and_hook(
        seed_project: bool,
        hook: impl Fn(&str) -> Result<(), StoreError> + Send + Sync + 'static,
    ) -> Self {
        let home = nodex_platform::test_support::tempdir().expect("Profile home");
        let kernel = SqliteStoreKernel::open_test(home.path()).expect("fresh store");
        kernel
            .writer()
            .call(move |connection| {
                with_immediate_transaction(connection, |transaction| {
                    transaction.execute(
                        "INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) \
                         VALUES (1, ?1, '2026-07-19T00:00:00.000Z', \
                           '2026-07-19T00:00:00.000Z')",
                        [STORE_EPOCH],
                    )?;
                    transaction.execute(
                        "INSERT INTO profiles(id, created_at, updated_at) \
                         VALUES (?1, '2026-07-19T00:00:00.000Z', '2026-07-19T00:00:00.000Z')",
                        [PROFILE_ID],
                    )?;
                    transaction.execute(
                        "INSERT INTO libraries(id, profile_id, created_at, updated_at) \
                         VALUES (?1, ?2, '2026-07-19T00:00:00.000Z', \
                           '2026-07-19T00:00:00.000Z')",
                        [LIBRARY_ID, PROFILE_ID],
                    )?;
                    if seed_project {
                        transaction.execute(
                            "INSERT INTO projects(\
                               id, library_id, database_block_id, lifecycle, binding_revision, \
                               name, description, created, updated\
                             ) VALUES ('project:administration-test', ?1, NULL, 'active', 1, \
                               'Administration', '', '2026-07-19T00:00:00.000Z', \
                               '2026-07-19T00:00:00.000Z')",
                            [LIBRARY_ID],
                        )?;
                    }
                    Ok(())
                })
            })
            .expect("identity");
        let module = StoreAdministrationModule::new(PROFILE_ID, LIBRARY_ID, &kernel)
            .with_store_replacement_hook(hook);
        Self {
            _home: home,
            kernel,
            module,
        }
    }

    fn home(&self) -> &Path {
        self._home.path()
    }

    fn context(&self) -> BoundModuleContext {
        BoundModuleContext {
            actor: nodex_core_contracts::Actor::Service {
                kind: nodex_core_contracts::ServiceKind::Maintenance,
            },
            authorizing_member_id: None,
            editor_history_owner: None,
            principal: None,
            agent_attribution: None,
            profile_id: ProfileId(PROFILE_ID.to_owned()),
            library_id: LibraryId(LIBRARY_ID.to_owned()),
            project_id: None,
            connection_id: "connection:administration-test".to_owned(),
            adapter: AdapterKind::Test,
        }
    }

    fn read(&self, read: StoreAdministrationRead) -> StoreAdministrationReadValue {
        self.module
            .read(
                &self.context(),
                ModuleReadRequest {
                    contract_version: STORE_ADMINISTRATION_CONTRACT_VERSION,
                    read,
                },
            )
            .expect("Store Administration read")
            .value
    }

    fn administration_event(&self, commit_seq: i64) -> StoreAdministrationEvent {
        self.kernel
            .readers()
            .read_default(move |connection| {
                let verified = crate::infrastructure::local_commit::load_verified_commit(
                    connection, commit_seq,
                )?;
                let event = verified
                    .delivery_atoms
                    .into_iter()
                    .find_map(|atom| {
                        match atom.payload {
                        nodex_core_contracts::events::DeliveryAtomPayload::StoreAdministration {
                            event,
                            ..
                        } => Some(event),
                        _ => None,
                    }
                    })
                    .ok_or_else(|| {
                        StoreError::new(
                            StoreErrorCode::StoreCorrupt,
                            "Store Administration commit has no Library atom",
                            false,
                        )
                    })?;
                Ok(event)
            })
            .expect("Store Administration Library atom")
    }

    fn create_backup(
        &self,
        operation_id: &str,
        label: Option<&str>,
        include_assets: bool,
    ) -> super::StoreAdministrationApplyOutcome {
        self.create_backup_with_trigger(operation_id, label, include_assets, BackupTrigger::Manual)
    }

    fn create_backup_with_trigger(
        &self,
        operation_id: &str,
        label: Option<&str>,
        include_assets: bool,
        trigger: BackupTrigger,
    ) -> super::StoreAdministrationApplyOutcome {
        self.module
            .apply(
                &self.context(),
                ModuleApplyRequest {
                    contract_version: STORE_ADMINISTRATION_CONTRACT_VERSION,
                    operation_id: operation_id.to_owned(),
                    store_epoch: StoreEpoch(STORE_EPOCH.to_owned()),
                    intent: StoreAdministrationIntent::CreateBackup {
                        label: label.map(str::to_owned),
                        include_assets,
                        trigger,
                    },
                },
            )
            .expect("create backup")
    }

    fn coalesce_backup(
        &self,
        operation_id: &str,
        active_job_id: &str,
        label: Option<&str>,
        include_assets: bool,
    ) -> super::StoreAdministrationApplyOutcome {
        self.module
            .apply(
                &self.context(),
                ModuleApplyRequest {
                    contract_version: STORE_ADMINISTRATION_CONTRACT_VERSION,
                    operation_id: operation_id.to_owned(),
                    store_epoch: StoreEpoch(STORE_EPOCH.to_owned()),
                    intent: StoreAdministrationIntent::CoalesceBackup {
                        active_job_id: active_job_id.to_owned(),
                        label: label.map(str::to_owned),
                        include_assets,
                        trigger: BackupTrigger::Manual,
                    },
                },
            )
            .expect("coalesce backup")
    }

    fn restore_backup(
        &self,
        operation_id: &str,
        backup_id: &str,
        create_safety_backup: bool,
    ) -> super::StoreAdministrationApplyOutcome {
        self.module
            .apply(
                &self.context(),
                ModuleApplyRequest {
                    contract_version: STORE_ADMINISTRATION_CONTRACT_VERSION,
                    operation_id: operation_id.to_owned(),
                    store_epoch: StoreEpoch(STORE_EPOCH.to_owned()),
                    intent: StoreAdministrationIntent::RestoreBackup {
                        backup_id: backup_id.to_owned(),
                        create_safety_backup,
                    },
                },
            )
            .expect("restore backup")
    }

    fn delete_backup(
        &self,
        operation_id: &str,
        backup_id: &str,
    ) -> super::StoreAdministrationApplyOutcome {
        self.module
            .apply(
                &self.context(),
                ModuleApplyRequest {
                    contract_version: STORE_ADMINISTRATION_CONTRACT_VERSION,
                    operation_id: operation_id.to_owned(),
                    store_epoch: StoreEpoch(STORE_EPOCH.to_owned()),
                    intent: StoreAdministrationIntent::DeleteBackup {
                        backup_id: backup_id.to_owned(),
                    },
                },
            )
            .expect("delete backup")
    }

    fn prune_backups(
        &self,
        operation_id: &str,
        retain_count: u32,
    ) -> super::StoreAdministrationApplyOutcome {
        self.prune_backups_with_budget(operation_id, retain_count, u64::MAX)
    }

    fn prune_backups_with_budget(
        &self,
        operation_id: &str,
        retain_count: u32,
        retain_bytes: u64,
    ) -> super::StoreAdministrationApplyOutcome {
        self.module
            .apply(
                &self.context(),
                ModuleApplyRequest {
                    contract_version: STORE_ADMINISTRATION_CONTRACT_VERSION,
                    operation_id: operation_id.to_owned(),
                    store_epoch: StoreEpoch(STORE_EPOCH.to_owned()),
                    intent: StoreAdministrationIntent::PruneBackups {
                        retain_count,
                        retain_bytes,
                    },
                },
            )
            .expect("prune backups")
    }

    fn cancel_backup(
        &self,
        operation_id: &str,
        job_id: &str,
    ) -> Result<super::StoreAdministrationApplyOutcome, nodex_core_contracts::CoreError> {
        self.module.apply(
            &self.context(),
            ModuleApplyRequest {
                contract_version: STORE_ADMINISTRATION_CONTRACT_VERSION,
                operation_id: operation_id.to_owned(),
                store_epoch: StoreEpoch(STORE_EPOCH.to_owned()),
                intent: StoreAdministrationIntent::CancelBackup {
                    job_id: job_id.to_owned(),
                },
            },
        )
    }

    fn run_maintenance(
        &self,
        operation_id: &str,
        tasks: Vec<MaintenanceTask>,
    ) -> Result<super::StoreAdministrationApplyOutcome, nodex_core_contracts::CoreError> {
        self.run_maintenance_with_policy(operation_id, tasks, None)
    }

    fn run_maintenance_with_policy(
        &self,
        operation_id: &str,
        tasks: Vec<MaintenanceTask>,
        block_retention_count: Option<u64>,
    ) -> Result<super::StoreAdministrationApplyOutcome, nodex_core_contracts::CoreError> {
        self.run_maintenance_with_token(operation_id, tasks, block_retention_count, None)
    }

    fn run_maintenance_with_token(
        &self,
        operation_id: &str,
        tasks: Vec<MaintenanceTask>,
        block_retention_count: Option<u64>,
        work_token: Option<String>,
    ) -> Result<super::StoreAdministrationApplyOutcome, nodex_core_contracts::CoreError> {
        self.module.apply(
            &self.context(),
            ModuleApplyRequest {
                contract_version: STORE_ADMINISTRATION_CONTRACT_VERSION,
                operation_id: operation_id.to_owned(),
                store_epoch: StoreEpoch(STORE_EPOCH.to_owned()),
                intent: StoreAdministrationIntent::RunMaintenance {
                    tasks,
                    block_retention_count,
                    work_token,
                },
            },
        )
    }
}

#[test]
fn cancels_an_admitted_backup_before_publication_and_rejects_ready_artifacts() {
    let fixture = Fixture::new();
    let job_id = "administration:create-backup:cancelled";
    let backup_id = super::backup::backup_id(PROFILE_ID, job_id);
    super::backup::begin_backup_job(
        fixture.home(),
        PROFILE_ID,
        job_id,
        &"a".repeat(64),
        Some("Cancelled"),
        true,
        "manual",
        &backup_id,
    )
    .expect("admit Backup job");

    let cancelled = fixture
        .cancel_backup("administration:cancel-backup:1", job_id)
        .expect("cancel admitted Backup");
    assert_eq!(
        cancelled.committed.value.cancelled_backup_job_id.as_deref(),
        Some(job_id)
    );
    let StoreAdministrationReadValue::BackupJobs { jobs, .. } =
        fixture.read(StoreAdministrationRead::BackupJobs)
    else {
        panic!("Backup jobs")
    };
    assert_eq!(jobs[0].state, BackupJobState::Cancelled);

    let ready = fixture.create_backup("administration:create-backup:ready-cancel", None, false);
    let ready_job = "administration:create-backup:ready-cancel";
    assert!(ready.committed.value.backup_id.is_some());
    let error = fixture
        .cancel_backup("administration:cancel-backup:ready", ready_job)
        .expect_err("ready Backup cannot be cancelled");
    assert_eq!(error.code, CoreErrorCode::Conflict);
}

#[test]
fn durably_replays_a_coalesced_backup_start_without_creating_another_snapshot() {
    let fixture = Fixture::new();
    let active_job_id = "administration:create-backup:active";
    fixture.create_backup(active_job_id, Some("Active"), false);

    let operation_id = "administration:create-backup:coalesced";
    let coalesced = fixture.coalesce_backup(operation_id, active_job_id, Some("Requested"), false);
    assert_eq!(
        coalesced.committed.value.coalesced_backup_job_id.as_deref(),
        Some(active_job_id)
    );
    assert!(!coalesced.committed.receipt.mutation.duplicate);

    let replayed = fixture.create_backup(operation_id, Some("Requested"), false);
    assert_eq!(
        replayed.committed.value.coalesced_backup_job_id.as_deref(),
        Some(active_job_id)
    );
    assert!(replayed.committed.receipt.mutation.duplicate);
    assert!(replayed.committed.value.backup_id.is_none());

    let StoreAdministrationReadValue::BackupJobs {
        jobs,
        coalesced_starts,
    } = fixture.read(StoreAdministrationRead::BackupJobs)
    else {
        panic!("Backup jobs")
    };
    assert_eq!(jobs.len(), 1);
    assert_eq!(coalesced_starts.len(), 1);
    assert_eq!(coalesced_starts[0].operation_id, operation_id);
    assert_eq!(coalesced_starts[0].active_job_id, active_job_id);
}

#[test]
fn completes_the_backup_lifecycle_without_a_project() {
    let fixture = Fixture::new_without_project();
    let restore_target = fixture.create_backup(
        "administration:zero-project:restore-target",
        Some("Restore target"),
        false,
    );
    let restore_backup_id = restore_target
        .committed
        .value
        .backup_id
        .expect("restore Backup ID");
    let created = fixture.create_backup(
        "administration:zero-project:create",
        Some("Projectless"),
        false,
    );
    let backup_id = created.committed.value.backup_id.expect("backup ID");
    let automatic = fixture.create_backup_with_trigger(
        "administration:zero-project:auto",
        Some("Projectless auto"),
        false,
        BackupTrigger::Auto,
    );
    let automatic_backup_id = automatic.committed.value.backup_id.expect("auto backup ID");
    let created_commit_seq = created.committed.commit_seq;
    assert!(created_commit_seq > 0);
    let (manifest, change_log_count) = fixture
        .kernel
        .readers()
        .read_default(move |connection| {
            Ok((
                crate::infrastructure::local_commit::read_manifest(connection, created_commit_seq)?,
                connection.query_row("SELECT count(*) FROM change_log", [], |row| {
                    row.get::<_, i64>(0)
                })?,
            ))
        })
        .expect("Projectless Administration Manifest");
    assert_eq!(change_log_count, 0);
    assert_eq!(manifest.physical_evidence.effect_count, 1);
    assert_eq!(manifest.physical_evidence.first_change_log_seq, None);
    assert_eq!(manifest.delivery_atoms.len(), 1);
    assert_eq!(
        manifest.delivery_atoms[0].required_resources,
        [nodex_core_contracts::events::ResourceKey::Library {
            library_id: LIBRARY_ID.to_owned(),
        }]
    );

    let StoreAdministrationReadValue::Backups { backups, .. } = fixture.read(backups_read()) else {
        panic!("backup list")
    };
    assert_eq!(backups.items.len(), 3);
    assert!(
        backups
            .items
            .iter()
            .any(|backup| backup.backup_id == backup_id)
    );
    assert!(
        backups
            .items
            .iter()
            .any(|backup| backup.backup_id == restore_backup_id)
    );

    let pruned = fixture.prune_backups("administration:zero-project:prune", 0);
    assert!(pruned.committed.commit_seq > automatic.committed.commit_seq);
    assert!(pruned.event.is_none());
    assert_eq!(
        fixture
            .administration_event(pruned.committed.commit_seq)
            .backup_ids
            .as_slice(),
        std::slice::from_ref(&automatic_backup_id)
    );
    assert!(
        !fixture
            .home()
            .join("backups")
            .join(automatic_backup_id)
            .exists()
    );

    let deleted = fixture.delete_backup("administration:zero-project:delete", &backup_id);
    assert!(deleted.committed.commit_seq > created_commit_seq);
    assert!(!fixture.home().join("backups").join(&backup_id).exists());

    let retry = fixture.delete_backup("administration:zero-project:delete", &backup_id);
    assert_eq!(retry.committed.commit_seq, deleted.committed.commit_seq);
    assert!(retry.committed.receipt.mutation.duplicate);
    assert!(retry.event.is_none());

    let restored = fixture.restore_backup(
        "administration:zero-project:restore",
        &restore_backup_id,
        false,
    );
    assert_ne!(restored.committed.store_epoch.0, STORE_EPOCH);
    let project_count = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            connection
                .query_row("SELECT count(*) FROM projects", [], |row| {
                    row.get::<_, i64>(0)
                })
                .map_err(Into::into)
        })
        .expect("Project count after restore");
    assert_eq!(project_count, 0);
}

#[test]
fn reports_rust_readiness_and_publishes_a_valid_exact_retry_backup() {
    let fixture = Fixture::new();
    nodex_platform::private_fs::create_dir(fixture.home().join("assets")).expect("assets root");
    nodex_platform::private_fs::write(fixture.home().join("assets/managed.bin"), b"managed asset")
        .expect("managed asset");

    assert_eq!(
        fixture.read(StoreAdministrationRead::Status),
        StoreAdministrationReadValue::Status {
            readiness: StoreReadiness::Ready,
            schema_version: u32::try_from(CURRENT_STORE_REVISION).expect("schema version fits u32"),
            schema_owner: SchemaOwner::Rust,
            integrity: StoreIntegrity::Unknown,
        }
    );

    let first = fixture.create_backup(
        "administration:create-backup:1",
        Some("  before refactor  "),
        true,
    );
    let backup_id = first.committed.value.backup_id.clone().expect("backup ID");
    assert!(!first.committed.receipt.mutation.duplicate);
    assert!(first.event.is_none());
    assert_eq!(
        fixture
            .administration_event(first.committed.commit_seq)
            .backup_ids
            .as_slice(),
        std::slice::from_ref(&backup_id)
    );
    assert_eq!(
        fs::read(
            fixture
                .home()
                .join("backups")
                .join(&backup_id)
                .join("assets/managed.bin")
        )
        .expect("backed-up asset"),
        b"managed asset"
    );
    let manifest: serde_json::Value = serde_json::from_slice(
        &fs::read(
            fixture
                .home()
                .join("backups")
                .join(&backup_id)
                .join("manifest.json"),
        )
        .expect("backup manifest"),
    )
    .expect("valid backup manifest");
    assert_eq!(manifest["version"], 5);
    assert_eq!(manifest["integrityEvidence"]["version"], 1);
    assert_eq!(
        manifest["integrityEvidence"]["databaseSha256"]
            .as_str()
            .map(str::len),
        Some(64)
    );
    assert_eq!(
        manifest["integrityEvidence"]["assetTreeSha256"]
            .as_str()
            .map(str::len),
        Some(64)
    );

    let second = fixture.create_backup(
        "administration:create-backup:1",
        Some("before refactor"),
        true,
    );
    assert_eq!(second.committed.value.backup_id, Some(backup_id.clone()));
    assert!(second.committed.receipt.mutation.duplicate);
    assert!(second.event.is_none());

    nodex_platform::private_fs::create_dir(fixture.home().join("backups/not-a-backup"))
        .expect("invalid backup dir");
    let StoreAdministrationReadValue::Backups { backups, capacity } = fixture.read(backups_read())
    else {
        panic!("backup list")
    };
    assert_eq!(backups.items.len(), 1);
    assert_eq!(backups.items[0].backup_id, backup_id);
    assert_eq!(backups.items[0].version, 5);
    assert_eq!(backups.items[0].trigger, BackupTrigger::Manual);
    assert_eq!(backups.items[0].label.as_deref(), Some("before refactor"));
    assert!(backups.items[0].includes_assets);
    assert!(backups.items[0].db_bytes > 0);
    assert_eq!(backups.items[0].assets_bytes, b"managed asset".len() as u64);
    assert_eq!(backups.items[0].total_bytes, backups.items[0].byte_length);
    assert!(capacity.can_create);
    assert!(capacity.available_bytes > capacity.estimated_next_backup_bytes);
    assert_eq!(capacity.total_ready_bytes, backups.items[0].total_bytes);
    assert_eq!(capacity.manual_ready_bytes, backups.items[0].total_bytes);
    assert_eq!(capacity.automatic_ready_bytes, 0);
    let StoreAdministrationReadValue::BackupJobs { jobs, .. } =
        fixture.read(StoreAdministrationRead::BackupJobs)
    else {
        panic!("backup jobs")
    };
    let job = jobs
        .iter()
        .find(|job| job.operation_id == "administration:create-backup:1")
        .expect("durable backup job");
    assert_eq!(job.state, BackupJobState::Ready);
    assert_eq!(job.phase, BackupJobPhase::Ready);
    assert_eq!(job.backup_id, backup_id);

    assert_eq!(
        fixture.read(StoreAdministrationRead::Status),
        StoreAdministrationReadValue::Status {
            readiness: StoreReadiness::Ready,
            schema_version: u32::try_from(CURRENT_STORE_REVISION).expect("schema version fits u32"),
            schema_owner: SchemaOwner::Rust,
            integrity: StoreIntegrity::Ok,
        }
    );
    let receipt_count = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            connection
                .query_row(
                    "SELECT count(*) FROM core_module_receipts \
                     WHERE module_name = 'store_administration'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(Into::into)
        })
        .expect("receipt count");
    assert_eq!(receipt_count, 1);
}

#[test]
fn rejects_request_collisions_and_symlinked_assets_without_a_receipt() {
    let fixture = Fixture::new();
    fixture.create_backup(
        "administration:create-backup:collision",
        Some("first"),
        false,
    );
    let collision = fixture
        .module
        .apply(
            &fixture.context(),
            ModuleApplyRequest {
                contract_version: STORE_ADMINISTRATION_CONTRACT_VERSION,
                operation_id: "administration:create-backup:collision".to_owned(),
                store_epoch: StoreEpoch(STORE_EPOCH.to_owned()),
                intent: StoreAdministrationIntent::CreateBackup {
                    label: Some("different".to_owned()),
                    include_assets: false,
                    trigger: BackupTrigger::Manual,
                },
            },
        )
        .expect_err("idempotency collision");
    assert_eq!(collision.code, CoreErrorCode::IdempotencyKeyReused);

    let assets = fixture.home().join("assets");
    nodex_platform::private_fs::create_dir(&assets).expect("assets root");
    let outside = fixture.home().join("outside.bin");
    nodex_platform::private_fs::write(&outside, b"outside").expect("outside file");
    symlink(&outside, assets.join("escape.bin")).expect("asset symlink");
    let rejected = fixture
        .module
        .apply(
            &fixture.context(),
            ModuleApplyRequest {
                contract_version: STORE_ADMINISTRATION_CONTRACT_VERSION,
                operation_id: "administration:create-backup:symlink".to_owned(),
                store_epoch: StoreEpoch(STORE_EPOCH.to_owned()),
                intent: StoreAdministrationIntent::CreateBackup {
                    label: None,
                    include_assets: true,
                    trigger: BackupTrigger::Manual,
                },
            },
        )
        .expect_err("symlinked assets rejected");
    assert_eq!(rejected.code, CoreErrorCode::SchemaUnsupported);
    let receipt_exists = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            connection
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM core_module_receipts \
                     WHERE module_name = 'store_administration' AND operation_id = ?1)",
                    ["administration:create-backup:symlink"],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(Into::into)
        })
        .expect("receipt existence");
    assert_eq!(receipt_exists, 0);
}

#[test]
fn reuses_a_staged_backup_after_a_pre_receipt_crash_boundary() {
    let fixture = Fixture::new();
    let operation_id = "administration:create-backup:adopt";
    let label = Some("published before receipt".to_owned());
    let fingerprint = serde_json::to_vec(&(
        PROFILE_ID,
        LIBRARY_ID,
        STORE_ADMINISTRATION_CONTRACT_VERSION,
        StoreEpoch(STORE_EPOCH.to_owned()),
        &label,
        false,
        BackupTrigger::Manual,
    ))
    .expect("request fingerprint");
    let request_hash = super::sha256(&fingerprint);
    let home = fixture.home().to_path_buf();
    let operation = operation_id.to_owned();
    let staged = fixture
        .kernel
        .writer()
        .call(move |connection| {
            super::backup::create_backup(
                connection,
                &home,
                PROFILE_ID,
                &operation,
                &request_hash,
                label.as_deref(),
                false,
                BackupTrigger::Manual,
                &|_| Ok(()),
                &|| Ok(false),
            )
        })
        .expect("staged backup");
    assert!(
        fixture
            .home()
            .join("backups")
            .join(format!(".{}.tmp", staged.record().backup_id))
            .exists()
    );
    assert!(
        !fixture
            .home()
            .join("backups")
            .join(&staged.record().backup_id)
            .exists()
    );

    let receipt_count = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            connection
                .query_row(
                    "SELECT count(*) FROM core_module_receipts \
                     WHERE module_name = 'store_administration'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(Into::into)
        })
        .expect("receipt count before adoption");
    assert_eq!(receipt_count, 0);

    let adopted = fixture.create_backup(operation_id, Some("published before receipt"), false);
    assert_eq!(
        adopted.committed.value.backup_id.as_deref(),
        Some(staged.record().backup_id.as_str())
    );
    assert!(!adopted.committed.receipt.mutation.duplicate);
    assert!(adopted.event.is_none());
    assert_eq!(
        fixture
            .administration_event(adopted.committed.commit_seq)
            .operation,
        "create_backup"
    );
}

#[test]
fn exact_create_retry_publishes_after_the_store_receipt_commit() {
    let fixture = Fixture::new();
    let operation_id = "administration:create-backup:publish-after-receipt";
    let label = Some("publish after receipt".to_owned());
    let fingerprint = serde_json::to_vec(&(
        PROFILE_ID,
        LIBRARY_ID,
        STORE_ADMINISTRATION_CONTRACT_VERSION,
        StoreEpoch(STORE_EPOCH.to_owned()),
        &label,
        false,
        BackupTrigger::Manual,
    ))
    .expect("request fingerprint");
    let request_hash = super::sha256(&fingerprint);
    let context = fixture.context();
    let home = fixture.home().to_path_buf();
    let operation = operation_id.to_owned();
    let request_hash_for_write = request_hash.clone();
    let record = fixture
        .kernel
        .writer()
        .call(move |connection| {
            let staged = super::operation_journal::stage_backup(
                connection,
                &home,
                PROFILE_ID,
                &operation,
                &request_hash_for_write,
                label.as_deref(),
                false,
                BackupTrigger::Manual,
                &|_| Ok(()),
                &|| Ok(false),
            )?;
            let record = staged.record().clone();
            super::finish_backup_creation(
                connection,
                LIBRARY_ID,
                &context,
                &operation,
                &request_hash_for_write,
                STORE_EPOCH,
                &record,
            )?;
            Ok(record)
        })
        .expect("receipt committed before publication");
    let staged = fixture
        .home()
        .join("backups")
        .join(format!(".{}.tmp", record.backup_id));
    let published = fixture.home().join("backups").join(&record.backup_id);
    assert!(staged.exists());
    assert!(!published.exists());

    let retry = fixture.create_backup(operation_id, Some("publish after receipt"), false);
    assert!(retry.committed.receipt.mutation.duplicate);
    assert_eq!(retry.committed.value.backup_id, Some(record.backup_id));
    assert!(!staged.exists());
    assert!(published.exists());
}

#[test]
fn exact_no_op_retry_keeps_its_original_observation_after_an_unrelated_commit() {
    let fixture = Fixture::new_without_project();
    let operation_id = "administration:prune-backups:no-op-observation";
    let first = fixture.prune_backups(operation_id, 1);
    assert_eq!(first.committed.commit_seq, 0);
    assert!(first.event.is_none());

    let unrelated = fixture.create_backup(
        "administration:create-backup:after-no-op",
        Some("unrelated"),
        false,
    );
    assert!(unrelated.committed.commit_seq > first.committed.commit_seq);

    let replay = fixture.prune_backups(operation_id, 1);
    assert_eq!(replay.committed.commit_seq, first.committed.commit_seq);
    assert_eq!(replay.committed.store_epoch, first.committed.store_epoch);
    assert!(replay.committed.receipt.mutation.duplicate);
    assert!(replay.event.is_none());
    let receipt_coordinates = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            connection
                .query_row(
                    "SELECT event_sequence, local_commit_seq FROM core_module_receipts \
                     WHERE module_name = 'store_administration' AND operation_id = ?1",
                    [operation_id],
                    |row| Ok((row.get::<_, Option<i64>>(0)?, row.get::<_, Option<i64>>(1)?)),
                )
                .map_err(Into::into)
        })
        .expect("no-op receipt coordinates");
    assert_eq!(receipt_coordinates, (None, None));
}

#[test]
fn restores_a_turned_page_then_collects_only_its_dormant_document() {
    use nodex_core_contracts::LIBRARY_CONTRACT_VERSION;
    use nodex_core_contracts::library::{
        LibraryDocumentHead, LibraryIntent, LibraryPageWriteDestination,
        LibraryStructuralEditCommand, LibraryStructuralSelection, LibraryStructuralTurnIntoTarget,
        LibraryWriteParent,
    };

    let fixture = Fixture::new();
    let library = crate::library::LibraryModule::new(PROFILE_ID, LIBRARY_ID, &fixture.kernel);
    let mut library_context = fixture.context();
    library_context.project_id = Some(nodex_core_contracts::ProjectId(
        "project:administration-test".into(),
    ));
    let apply = |operation_id: &str, intent| {
        library
            .apply(
                &library_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: operation_id.to_owned(),
                    store_epoch: StoreEpoch(STORE_EPOCH.to_owned()),
                    intent,
                },
            )
            .expect("Library operation")
            .committed
            .value
    };
    const HOST_PAGE: &str = "018f0000-0000-7000-8000-000000000751";
    const HOST_DOCUMENT: &str = "document:restore-turn-host";
    apply(
        "restore-turn:host",
        LibraryIntent::CreatePage {
            page_id: HOST_PAGE.into(),
            document_id: HOST_DOCUMENT.into(),
            title: "Host".into(),
            parent: LibraryWriteParent::Library { before: None },
        },
    );
    let child = apply(
        "restore-turn:child",
        LibraryIntent::CreatePageFromText {
            schedule: None,
            values: Vec::new(),
            title_markdown: "Child".into(),
            markdown: "Preserved body".into(),
            destination: LibraryPageWriteDestination::Page {
                page_id: HOST_PAGE.into(),
                at: None,
            },
        },
    )
    .page_create
    .expect("child Page");
    let head = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            connection
                .query_row(
                    "SELECT generation, head_seq FROM documents WHERE id = ?1",
                    [HOST_DOCUMENT],
                    |row| {
                        Ok(LibraryDocumentHead {
                            document_id: HOST_DOCUMENT.into(),
                            generation: row.get(0)?,
                            head_seq: row.get(1)?,
                        })
                    },
                )
                .map_err(Into::into)
        })
        .unwrap();
    let history = apply(
        "restore-turn:turn",
        LibraryIntent::ApplyStructuralEdit {
            command: Box::new(LibraryStructuralEditCommand::TurnSelectionInto {
                selection: LibraryStructuralSelection {
                    source_document_id: HOST_DOCUMENT.into(),
                    root_block_ids: vec![child.page_id.clone()],
                    source_head: head,
                },
                target: LibraryStructuralTurnIntoTarget::ToggleList,
            }),
        },
    )
    .structural_edit
    .unwrap()
    .history
    .expect("unowned history capability");
    let backup = fixture.create_backup("restore-turn:backup", None, false);
    let backup_id = backup.committed.value.backup_id.unwrap();
    let restored = fixture.restore_backup("restore-turn:restore", &backup_id, false);
    assert_ne!(restored.committed.store_epoch.0, STORE_EPOCH);
    let retry = fixture.restore_backup("restore-turn:restore", &backup_id, false);
    assert!(retry.committed.receipt.mutation.duplicate);
    let old_inverse = library
        .apply(
            &library_context,
            ModuleApplyRequest {
                contract_version: LIBRARY_CONTRACT_VERSION,
                operation_id: "restore-turn:stale-undo".into(),
                store_epoch: StoreEpoch(STORE_EPOCH.into()),
                intent: LibraryIntent::ReverseStructuralEdit { token: history },
            },
        )
        .expect_err("old epoch cannot replay interactive Undo");
    assert_eq!(old_inverse.code, CoreErrorCode::StaleStoreEpoch);
    fixture
        .kernel
        .writer()
        .call(move |connection| {
            assert!(crate::document::is_known_dormant_document(
                connection,
                LIBRARY_ID,
                &child.document_id
            )?);
            let before: String = connection.query_row(
                "SELECT markdown FROM document_materializations WHERE document_id = ?1",
                [HOST_DOCUMENT],
                |row| row.get(0),
            )?;
            let barriers: i64 = connection.query_row(
                "SELECT count(*) FROM document_structural_barriers WHERE document_id = ?1",
                [&child.document_id],
                |row| row.get(0),
            )?;
            assert!(barriers > 0, "turning nonempty content fences late updates");
            let summary = crate::document::run_block_retention_pass(connection, 0)?;
            assert_eq!(summary.collected_candidates, 1, "{summary:?}");
            assert_eq!(
                connection.query_row(
                    "SELECT count(*) FROM documents WHERE id = ?1",
                    [&child.document_id],
                    |row| row.get::<_, i64>(0)
                )?,
                0
            );
            assert_eq!(
                connection.query_row(
                    "SELECT type FROM blocks WHERE id = ?1",
                    [&child.page_id],
                    |row| row.get::<_, String>(0)
                )?,
                "toggleListItem"
            );
            assert_eq!(
                connection.query_row(
                    "SELECT markdown FROM document_materializations WHERE document_id = ?1",
                    [HOST_DOCUMENT],
                    |row| row.get::<_, String>(0)
                )?,
                before
            );
            assert_eq!(
                connection.query_row(
                    "SELECT count(*) FROM document_structural_barriers WHERE document_id = ?1",
                    [&child.document_id],
                    |row| row.get::<_, i64>(0)
                )?,
                0
            );
            crate::infrastructure::store_validation::validate_store_semantics(connection)?;
            Ok(())
        })
        .expect("only dormant content and its own barriers are collected");
}

#[test]
fn restores_database_assets_epoch_and_exact_retry_with_a_safety_backup() {
    let fixture = Fixture::new();
    nodex_platform::private_fs::create_dir(fixture.home().join("assets")).expect("assets root");
    let managed_hash = crate::document::sha256(b"backup asset");
    let managed_name = format!("{managed_hash}.blob");
    nodex_platform::private_fs::write(
        fixture.home().join("assets").join(&managed_name),
        b"backup asset",
    )
    .expect("backup asset");
    let queue_manifest = serde_json::to_vec(&serde_json::json!({
        "schema_version": 2,
        "payload": {
            "prompt": "restore me",
            "prompt_input": { "source": format!("nodex://assets/{managed_name}") }
        },
        "asset_references": [{
            "asset_uri": format!("nodex://assets/{managed_name}"),
            "sha256": managed_hash,
            "byte_length": b"backup asset".len(),
            "mime_type": "application/octet-stream"
        }]
    }))
    .expect("queued follow-up manifest");
    let queue_manifest_hash = crate::document::sha256(&queue_manifest);
    let queue_manifest_name = format!("{queue_manifest_hash}.blob");
    let queue_manifest_length = queue_manifest.len();
    nodex_platform::private_fs::write(
        fixture.home().join("assets").join(&queue_manifest_name),
        &queue_manifest,
    )
    .expect("queued follow-up manifest asset");
    fixture
        .kernel
        .writer()
        .call({
            let managed_name = managed_name.clone();
            let queue_manifest_name = queue_manifest_name.clone();
            let queue_manifest_hash = queue_manifest_hash.clone();
            move |connection| {
                connection.execute(
                    "UPDATE projects SET description = 'backup' \
                     WHERE id = 'project:administration-test'",
                    [],
                )?;
                connection.execute(
                    "INSERT INTO managed_blobs( \
                       content_hash, physical_asset_name, byte_length, created_at \
                     ) VALUES (?1, ?2, ?3, '2026-07-19T00:00:00.000Z'), \
                              (?4, ?5, ?6, '2026-07-19T00:00:00.000Z')",
                    rusqlite::params![
                        crate::document::sha256(b"backup asset"),
                        managed_name,
                        i64::try_from(b"backup asset".len()).expect("asset length"),
                        queue_manifest_hash,
                        queue_manifest_name,
                        i64::try_from(queue_manifest_length).expect("manifest length"),
                    ],
                )?;
                connection.execute(
                    "INSERT INTO codex_threads( \
                   thread_id, project_id, thread_preview, status_type, \
                   status_active_flags_json, archived, created_at, updated_at, recency_at, \
                   linked_at, execution_host_id \
                 ) VALUES ( \
                   'thread:backup-queue', 'project:administration-test', '', \
                   'notLoaded', '[]', 0, 1, 1, 1, '2026-07-19T00:00:00.000Z', 'local' \
                 )",
                    [],
                )?;
                connection.execute(
                    "INSERT INTO codex_thread_asset_refs(thread_id, library_id, blob_hash, retained_at) SELECT 'thread:backup-queue', library_id, ?1, '2026-07-19T00:00:00.000Z' FROM projects WHERE id = 'project:administration-test'",
                    [crate::document::sha256(b"backup asset")],
                )?;
                connection.execute(
                    "INSERT INTO codex_queued_message_state(singleton, state_json) VALUES (1, ?1)",
                    [serde_json::json!({"thread:backup-queue": [{"id": "message:backup", "context": {"prompt": "restore me", "fileAttachments": [{"source": format!("nodex://assets/{managed_name}")}]}}]}).to_string()],
                )?;
                Ok(())
            }
        })
        .expect("restore probe");
    fixture.create_backup(
        "administration:create-backup:epoch-seed",
        Some("epoch seed"),
        false,
    );
    fixture.create_backup(
        "administration:create-backup:second-scope-revision",
        Some("second scope revision"),
        false,
    );
    let target = fixture.create_backup(
        "administration:create-backup:restore-target",
        Some("restore target"),
        true,
    );
    let backup_id = target.committed.value.backup_id.expect("target backup");
    fixture
        .kernel
        .writer()
        .call(|connection| {
            connection.execute(
                "UPDATE projects SET description = 'current' \
                 WHERE id = 'project:administration-test'",
                [],
            )?;
            Ok(())
        })
        .expect("current marker");
    nodex_platform::private_fs::write(
        fixture.home().join("assets").join(&managed_name),
        b"current asset",
    )
    .expect("current asset");

    let restored = fixture.restore_backup("administration:restore-backup:1", &backup_id, true);
    let installed_epoch = restored.committed.store_epoch.0.clone();
    let safety_backup_id = restored
        .committed
        .value
        .safety_backup_id
        .clone()
        .expect("safety backup");
    assert_ne!(installed_epoch, STORE_EPOCH);
    assert_eq!(
        restored.committed.value.backup_id.as_deref(),
        Some(backup_id.as_str())
    );
    assert_eq!(
        restored.committed.receipt.safety_backup_id.as_deref(),
        Some(safety_backup_id.as_str())
    );
    assert!(restored.event.is_none());
    assert_eq!(
        fixture
            .administration_event(restored.committed.commit_seq)
            .operation,
        "restore_backup"
    );
    let (marker, live_epoch, effect_epochs, receipt_epochs, result_epochs) = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            Ok((
                connection.query_row(
                    "SELECT description FROM projects \
                     WHERE id = 'project:administration-test'",
                    [],
                    |row| row.get::<_, String>(0),
                )?,
                connection.query_row(
                    "SELECT store_epoch FROM block_store_metadata WHERE id = 1",
                    [],
                    |row| row.get::<_, String>(0),
                )?,
                connection.query_row(
                    "SELECT group_concat(DISTINCT store_epoch) \
                     FROM local_commit_library_effects",
                    [],
                    |row| row.get::<_, String>(0),
                )?,
                connection.query_row(
                    "SELECT group_concat(DISTINCT store_epoch) FROM core_module_receipts",
                    [],
                    |row| row.get::<_, String>(0),
                )?,
                connection.query_row(
                    "SELECT group_concat(DISTINCT json_extract(result_json, '$.store_epoch')) \
                     FROM core_module_receipts",
                    [],
                    |row| row.get::<_, String>(0),
                )?,
            ))
        })
        .expect("restored authority");
    assert_eq!(marker, "backup");
    assert_eq!(live_epoch, installed_epoch);
    assert_eq!(effect_epochs, installed_epoch);
    assert_eq!(receipt_epochs, installed_epoch);
    assert_eq!(result_epochs, installed_epoch);
    assert_eq!(
        fs::read(fixture.home().join("assets").join(&managed_name)).expect("restored asset"),
        b"backup asset"
    );
    assert_eq!(
        fs::read(fixture.home().join("assets").join(&queue_manifest_name))
            .expect("restored queued follow-up manifest"),
        queue_manifest
    );
    let restored_queue_rows = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            connection
                .query_row(
                    "SELECT json_array_length(state_json, '$.\"thread:backup-queue\"') FROM codex_queued_message_state WHERE singleton = 1",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(Into::into)
        })
        .expect("restored queued follow-up rows");
    assert_eq!(restored_queue_rows, 1);
    assert!(
        fixture
            .home()
            .join("backups")
            .join(&safety_backup_id)
            .exists()
    );
    assert!(
        !fixture
            .home()
            .join(".core-store-restore-journal.json")
            .exists()
    );

    let retry = fixture.restore_backup("administration:restore-backup:1", &backup_id, true);
    assert!(retry.committed.receipt.mutation.duplicate);
    assert_eq!(retry.committed.store_epoch.0, installed_epoch);
    assert!(retry.event.is_none());

    let stale = fixture
        .module
        .apply(
            &fixture.context(),
            ModuleApplyRequest {
                contract_version: STORE_ADMINISTRATION_CONTRACT_VERSION,
                operation_id: "administration:create-backup:stale-after-restore".to_owned(),
                store_epoch: StoreEpoch(STORE_EPOCH.to_owned()),
                intent: StoreAdministrationIntent::CreateBackup {
                    label: None,
                    include_assets: false,
                    trigger: BackupTrigger::Manual,
                },
            },
        )
        .expect_err("old epoch must be stale");
    assert_eq!(stale.code, CoreErrorCode::StaleStoreEpoch);
}

#[test]
fn replacement_hook_failure_rolls_back_the_complete_source_store() {
    let observed_epochs = Arc::new(Mutex::new(Vec::new()));
    let hook_epochs = Arc::clone(&observed_epochs);
    let fixture = Fixture::new_with_hook(move |store_epoch| {
        hook_epochs
            .lock()
            .expect("hook epochs")
            .push(store_epoch.to_owned());
        if store_epoch == STORE_EPOCH {
            return Ok(());
        }
        Err(StoreError::new(
            StoreErrorCode::Internal,
            "injected replacement hook failure",
            false,
        ))
    });
    nodex_platform::private_fs::create_dir(fixture.home().join("assets")).expect("assets root");
    nodex_platform::private_fs::write(fixture.home().join("assets/managed.bin"), b"backup asset")
        .expect("backup asset");
    fixture
        .kernel
        .writer()
        .call(|connection| {
            connection.execute(
                "UPDATE projects SET description = 'backup' \
                 WHERE id = 'project:administration-test'",
                [],
            )?;
            Ok(())
        })
        .expect("restore probe");
    let target = fixture.create_backup("administration:create-backup:hook-failure", None, true);
    let backup_id = target.committed.value.backup_id.expect("target backup");
    fixture
        .kernel
        .writer()
        .call(|connection| {
            connection.execute(
                "UPDATE projects SET description = 'current' \
                 WHERE id = 'project:administration-test'",
                [],
            )?;
            Ok(())
        })
        .expect("current marker");
    nodex_platform::private_fs::write(fixture.home().join("assets/managed.bin"), b"current asset")
        .expect("current asset");

    let error = fixture
        .module
        .apply(
            &fixture.context(),
            ModuleApplyRequest {
                contract_version: STORE_ADMINISTRATION_CONTRACT_VERSION,
                operation_id: "administration:restore-backup:hook-failure".to_owned(),
                store_epoch: StoreEpoch(STORE_EPOCH.to_owned()),
                intent: StoreAdministrationIntent::RestoreBackup {
                    backup_id,
                    create_safety_backup: false,
                },
            },
        )
        .expect_err("hook failure must reject restore");
    assert_eq!(error.code, CoreErrorCode::CoreUnavailable);
    let (marker, store_epoch) = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            Ok((
                connection.query_row(
                    "SELECT description FROM projects \
                     WHERE id = 'project:administration-test'",
                    [],
                    |row| row.get::<_, String>(0),
                )?,
                connection.query_row(
                    "SELECT store_epoch FROM block_store_metadata WHERE id = 1",
                    [],
                    |row| row.get::<_, String>(0),
                )?,
            ))
        })
        .expect("rolled back source");
    assert_eq!(marker, "current");
    assert_eq!(store_epoch, STORE_EPOCH);
    assert_eq!(
        fs::read(fixture.home().join("assets/managed.bin")).expect("source asset"),
        b"current asset"
    );
    let epochs = observed_epochs.lock().expect("observed epochs");
    assert_eq!(epochs.len(), 2);
    assert_ne!(epochs[0], STORE_EPOCH);
    assert_eq!(epochs[1], STORE_EPOCH);
}

#[test]
fn adopts_a_committed_restore_after_the_pre_receipt_crash_boundary() {
    let fixture = Fixture::new();
    fixture
        .kernel
        .writer()
        .call(|connection| {
            connection.execute(
                "UPDATE projects SET description = 'backup' \
                 WHERE id = 'project:administration-test'",
                [],
            )?;
            Ok(())
        })
        .expect("restore adoption probe");
    let target =
        fixture.create_backup("administration:create-backup:restore-adoption", None, false);
    let backup_id = target.committed.value.backup_id.expect("target backup");
    fixture
        .kernel
        .writer()
        .call(|connection| {
            connection.execute(
                "UPDATE projects SET description = 'current' \
                 WHERE id = 'project:administration-test'",
                [],
            )?;
            Ok(())
        })
        .expect("current marker");

    let operation_id = "administration:restore-backup:adopt-committed";
    let create_safety_backup = false;
    let fingerprint = serde_json::to_vec(&(
        PROFILE_ID,
        LIBRARY_ID,
        STORE_ADMINISTRATION_CONTRACT_VERSION,
        "restore_backup",
        &backup_id,
        create_safety_backup,
    ))
    .expect("restore request fingerprint");
    let request_hash = super::sha256(&fingerprint);
    let home = fixture.home().to_path_buf();
    let backup_id_for_install = backup_id.clone();
    let installation = fixture
        .kernel
        .maintenance()
        .run(move |_| {
            super::restore::install_restore(super::restore::InstallRestoreRequest {
                profile_home: &home,
                profile_id: PROFILE_ID,
                library_id: LIBRARY_ID,
                operation_id,
                request_hash: &request_hash,
                requested_store_epoch: STORE_EPOCH,
                backup_id: &backup_id_for_install,
                create_safety_backup,
                existing_journal: None,
                replacement_hook: &|_| Ok(()),
            })
        })
        .expect("committed file replacement");
    assert_ne!(installation.installed_epoch, STORE_EPOCH);
    assert!(
        fixture
            .home()
            .join(".core-store-restore-journal.json")
            .exists()
    );
    let receipt_count = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            connection
                .query_row(
                    "SELECT count(*) FROM core_module_receipts \
                     WHERE module_name = 'store_administration' AND operation_id = ?1",
                    [operation_id],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(Into::into)
        })
        .expect("receipt count before restore adoption");
    assert_eq!(receipt_count, 0);

    let adopted = fixture.restore_backup(operation_id, &backup_id, create_safety_backup);
    assert!(!adopted.committed.receipt.mutation.duplicate);
    assert_eq!(
        adopted.committed.store_epoch.0,
        installation.installed_epoch
    );
    assert!(adopted.event.is_none());
    assert_eq!(
        fixture
            .administration_event(adopted.committed.commit_seq)
            .operation,
        "restore_backup"
    );
    assert!(
        !fixture
            .home()
            .join(".core-store-restore-journal.json")
            .exists()
    );
    let marker = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            connection
                .query_row(
                    "SELECT description FROM projects \
                     WHERE id = 'project:administration-test'",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .map_err(Into::into)
        })
        .expect("adopted restore marker");
    assert_eq!(marker, "backup");
}

#[test]
fn rejects_a_corrupt_restore_candidate_without_touching_the_live_store() {
    let fixture = Fixture::new();
    nodex_platform::private_fs::create_dir(fixture.home().join("assets")).expect("assets root");
    nodex_platform::private_fs::write(fixture.home().join("assets/managed.bin"), b"backup asset")
        .expect("backup asset");
    fixture
        .kernel
        .writer()
        .call(|connection| {
            connection.execute(
                "UPDATE projects SET description = 'backup' \
                 WHERE id = 'project:administration-test'",
                [],
            )?;
            Ok(())
        })
        .expect("restore corruption probe");
    let target = fixture.create_backup("administration:create-backup:corrupt-restore", None, true);
    let backup_id = target.committed.value.backup_id.expect("target backup");
    fixture
        .kernel
        .writer()
        .call(|connection| {
            connection.execute(
                "UPDATE projects SET description = 'current' \
                 WHERE id = 'project:administration-test'",
                [],
            )?;
            Ok(())
        })
        .expect("current marker");
    nodex_platform::private_fs::write(fixture.home().join("assets/managed.bin"), b"current asset")
        .expect("current asset");
    nodex_platform::private_fs::write(
        fixture
            .home()
            .join("backups")
            .join(&backup_id)
            .join("nodex.db"),
        b"not a SQLite database",
    )
    .expect("corrupt backup database");

    let error = fixture
        .module
        .apply(
            &fixture.context(),
            ModuleApplyRequest {
                contract_version: STORE_ADMINISTRATION_CONTRACT_VERSION,
                operation_id: "administration:restore-backup:corrupt".to_owned(),
                store_epoch: StoreEpoch(STORE_EPOCH.to_owned()),
                intent: StoreAdministrationIntent::RestoreBackup {
                    backup_id,
                    create_safety_backup: false,
                },
            },
        )
        .expect_err("corrupt candidate must be rejected");
    assert_eq!(error.code, CoreErrorCode::StoreCorrupt);
    let (marker, store_epoch) = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            Ok((
                connection.query_row(
                    "SELECT description FROM projects \
                     WHERE id = 'project:administration-test'",
                    [],
                    |row| row.get::<_, String>(0),
                )?,
                connection.query_row(
                    "SELECT store_epoch FROM block_store_metadata WHERE id = 1",
                    [],
                    |row| row.get::<_, String>(0),
                )?,
            ))
        })
        .expect("unchanged live store");
    assert_eq!(marker, "current");
    assert_eq!(store_epoch, STORE_EPOCH);
    assert_eq!(
        fs::read(fixture.home().join("assets/managed.bin")).expect("live asset"),
        b"current asset"
    );
    assert!(
        !fixture
            .home()
            .join(".core-store-restore-journal.json")
            .exists()
    );
}

#[test]
fn deletes_one_backup_with_exact_replay_and_rejects_later_restore() {
    let fixture = Fixture::new();
    let target = fixture.create_backup("administration:create-backup:delete", None, false);
    let backup_id = target.committed.value.backup_id.expect("target backup");

    let deleted = fixture.delete_backup("administration:delete-backup:1", &backup_id);
    assert_eq!(
        deleted.committed.value.backup_id.as_deref(),
        Some(backup_id.as_str())
    );
    assert!(!deleted.committed.receipt.mutation.duplicate);
    assert!(deleted.event.is_none());
    assert_eq!(
        fixture
            .administration_event(deleted.committed.commit_seq)
            .backup_ids
            .as_slice(),
        std::slice::from_ref(&backup_id)
    );
    assert!(!fixture.home().join("backups").join(&backup_id).exists());
    let StoreAdministrationReadValue::Backups { backups, .. } = fixture.read(backups_read()) else {
        panic!("backup list")
    };
    assert!(backups.items.is_empty());

    let retry = fixture.delete_backup("administration:delete-backup:1", &backup_id);
    assert!(retry.committed.receipt.mutation.duplicate);
    assert!(retry.event.is_none());
    let restore = fixture
        .module
        .apply(
            &fixture.context(),
            ModuleApplyRequest {
                contract_version: STORE_ADMINISTRATION_CONTRACT_VERSION,
                operation_id: "administration:restore-deleted-backup".to_owned(),
                store_epoch: StoreEpoch(STORE_EPOCH.to_owned()),
                intent: StoreAdministrationIntent::RestoreBackup {
                    backup_id,
                    create_safety_backup: false,
                },
            },
        )
        .expect_err("logically deleted backup cannot be restored");
    assert_eq!(restore.code, CoreErrorCode::NotFound);
}

#[test]
fn exact_delete_retry_finishes_physical_cleanup_after_receipt_commit() {
    let fixture = Fixture::new();
    let target = fixture.create_backup("administration:create-backup:delete-adoption", None, false);
    let backup_id = target.committed.value.backup_id.expect("target backup");
    let operation_id = "administration:delete-backup:adopt";
    let fingerprint = serde_json::to_vec(&(
        PROFILE_ID,
        LIBRARY_ID,
        STORE_ADMINISTRATION_CONTRACT_VERSION,
        StoreEpoch(STORE_EPOCH.to_owned()),
        "delete_backup",
        &backup_id,
    ))
    .expect("delete request fingerprint");
    let request_hash = super::sha256(&fingerprint);
    let context = fixture.context();
    let operation_id_for_write = operation_id.to_owned();
    let backup_id_for_write = backup_id.clone();
    fixture
        .kernel
        .writer()
        .call(move |connection| {
            let committed_at = super::sqlite_now(connection)?;
            super::finish_cleanup_operation(
                connection,
                LIBRARY_ID,
                &context,
                &operation_id_for_write,
                &request_hash,
                STORE_EPOCH,
                "delete_backup",
                Some(&backup_id_for_write),
                std::slice::from_ref(&backup_id_for_write),
                &committed_at,
            )
        })
        .expect("durable delete receipt");
    assert!(fixture.home().join("backups").join(&backup_id).exists());
    let StoreAdministrationReadValue::Backups { backups, .. } = fixture.read(backups_read()) else {
        panic!("backup list")
    };
    assert!(backups.items.is_empty());
    let cleanup_staging = super::backup::stage_backup_deletions(
        fixture.home(),
        operation_id,
        std::slice::from_ref(&backup_id),
    )
    .expect("started physical cleanup");
    assert!(cleanup_staging.exists());
    assert!(!fixture.home().join("backups").join(&backup_id).exists());

    let retry = fixture.delete_backup(operation_id, &backup_id);
    assert!(retry.committed.receipt.mutation.duplicate);
    assert!(!cleanup_staging.exists());
    assert!(!fixture.home().join("backups").join(&backup_id).exists());
}

#[test]
fn prunes_only_automatic_backups_beyond_the_retention_count() {
    let fixture = Fixture::new();
    let mut automatic_ids = Vec::new();
    for index in 0..3 {
        let created = fixture.create_backup_with_trigger(
            &format!("administration:create-backup:auto-{index}"),
            Some(&format!("auto {index}")),
            false,
            BackupTrigger::Auto,
        );
        let backup_id = created.committed.value.backup_id.expect("auto backup");
        automatic_ids.push(backup_id);
    }
    let manual = fixture.create_backup(
        "administration:create-backup:manual-retained",
        Some("manual"),
        false,
    );
    let manual_id = manual.committed.value.backup_id.expect("manual backup");
    let automatic_inventory = super::backup::list_backup_inventory(fixture.home())
        .expect("backup inventory")
        .into_iter()
        .filter(|item| item.trigger == "auto")
        .map(|item| item.record.backup_id)
        .collect::<Vec<_>>();
    let retained_automatic = automatic_inventory[0].clone();
    let expected_removed = automatic_inventory[1..].to_vec();

    let pruned = fixture.prune_backups("administration:prune-backups:1", 1);
    assert!(pruned.event.is_none());
    let removed = fixture
        .administration_event(pruned.committed.commit_seq)
        .backup_ids;
    assert_eq!(removed, expected_removed);
    assert!(fixture.home().join("backups").join(&manual_id).exists());
    assert!(
        fixture
            .home()
            .join("backups")
            .join(&retained_automatic)
            .exists()
    );
    for backup_id in &expected_removed {
        assert!(!fixture.home().join("backups").join(backup_id).exists());
    }
    let StoreAdministrationReadValue::Backups { backups, .. } = fixture.read(backups_read()) else {
        panic!("backup list")
    };
    assert_eq!(backups.items.len(), 2);
    assert!(backups.items.iter().any(|item| item.backup_id == manual_id));
    assert!(
        backups
            .items
            .iter()
            .any(|item| item.backup_id == retained_automatic)
    );

    let retry = fixture.prune_backups("administration:prune-backups:1", 1);
    assert!(retry.committed.receipt.mutation.duplicate);
    assert!(retry.event.is_none());
    assert_eq!(automatic_ids.len(), 3);
}

#[test]
fn prunes_automatic_backups_by_count_and_byte_budget_without_touching_manual_snapshots() {
    let fixture = Fixture::new();
    for index in 0..3 {
        let created = fixture.create_backup_with_trigger(
            &format!("administration:create-backup:byte-budget-{index}"),
            None,
            false,
            BackupTrigger::Auto,
        );
        if index == 0 {
            let published = fixture
                .home()
                .join("backups")
                .join(created.committed.value.backup_id.unwrap());
            let path = published.join("manifest.json");
            let mut manifest: serde_json::Value =
                serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            manifest["version"] = serde_json::json!(4);
            manifest["executionBytes"] = serde_json::json!(123);
            manifest["totalBytes"] =
                serde_json::json!(manifest["totalBytes"].as_u64().unwrap() + 123);
            manifest["integrityEvidence"]["executionTreeSha256"] =
                serde_json::json!("obsolete evidence");
            nodex_platform::private_fs::write(path, serde_json::to_vec(&manifest).unwrap())
                .unwrap();
            nodex_platform::private_fs::create_dir(published.join("agent-runtime")).unwrap();
            nodex_platform::private_fs::write(
                published.join("agent-runtime/old-history"),
                b"obsolete bytes",
            )
            .unwrap();
        }
    }
    let manual = fixture.create_backup(
        "administration:create-backup:manual-byte-budget",
        Some("manual"),
        false,
    );
    let manual_id = manual.committed.value.backup_id.expect("manual backup");
    let automatic = super::backup::list_backup_inventory(fixture.home())
        .expect("backup inventory")
        .into_iter()
        .filter(|item| item.trigger == "auto")
        .collect::<Vec<_>>();
    let newest = automatic.first().expect("automatic backup");

    fixture.prune_backups_with_budget(
        "administration:prune-backups:byte-budget",
        10,
        newest.record.total_bytes,
    );

    let retained =
        super::backup::list_backup_inventory(fixture.home()).expect("retained inventory");
    assert_eq!(
        retained
            .iter()
            .filter(|item| item.trigger == "auto")
            .count(),
        1
    );
    assert!(
        retained
            .iter()
            .any(|item| item.record.backup_id == newest.record.backup_id)
    );
    assert!(
        retained
            .iter()
            .any(|item| item.record.backup_id == manual_id)
    );
}

#[test]
fn reads_and_replays_cleanup_receipts_from_before_the_durable_outcome_envelope() {
    let fixture = Fixture::new();
    let deleted = fixture.create_backup(
        "administration:create-backup:legacy-deleted",
        Some("Legacy deleted"),
        false,
    );
    let deleted_backup_id = deleted
        .committed
        .value
        .backup_id
        .expect("deleted backup ID");
    let retained = fixture.create_backup(
        "administration:create-backup:legacy-retained",
        Some("Legacy retained"),
        false,
    );
    let retained_backup_id = retained
        .committed
        .value
        .backup_id
        .expect("retained backup ID");
    let operation_id = "administration:delete-backup:legacy-outcome";
    let first = fixture.delete_backup(operation_id, &deleted_backup_id);
    assert!(!first.committed.receipt.mutation.duplicate);

    let operation_id_for_write = operation_id.to_owned();
    fixture
        .kernel
        .writer()
        .call(move |connection| {
            let raw = connection.query_row(
                "SELECT result_json FROM core_module_receipts \
                 WHERE module_name = 'store_administration' AND operation_id = ?1",
                [&operation_id_for_write],
                |row| row.get::<_, String>(0),
            )?;
            let current = serde_json::from_str::<serde_json::Value>(&raw)
                .expect("current durable outcome JSON");
            let mut legacy = current
                .get("committed")
                .and_then(serde_json::Value::as_object)
                .cloned()
                .expect("current durable outcome");
            let commit_seq = legacy
                .remove("commit_seq")
                .expect("current commit sequence");
            legacy.insert("event_sequence".to_owned(), commit_seq);
            legacy.insert(
                "_coreDeletedBackupIds".to_owned(),
                current
                    .get("deletedBackupIds")
                    .cloned()
                    .expect("current cleanup identities"),
            );
            let encoded = serde_json::to_string(&legacy).expect("legacy durable outcome JSON");
            connection.execute(
                "UPDATE core_module_receipts SET result_json = ?1 \
                 WHERE module_name = 'store_administration' AND operation_id = ?2",
                rusqlite::params![encoded, operation_id_for_write],
            )?;
            Ok(())
        })
        .expect("legacy durable outcome fixture");

    let StoreAdministrationReadValue::Backups { backups, .. } = fixture.read(backups_read()) else {
        panic!("backup list")
    };
    assert_eq!(backups.items.len(), 1);
    assert_eq!(backups.items[0].backup_id, retained_backup_id);

    let replay = fixture.delete_backup(operation_id, &deleted_backup_id);
    assert!(replay.committed.receipt.mutation.duplicate);
    assert_eq!(replay.committed.commit_seq, first.committed.commit_seq);
}

#[test]
fn runs_supported_read_only_maintenance_without_journaling_idle_work() {
    let fixture = Fixture::new();
    let commit_head_before = fixture
        .kernel
        .readers()
        .read_default(|connection| crate::infrastructure::local_commit::head(connection))
        .expect("maintenance baseline");
    let tasks = vec![
        MaintenanceTask::BlockRetention,
        MaintenanceTask::HistoryRetention,
        MaintenanceTask::DocumentCompaction,
        MaintenanceTask::DocumentRevisionFinalize,
        MaintenanceTask::ForeignKeyCheck,
        MaintenanceTask::IntegrityCheck,
    ];
    let maintained = fixture
        .run_maintenance("administration:maintenance:1", tasks)
        .expect("maintenance pass");
    assert_eq!(
        maintained.committed.value.completed_tasks,
        [
            MaintenanceTask::IntegrityCheck,
            MaintenanceTask::ForeignKeyCheck,
            MaintenanceTask::DocumentRevisionFinalize,
            MaintenanceTask::DocumentCompaction,
            MaintenanceTask::HistoryRetention,
            MaintenanceTask::BlockRetention,
        ]
    );
    assert!(maintained.event.is_none());
    assert_eq!(
        fixture
            .kernel
            .readers()
            .read_default(|connection| crate::infrastructure::local_commit::head(connection))
            .expect("maintenance result"),
        commit_head_before
    );
    assert_eq!(
        fixture.read(StoreAdministrationRead::Status),
        StoreAdministrationReadValue::Status {
            readiness: StoreReadiness::Ready,
            schema_version: u32::try_from(CURRENT_STORE_REVISION).expect("schema version fits u32"),
            schema_owner: SchemaOwner::Rust,
            integrity: StoreIntegrity::Ok,
        }
    );

    let retry = fixture
        .run_maintenance(
            "administration:maintenance:1",
            vec![
                MaintenanceTask::IntegrityCheck,
                MaintenanceTask::ForeignKeyCheck,
                MaintenanceTask::DocumentRevisionFinalize,
                MaintenanceTask::DocumentCompaction,
                MaintenanceTask::HistoryRetention,
                MaintenanceTask::BlockRetention,
            ],
        )
        .expect("repeat read-only maintenance");
    assert!(!retry.committed.receipt.mutation.duplicate);
    assert!(retry.event.is_none());
    let receipt_exists = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            Ok(connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM core_module_receipts \
                 WHERE module_name = 'store_administration' AND operation_id = ?1)",
                ["administration:maintenance:1"],
                |row| row.get::<_, i64>(0),
            )?)
        })
        .expect("read-only maintenance receipt existence");
    assert_eq!(receipt_exists, 0);

    let duplicate = fixture
        .run_maintenance(
            "administration:maintenance:duplicate-task",
            vec![
                MaintenanceTask::IntegrityCheck,
                MaintenanceTask::IntegrityCheck,
            ],
        )
        .expect_err("duplicate maintenance task");
    assert_eq!(duplicate.code, CoreErrorCode::InvalidInput);

    let orphaned_policy = fixture
        .run_maintenance_with_policy(
            "administration:maintenance:orphaned-policy",
            vec![MaintenanceTask::IntegrityCheck],
            Some(0),
        )
        .expect_err("Block retention policy without its task");
    assert_eq!(orphaned_policy.code, CoreErrorCode::InvalidInput);

    let policy = fixture
        .run_maintenance_with_policy(
            "administration:maintenance:policy",
            vec![MaintenanceTask::BlockRetention],
            Some(0),
        )
        .expect("configured Block retention");
    assert!(!policy.committed.receipt.mutation.duplicate);
    let revised_policy = fixture
        .run_maintenance_with_policy(
            "administration:maintenance:policy",
            vec![MaintenanceTask::BlockRetention],
            Some(1),
        )
        .expect("read-only maintenance identity may be reused without a durable outcome");
    assert!(!revised_policy.committed.receipt.mutation.duplicate);
}

#[test]
fn maintenance_due_work_token_is_stable_for_one_bounded_operational_pass() {
    let fixture = Fixture::new();
    fixture.create_backup(
        "administration:create-backup:retention-candidate",
        None,
        false,
    );
    fixture.create_backup("administration:create-backup:retention-head", None, false);
    fixture
        .kernel
        .writer()
        .call(|connection| {
            connection.execute(
                "UPDATE local_commit_retention_metadata SET sealed_at_ms = 1",
                [],
            )?;
            Ok(())
        })
        .expect("age Operational Journal candidate");
    let StoreAdministrationReadValue::MaintenancePlan { plan } =
        fixture.read(StoreAdministrationRead::MaintenancePlan {
            tasks: vec![MaintenanceTask::OperationalJournal],
            block_retention_count: None,
        })
    else {
        panic!("maintenance plan")
    };
    let work_token = plan.work_token.expect("due work token");
    assert_eq!(plan.due_tasks, [MaintenanceTask::OperationalJournal]);
    let receipt_count_before = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            Ok(connection.query_row(
                "SELECT (SELECT count(*) FROM core_module_receipts) \
                          + (SELECT count(*) FROM detached_module_receipts)",
                [],
                |row| row.get::<_, i64>(0),
            )?)
        })
        .expect("receipt count before Operational Journal pass");

    fixture
        .run_maintenance_with_token(
            "administration:maintenance:operational",
            vec![MaintenanceTask::OperationalJournal],
            None,
            Some(work_token.clone()),
        )
        .expect("run planned Operational Journal pass");
    let receipt_count = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            Ok(connection.query_row(
                "SELECT (SELECT count(*) FROM core_module_receipts) \
                          + (SELECT count(*) FROM detached_module_receipts)",
                [],
                |row| row.get::<_, i64>(0),
            )?)
        })
        .expect("receipt count");
    assert_eq!(receipt_count, receipt_count_before);
    let stale = fixture
        .run_maintenance_with_token(
            "administration:maintenance:stale-operational",
            vec![MaintenanceTask::OperationalJournal],
            None,
            Some(work_token),
        )
        .expect_err("consumed work token is stale");
    assert_eq!(stale.code, CoreErrorCode::Conflict);
    assert_eq!(
        fixture
            .kernel
            .readers()
            .read_default(|connection| {
                Ok(connection.query_row(
                    "SELECT (SELECT count(*) FROM core_module_receipts) \
                          + (SELECT count(*) FROM detached_module_receipts)",
                    [],
                    |row| row.get::<_, i64>(0),
                )?)
            })
            .expect("stable receipt count"),
        receipt_count
    );
}

#[test]
fn failed_foreign_key_maintenance_marks_integrity_failed_without_a_receipt() {
    let fixture = Fixture::new();
    fixture
        .kernel
        .writer()
        .call(|connection| {
            connection.execute_batch(
                "PRAGMA foreign_keys = OFF; \
                 INSERT INTO libraries(id, profile_id, created_at, updated_at) \
                 VALUES ('library:orphan', 'profile:missing', \
                   '2026-07-19T00:00:00.000Z', '2026-07-19T00:00:00.000Z'); \
                 PRAGMA foreign_keys = ON;",
            )?;
            Ok(())
        })
        .expect("foreign key corruption fixture");

    let error = fixture
        .run_maintenance(
            "administration:maintenance:foreign-key-failure",
            vec![MaintenanceTask::ForeignKeyCheck],
        )
        .expect_err("foreign key maintenance failure");
    assert_eq!(error.code, CoreErrorCode::StoreCorrupt);
    assert_eq!(
        fixture.read(StoreAdministrationRead::Status),
        StoreAdministrationReadValue::Status {
            readiness: StoreReadiness::Ready,
            schema_version: u32::try_from(CURRENT_STORE_REVISION).expect("schema version fits u32"),
            schema_owner: SchemaOwner::Rust,
            integrity: StoreIntegrity::Failed,
        }
    );
    let receipt_exists = fixture
        .kernel
        .readers()
        .read_default(|connection| {
            connection
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM core_module_receipts \
                     WHERE module_name = 'store_administration' AND operation_id = ?1)",
                    ["administration:maintenance:foreign-key-failure"],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(Into::into)
        })
        .expect("failed maintenance receipt existence");
    assert_eq!(receipt_exists, 0);
}
