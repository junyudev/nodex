//! Schedule commands inside an owning Library commit. A Status that a completed occurrence
//! changes is part of the same commit and of the same undo.
use std::collections::{BTreeMap, BTreeSet};

use chrono::Utc;
use chrono_tz::Tz;
use nodex_core_contracts::BoundModuleContext;
use nodex_core_contracts::actor::Actor;
use nodex_core_contracts::database::{
    DatabaseIntent, DatabasePagePropertyAddress, DatabasePropertyValueEdit,
    DatabasePropertyValueInput, DatabasePropertyValueMutation, DatabaseReceipt,
};
use nodex_core_contracts::schedule::{
    PageOccurrenceRecord, PageOccurrenceSnapshot, PageScheduleChange, PageScheduleCommit,
    PageScheduleDraft, PageScheduleEdit, PageScheduleSettings, PageScheduleSnapshot,
};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::plan::{Moment, PageEffect, Record, Schedule};
use super::{invalid, not_found, store};
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};

const MAX_EDITS: usize = 200;

pub(crate) struct ScheduleCommand<'a> {
    pub library_id: &'a str,
    pub context: &'a BoundModuleContext,
    pub operation_id: &'a str,
    /// The zone the caller's slots are written in.
    pub reader: Tz,
    pub now: &'a str,
}

pub(crate) struct ScheduleOutcome {
    pub commits: Vec<PageScheduleCommit>,
    pub metadata_revisions: BTreeMap<String, i64>,
    pub database: Option<DatabaseReceipt>,
}

struct Status {
    data_source_id: String,
    value: Option<String>,
    revision: i64,
}

impl Status {
    fn closed(&self) -> bool {
        matches!(self.value.as_deref(), Some("done" | "canceled"))
    }
}

struct Target {
    page_id: String,
    before: Option<Schedule>,
    after: Schedule,
    status: Option<Status>,
    new_status: Option<String>,
    keys: Vec<String>,
}

pub(crate) fn change_page_schedules(
    connection: &Connection,
    command: &ScheduleCommand<'_>,
    edits: &[PageScheduleEdit],
) -> Result<ScheduleOutcome, StoreError> {
    if edits.is_empty() || edits.len() > MAX_EDITS {
        return Err(invalid("One command changes from 1 to 200 schedules"));
    }
    let shared = is_shared(connection, command.library_id)?;
    let mut targets = Vec::<Target>::new();
    let mut mint = occurrence_ids(command.operation_id);
    for edit in edits {
        let index = match targets.iter().position(|item| item.page_id == edit.page_id) {
            Some(index) => index,
            None => {
                targets.push(target(connection, command, &edit.page_id)?);
                targets.len() - 1
            }
        };
        let target = &mut targets[index];
        let page_done = match (&target.new_status, &target.status) {
            (Some(status), _) => status == "done",
            (None, Some(status)) => status.closed(),
            (None, None) => false,
        };
        let applied = target.after.apply(
            &edit.change,
            &mut Moment {
                now: Utc::now(),
                reader: command.reader,
                shared,
                page_done,
                has_status: target.status.is_some(),
                session: acting_session(command.context),
                mint: &mut mint,
            },
        )?;
        target.keys.extend(applied.key);
        match applied.page {
            Some(PageEffect::Complete) => target.new_status = Some("done".to_owned()),
            Some(PageEffect::Reopen) => target.new_status = Some("plan".to_owned()),
            None => {}
        }
    }
    commit(connection, command, targets)
}

/// The chat behind a change, whether an Agent made it itself or a person's command carried it.
fn acting_session(context: &BoundModuleContext) -> Option<&str> {
    match &context.actor {
        Actor::Agent { session_id, .. } => Some(session_id),
        _ => context
            .agent_attribution
            .as_ref()
            .map(|agent| agent.session_id.as_str()),
    }
}

pub(crate) fn restore_page_schedules(
    connection: &Connection,
    command: &ScheduleCommand<'_>,
    snapshots: &[PageScheduleSnapshot],
) -> Result<ScheduleOutcome, StoreError> {
    if snapshots.is_empty() || snapshots.len() > MAX_EDITS {
        return Err(invalid("One command restores from 1 to 200 schedules"));
    }
    let pages = snapshots
        .iter()
        .map(|snapshot| &snapshot.page_id)
        .collect::<BTreeSet<_>>();
    if pages.len() != snapshots.len() {
        return Err(invalid("A restore names each Page once"));
    }
    let targets = snapshots
        .iter()
        .map(|snapshot| {
            let mut target = target(connection, command, &snapshot.page_id)?;
            let status = target.status.as_ref().filter(|_| snapshot.status.is_some());
            let present = state_mark(
                &target.after,
                status.and_then(|status| status.value.as_deref()),
            )?;
            if present != snapshot.expected {
                return Err(StoreError::new(
                    StoreErrorCode::RevisionConflict,
                    "The schedule changed after this, so it cannot be undone",
                    false,
                ));
            }
            let mut schedule = match &snapshot.settings {
                Some(settings) => Schedule::from_settings(settings)?,
                None => Schedule::default(),
            };
            schedule.records = std::mem::take(&mut target.after.records);
            for PageOccurrenceSnapshot { key, record } in &snapshot.occurrences {
                match record {
                    Some(record) => {
                        schedule
                            .records
                            .insert(key.clone(), Record::from_contract(record)?);
                    }
                    None => {
                        schedule.records.remove(key);
                    }
                }
            }
            target.after = schedule;
            target.new_status = snapshot.status.clone();
            Ok(target)
        })
        .collect::<Result<Vec<_>, _>>()?;
    commit(connection, command, targets)
}

