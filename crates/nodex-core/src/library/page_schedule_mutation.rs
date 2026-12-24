//! Commits schedule changes as one Library mutation. A Status the change completes or reopens
//! belongs to the same commit, so one undo restores both.
use std::collections::BTreeMap;

use nodex_core_contracts::schedule::{PageScheduleEdit, PageScheduleSnapshot};
use nodex_core_contracts::{BoundModuleContext, ModuleName};
use rusqlite::{Connection, OptionalExtension, params};

use super::LibraryApplyOutcome;
use super::mutation::{
    MutationEffects, library_commit_result, refresh_page_intrinsic_projection, seal_mutation,
    sqlite_now,
};
use crate::infrastructure::durable_mutation::{self, OperationIdentity};
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};
use crate::schedule::{ScheduleCommand, change_page_schedules, restore_page_schedules};

pub(super) enum ScheduleRequest<'a> {
    Change(&'a [PageScheduleEdit]),
    Restore(&'a [PageScheduleSnapshot]),
}

pub(super) fn apply(
    connection: &Connection,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    zone: Option<&str>,
    request: ScheduleRequest<'_>,
) -> Result<LibraryApplyOutcome, StoreError> {
    let reader = crate::schedule::time::reader_zone(zone)?;
    let now = sqlite_now(connection)?;
    let result = durable_mutation::run(
        connection,
        OperationIdentity {
            module: ModuleName::Library,
            module_name: "library",
            operation_id,
            intent_hash: request_hash,
            store_epoch,
            committed_at: &now,
            context,
        },
        |scope| {
            let command = ScheduleCommand {
                library_id: &context.library_id.0,
                context,
                operation_id,
                reader,
                now: &now,
            };
            let outcome = match request {
                ScheduleRequest::Change(edits) => {
                    change_page_schedules(connection, &command, edits)
                }
                ScheduleRequest::Restore(snapshots) => {
                    restore_page_schedules(connection, &command, snapshots)
                }
            }?;
            let page_ids = outcome
                .commits
                .iter()
                .map(|commit| commit.page_id.clone())
                .collect::<Vec<_>>();
            let mut effects = MutationEffects {
                project_id: context.project_id.as_ref().map(|id| id.0.clone()),
                operation_kind: "change_page_schedules",
                change_kind: "block_mutation",
                did_mutate: true,
                affected_block_ids: page_ids.clone(),
                affected_page_ids: page_ids,
                committed_revisions: outcome
                    .metadata_revisions
                    .iter()
                    .map(|(page_id, revision)| (format!("page:{page_id}:metadata"), *revision))
                    .collect::<BTreeMap<_, _>>(),
                page_schedules: outcome.commits,
                committed_at: now.clone(),
                ..Default::default()
            };
            if let Some(receipt) = outcome.database {
                effects
                    .committed_revisions
                    .extend(receipt.committed_revisions);
                effects.affected_database_ids = receipt.affected_database_ids;
                effects.affected_view_ids = receipt.affected_view_ids;
                effects.affected_parent_keys = receipt
                    .affected_data_source_ids
                    .iter()
                    .map(|id| format!("data_source:{id}"))
                    .collect();
            }
            seal_mutation(scope, context, operation_id, effects)
        },
    )?;
    library_commit_result(connection, result)
}

/// Record that something the Page owns outside its Document changed, and return the new
/// metadata revision.
pub(crate) fn touch_page_metadata(
    connection: &Connection,
    page_id: &str,
    now: &str,
) -> Result<i64, StoreError> {
    let revision = connection
        .query_row(
            "UPDATE blocks SET metadata_revision = metadata_revision + 1, updated_at = ?1 \
             WHERE id = ?2 AND type = 'page' AND lifecycle = 'active' \
             RETURNING metadata_revision",
            params![now, page_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| {
            StoreError::new(
                StoreErrorCode::NotFound,
                "Restore this Page before changing its schedule",
                false,
            )
        })?;
    refresh_page_intrinsic_projection(connection, page_id, now)?;
    connection.execute(
        "UPDATE page_read_model SET projection_version = projection_version + 1, \
           updated_at = ?1 WHERE page_block_id = ?2",
        params![now, page_id],
    )?;
    Ok(revision)
}
