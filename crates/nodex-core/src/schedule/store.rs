//! `page_schedules` holds one row per scheduled Page: its zone, reminders, repeat rules and
//! the days it spans. `page_occurrences` holds one row per record.
use std::collections::BTreeMap;

use chrono::{NaiveDate, Utc};
use nodex_core_contracts::library::ProjectedScheduleV1;
use nodex_core_contracts::schedule::{PageScheduleSettings, ScheduleProposal, ScheduleRule};
use rusqlite::functions::FunctionFlags;
use rusqlite::{Connection, OptionalExtension, params};

use super::corrupt;
use super::plan::{Record, Schedule};
use super::time::{Slot, format_day};
use crate::infrastructure::sqlite::StoreError;

/// Correlated SQL for whether the Page's workflow is over. The caller names the Page column.
pub(crate) fn closed_sql(page: &str) -> String {
    format!(
        "EXISTS(SELECT 1 FROM data_source_page_memberships closed_membership \
           JOIN data_source_property_values closed_status \
             ON closed_status.membership_id = closed_membership.id \
             AND closed_status.data_source_id = closed_membership.data_source_id \
             AND closed_status.property_id = 'status' \
           WHERE closed_membership.page_block_id = {page} \
             AND closed_membership.removed_at IS NULL \
             AND json_extract(closed_status.value_json, '$') IN ('done', 'canceled'))"
    )
}

fn records_sql(page: &str) -> String {
    format!(
        "(SELECT json_group_array(json_array(record.key, record.start_local, record.length, \
           record.state, record.settled_at, json(record.proposal_json))) \
         FROM page_occurrences record WHERE record.page_id = {page})"
    )
}

/// Correlated SQL for the built-in schedule field's JSON value. Filters and sorts read the
/// same current occurrence a row shows.
pub(crate) fn value_sql(page: &str) -> String {
    format!(
        "(SELECT json_quote(nodex_schedule_value(schedule.zone, schedule.rules_json, {records}, \
           {closed})) FROM page_schedules schedule WHERE schedule.page_id = {page})",
        records = records_sql("schedule.page_id"),
        closed = closed_sql("schedule.page_id"),
    )
}

/// Correlated SQL for whether the time planned for the Page is still to come.
pub(crate) fn ahead_sql(page: &str) -> String {
    format!(
        "EXISTS(SELECT 1 FROM page_schedules schedule WHERE schedule.page_id = {page} \
           AND nodex_schedule_is_ahead(schedule.zone, schedule.rules_json, {records}))",
        records = records_sql("schedule.page_id"),
    )
}

/// A Page's current occurrence, its pinned zone and its repeat, as its metadata shows them.
pub(crate) fn describe(
    connection: &Connection,
    page_id: &str,
) -> Result<Option<ProjectedScheduleV1>, StoreError> {
    let Some(Stored { schedule, .. }) = load(connection, page_id)? else {
        return Ok(None);
    };
    let closed = is_closed(connection, page_id)?;
    Ok(schedule
        .field_value(Utc::now(), closed)
        .map(|when| ProjectedScheduleV1 {
            when,
            timezone: schedule.zone.map(|zone| zone.name().to_owned()),
            repeat: schedule.rules.last().map(super::rule::Rule::rrule),
        }))
}

pub(crate) fn is_closed(connection: &Connection, page_id: &str) -> Result<bool, StoreError> {
    Ok(
        connection.query_row(&format!("SELECT {}", closed_sql("?1")), [page_id], |row| {
            row.get(0)
        })?,
    )
}