/// Names what a schedule says, and a Status with it, whenever and by whomever it was written.
fn state_mark(schedule: &Schedule, status: Option<&str>) -> Result<String, StoreError> {
    let empty = Schedule::default();
    let schedule = if schedule.is_empty() {
        &empty
    } else {
        schedule
    };
    let records = schedule
        .records
        .iter()
        .map(|(key, record)| (key, record.contract()))
        .collect::<Vec<_>>();
    let state = serde_json::to_vec(&(schedule.settings(), records, status))
        .map_err(|_| invalid("A schedule cannot be described"))?;
    Ok(crate::document::sha256(&state))
}

fn target(
    connection: &Connection,
    command: &ScheduleCommand<'_>,
    page_id: &str,
) -> Result<Target, StoreError> {
    crate::library::require_page_write_access(connection, command.library_id, page_id)?;
    let before = store::load(connection, page_id)?.map(|item| item.schedule);
    Ok(Target {
        page_id: page_id.to_owned(),
        after: before.clone().unwrap_or_default(),
        before,
        status: read_status(connection, page_id)?,
        new_status: None,
        keys: Vec::new(),
    })
}

fn read_status(connection: &Connection, page_id: &str) -> Result<Option<Status>, StoreError> {
    Ok(connection
        .query_row(
            "SELECT membership.data_source_id, json_extract(status.value_json, '$'), \
               COALESCE(status.revision, 0) \
             FROM data_source_page_memberships membership \
             JOIN data_source_properties property \
               ON property.data_source_id = membership.data_source_id \
               AND property.id = 'status' AND property.lifecycle = 'active' \
             LEFT JOIN data_source_property_values status \
               ON status.data_source_id = membership.data_source_id \
               AND status.membership_id = membership.id AND status.property_id = property.id \
             WHERE membership.page_block_id = ?1 AND membership.removed_at IS NULL",
            [page_id],
            |row| {
                Ok(Status {
                    data_source_id: row.get(0)?,
                    value: row.get(1)?,
                    revision: row.get(2)?,
                })
            },
        )
        .optional()?)
}

fn commit(
    connection: &Connection,
    command: &ScheduleCommand<'_>,
    targets: Vec<Target>,
) -> Result<ScheduleOutcome, StoreError> {
    let edits = targets
        .iter()
        .filter_map(|target| {
            let status = target.status.as_ref()?;
            let value = target.new_status.as_ref()?;
            (status.value.as_ref() != Some(value)).then(|| DatabasePropertyValueMutation {
                expected_membership_revision: None,
                address: DatabasePagePropertyAddress {
                    data_source_id: status.data_source_id.clone(),
                    page_id: target.page_id.clone(),
                    property_id: crate::database::property_semantics::STATUS_PROPERTY_ID.to_owned(),
                },
                edit: DatabasePropertyValueEdit::Replace {
                    expected_value_revision: status.revision,
                    value: DatabasePropertyValueInput::Select {
                        option_id: value.clone(),
                    },
                },
            })
        })
        .collect::<Vec<_>>();
    let database = (!edits.is_empty())
        .then(|| {
            crate::database::apply_intents_as_collaborator(
                connection,
                command.library_id,
                command.context,
                command.operation_id,
                &[DatabaseIntent::EditPropertyValues { edits }],
                command.now,
            )
        })
        .transpose()?;

    let mut commits = Vec::with_capacity(targets.len());
    let mut metadata_revisions = BTreeMap::new();
    for target in targets {
        let revision =
            crate::library::touch_page_metadata(connection, &target.page_id, command.now)?;
        store::save(
            connection,
            command.library_id,
            &target.page_id,
            target.before.as_ref(),
            &target.after,
            revision,
            command.now,
        )?;
        metadata_revisions.insert(target.page_id.clone(), revision);
        let empty = Schedule::default();
        let before = target.before.as_ref().unwrap_or(&empty);
        let occurrences = before
            .records
            .keys()
            .chain(target.after.records.keys())
            .filter(|key| before.records.get(*key) != target.after.records.get(*key))
            .collect::<BTreeSet<_>>()
            .into_iter()
            .map(|key| PageOccurrenceSnapshot {
                key: key.clone(),
                record: before.records.get(key).map(Record::contract),
            })
            .collect();
        let previous_status = target.new_status.as_ref().and_then(|value| {
            target
                .status
                .as_ref()
                .and_then(|status| status.value.clone())
                .filter(|previous| previous != value)
        });
        commits.push(PageScheduleCommit {
            undo: PageScheduleSnapshot {
                page_id: target.page_id.clone(),
                expected: state_mark(
                    &target.after,
                    target
                        .new_status
                        .as_deref()
                        .filter(|_| previous_status.is_some()),
                )?,
                settings: target.before.as_ref().map(Schedule::settings),
                occurrences,
                status: previous_status,
            },
            schedule: super::page_schedule(connection, &target.page_id, command.reader)?,
            page_id: target.page_id,
            keys: target.keys,
        });
    }
    Ok(ScheduleOutcome {
        commits,
        metadata_revisions,
        database,
    })
}