/// Every scheduled Page's field value and revision.
pub(crate) fn field_values<P: AsRef<str> + serde::Serialize>(
    connection: &Connection,
    page_ids: &[P],
) -> Result<BTreeMap<String, (String, i64)>, StoreError> {
    let sql = format!(
        "SELECT schedule.page_id, json_extract({}, '$'), schedule.revision \
         FROM json_each(?1) wanted JOIN page_schedules schedule ON schedule.page_id = wanted.value",
        value_sql("wanted.value")
    );
    Ok(connection
        .prepare_cached(&sql)?
        .query_map([encode(&page_ids)?], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })?
        .filter_map(|row| match row {
            Ok((page_id, value, revision)) => value.map(|value| Ok((page_id, (value, revision)))),
            Err(error) => Some(Err(error)),
        })
        .collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn register(connection: &Connection) -> Result<(), StoreError> {
    connection.create_scalar_function(
        "nodex_schedule_is_ahead",
        3,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DIRECTONLY,
        |context| {
            let schedule = decode(
                context.get::<Option<String>>(0)?,
                "[]",
                context.get_raw(1).as_str()?,
                context.get_raw(2).as_str()?,
            )
            .map_err(|error| rusqlite::Error::UserFunctionError(Box::new(error)))?;
            Ok(schedule.is_ahead(Utc::now()))
        },
    )?;
    connection.create_scalar_function(
        "nodex_schedule_value",
        4,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DIRECTONLY,
        |context| {
            let schedule = decode(
                context.get::<Option<String>>(0)?,
                "[]",
                context.get_raw(1).as_str()?,
                context.get_raw(2).as_str()?,
            )
            .map_err(|error| rusqlite::Error::UserFunctionError(Box::new(error)))?;
            Ok(schedule.field_value(Utc::now(), context.get(3)?))
        },
    )?;
    Ok(())
}

pub(crate) struct Stored {
    pub schedule: Schedule,
    pub revision: i64,
}

type RecordRow = (
    String,
    Option<String>,
    Option<u32>,
    Option<String>,
    Option<String>,
    Option<ScheduleProposal>,
);

fn decode(
    zone: Option<String>,
    reminders: &str,
    rules: &str,
    records: &str,
) -> Result<Schedule, StoreError> {
    let settings = PageScheduleSettings {
        zone,
        reminders: serde_json::from_str(reminders)
            .map_err(|_| corrupt("Stored schedule reminders are invalid"))?,
        rules: serde_json::from_str::<Vec<ScheduleRule>>(rules)
            .map_err(|_| corrupt("Stored schedule rules are invalid"))?,
    };
    let mut schedule = Schedule::from_settings(&settings)
        .map_err(|_| corrupt("Stored schedule settings are invalid"))?;
    schedule.records = serde_json::from_str::<Vec<RecordRow>>(records)
        .map_err(|_| corrupt("Stored schedule records are invalid"))?
        .into_iter()
        .map(|(key, start, length, state, settled_at, proposal)| {
            let slot = match (start, length) {
                (Some(start), Some(length)) => Some(
                    Slot::parse(&start, length)
                        .map_err(|_| corrupt("Stored occurrence time is invalid"))?,
                ),
                _ => None,
            };
            let record = match (state.as_deref(), slot) {
                (Some("proposed"), Some(slot)) => Record::Proposed {
                    slot,
                    proposal: proposal
                        .ok_or_else(|| corrupt("Stored occurrence state is invalid"))?,
                },
                (None, Some(slot)) => Record::Open(slot),
                (Some("done"), Some(slot)) => Record::Done {
                    slot,
                    settled_at: settled_at.unwrap_or_default(),
                },
                (Some("skipped"), None) => Record::Skipped,
                _ => return Err(corrupt("Stored occurrence state is invalid")),
            };
            Ok((key, record))
        })
        .collect::<Result<BTreeMap<_, _>, StoreError>>()?;
    Ok(schedule)
}

const SELECT: &str = "SELECT schedule.page_id, schedule.zone, schedule.reminders_json, \
   schedule.rules_json, schedule.revision, ";

fn stored(row: &rusqlite::Row<'_>) -> rusqlite::Result<(String, Result<Stored, StoreError>)> {
    let revision = row.get(4)?;
    let schedule = decode(
        row.get(1)?,
        row.get_ref(2)?.as_str()?,
        row.get_ref(3)?.as_str()?,
        row.get_ref(5)?.as_str()?,
    );
    Ok((
        row.get(0)?,
        schedule.map(|schedule| Stored { schedule, revision }),
    ))
}

pub(crate) fn load(connection: &Connection, page_id: &str) -> Result<Option<Stored>, StoreError> {
    let sql = format!(
        "{SELECT}{} FROM page_schedules schedule WHERE schedule.page_id = ?1",
        records_sql("schedule.page_id")
    );
    connection
        .prepare_cached(&sql)?
        .query_row([page_id], stored)
        .optional()?
        .map(|(_, value)| value)
        .transpose()
}

/// Every schedule of the Library that can have an occurrence between two days in any zone.
pub(crate) fn between(
    connection: &Connection,
    library_id: &str,
    first: NaiveDate,
    last: NaiveDate,
) -> Result<Vec<(String, Stored)>, StoreError> {
    let sql = format!(
        "{SELECT}{} FROM page_schedules schedule \
         JOIN blocks block ON block.id = schedule.page_id AND block.lifecycle = 'active' \
         WHERE schedule.library_id = ?1 AND schedule.first_day <= ?3 \
           AND (schedule.last_day IS NULL OR schedule.last_day >= ?2) \
         ORDER BY schedule.page_id",
        records_sql("schedule.page_id")
    );
    connection
        .prepare_cached(&sql)?
        .query_map(
            params![
                library_id,
                format_day(super::time::add_days(first, -1)),
                format_day(super::time::add_days(last, 1)),
            ],
            stored,
        )?
        .map(|row| {
            let (page_id, value) = row?;
            Ok((page_id, value?))
        })
        .collect()
}

/// Write only what changed. An empty schedule leaves no row.
pub(crate) fn save(
    connection: &Connection,
    library_id: &str,
    page_id: &str,
    before: Option<&Schedule>,
    after: &Schedule,
    revision: i64,
    now: &str,
) -> Result<(), StoreError> {
    let Some((first, last)) = after.bounds() else {
        connection.execute("DELETE FROM page_schedules WHERE page_id = ?1", [page_id])?;
        return Ok(());
    };
    let settings = after.settings();
    connection.execute(
        "INSERT INTO page_schedules(page_id, library_id, zone, reminders_json, rules_json, \
           first_day, last_day, revision, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9) \
         ON CONFLICT(page_id) DO UPDATE SET zone = excluded.zone, \
           reminders_json = excluded.reminders_json, rules_json = excluded.rules_json, \
           first_day = excluded.first_day, last_day = excluded.last_day, \
           revision = excluded.revision, updated_at = excluded.updated_at",
        params![
            page_id,
            library_id,
            settings.zone,
            encode(&settings.reminders)?,
            encode(&settings.rules)?,
            format_day(first),
            last.map(format_day),
            revision,
            now,
        ],
    )?;
    let empty = BTreeMap::new();
    let previous = before.map_or(&empty, |schedule| &schedule.records);
    let mut remove = connection
        .prepare_cached("DELETE FROM page_occurrences WHERE page_id = ?1 AND key = ?2")?;
    for key in previous
        .keys()
        .filter(|key| !after.records.contains_key(*key))
    {
        remove.execute(params![page_id, key])?;
    }
    let mut write = connection.prepare_cached(
        "INSERT INTO page_occurrences(page_id, key, start_local, length, state, settled_at, \
           proposal_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) \
         ON CONFLICT(page_id, key) DO UPDATE SET start_local = excluded.start_local, \
           length = excluded.length, state = excluded.state, settled_at = excluded.settled_at, \
           proposal_json = excluded.proposal_json",
    )?;
    for (key, record) in &after.records {
        if previous.get(key) == Some(record) {
            continue;
        }
        let slot = record.slot();
        let (state, settled_at, proposal) = match record {
            Record::Open(_) => (None, None, None),
            Record::Done { settled_at, .. } => (Some("done"), Some(settled_at), None),
            Record::Skipped => (Some("skipped"), None, None),
            Record::Proposed { proposal, .. } => (Some("proposed"), None, Some(encode(proposal)?)),
        };
        write.execute(params![
            page_id,
            key,
            slot.map(Slot::start_text),
            slot.map(|slot| slot.length),
            state,
            settled_at,
            proposal,
        ])?;
    }
    Ok(())
}

fn encode(value: &impl serde::Serialize) -> Result<String, StoreError> {
    serde_json::to_string(value).map_err(|_| corrupt("A schedule cannot be encoded"))
}