/// The schedule a new Page starts with.
pub(crate) fn begin_page_schedule(
    connection: &Connection,
    library_id: &str,
    page_id: &str,
    operation_id: &str,
    draft: &PageScheduleDraft,
    now: &str,
) -> Result<(), StoreError> {
    let mut moment = Moment {
        now: Utc::now(),
        reader: super::time::reader_zone(draft.zone.as_deref())?,
        shared: is_shared(connection, library_id)?,
        page_done: false,
        has_status: false,
        session: None,
        mint: &mut occurrence_ids(operation_id),
    };
    let mut schedule = Schedule::default();
    for change in [
        PageScheduleChange::Set {
            slot: draft.slot.clone(),
            repeat: draft.repeat.clone(),
        },
        PageScheduleChange::SetReminders {
            reminders: draft.reminders.clone(),
        },
    ] {
        schedule.apply(&change, &mut moment)?;
    }
    begin(connection, library_id, page_id, &schedule, now)
}

/// Several people read this Library, so a timed plan names its zone.
fn is_shared(connection: &Connection, library_id: &str) -> Result<bool, StoreError> {
    Ok(connection.query_row(
        "SELECT count(*) > 1 FROM members WHERE library_id = ?1 AND lifecycle = 'active'",
        [library_id],
        |row| row.get(0),
    )?)
}

/// A schedule held outside the store by structural history.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CapturedSchedule {
    settings: PageScheduleSettings,
    records: BTreeMap<String, PageOccurrenceRecord>,
}

impl CapturedSchedule {
    pub fn read(connection: &Connection, page_id: &str) -> Result<Option<Self>, StoreError> {
        Ok(store::load(connection, page_id)?.map(|stored| Self {
            settings: stored.schedule.settings(),
            records: stored
                .schedule
                .records
                .iter()
                .map(|(key, record)| (key.clone(), record.contract()))
                .collect(),
        }))
    }

    fn schedule(&self) -> Result<Schedule, StoreError> {
        let mut schedule = Schedule::from_settings(&self.settings)?;
        for (key, record) in &self.records {
            schedule
                .records
                .insert(key.clone(), Record::from_contract(record)?);
        }
        Ok(schedule)
    }

    /// Give the same Page its schedule back.
    pub fn restore(
        &self,
        connection: &Connection,
        library_id: &str,
        page_id: &str,
        now: &str,
    ) -> Result<(), StoreError> {
        begin(connection, library_id, page_id, &self.schedule()?, now)
    }

    /// Give a copy of the Page the part of the plan that is still open.
    pub fn copy_to(
        &self,
        connection: &Connection,
        library_id: &str,
        page_id: &str,
        now: &str,
    ) -> Result<(), StoreError> {
        let schedule = self.schedule()?;
        let clock = schedule.clock(super::time::machine_zone());
        let mut mint = occurrence_ids(page_id);
        let copy = schedule.for_copy(super::time::local(clock, Utc::now()), &mut mint);
        begin(connection, library_id, page_id, &copy, now)
    }
}

/// Write the first schedule of a Page that has none.
fn begin(
    connection: &Connection,
    library_id: &str,
    page_id: &str,
    schedule: &Schedule,
    now: &str,
) -> Result<(), StoreError> {
    let revision = connection
        .query_row(
            "SELECT metadata_revision FROM blocks WHERE id = ?1",
            [page_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| not_found("The scheduled Page is unavailable"))?;
    store::save(
        connection, library_id, page_id, None, schedule, revision, now,
    )
}

/// New occurrence keys that repeat when the same operation runs again.
fn occurrence_ids(seed: &str) -> impl FnMut() -> String {
    let mut minted = 0_usize;
    move || {
        minted += 1;
        crate::domain::identity::stable_uuid_v7(seed, "schedule-occurrence", &minted.to_string())
    }
}
