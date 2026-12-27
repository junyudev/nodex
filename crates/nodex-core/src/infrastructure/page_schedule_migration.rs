//! The v242 schedule cutover. A Page's plan was two Data Source Properties, four Page
//! Properties, a table of exceptions and a derived index; it becomes one schedule with rules
//! and records. This module also owns the last use of the old index by older steps.
use std::collections::{BTreeMap, BTreeSet};

use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveDateTime, NaiveTime, Utc};
use chrono_tz::Tz;
use nodex_core_contracts::schedule::{ScheduleFrequency, ScheduleRepeat};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;

use super::sqlite::{StoreError, StoreErrorCode};
use crate::domain::identity::stable_uuid_v7;
use crate::schedule::plan::{Record, Schedule};
use crate::schedule::rule::{Repeat, Rule};
use crate::schedule::store;
use crate::schedule::time::{Slot, Start, format_day, local, machine_zone, parse_zone};

const MAX_TIMED_MINUTES: i64 = 31 * 24 * 60;
const MAX_REMINDER_MINUTES: i64 = 365 * 24 * 60;
const OLD_FIELDS: [&str; 2] = ["scheduled_start", "scheduled_end"];

#[derive(Serialize)]
pub(super) struct ScheduleEvidence {
    schedules: usize,
    repeating: usize,
    changed_occurrences: usize,
    views: usize,
}

struct Plan {
    page_id: String,
    library_id: String,
    revision: i64,
    updated_at: String,
    schedule: Schedule,
    /// The key of the one placed occurrence, when the plan does not repeat.
    only: Option<String>,
    clock: Tz,
}

impl Plan {
    fn key_at(&self, start: DateTime<Utc>) -> Option<String> {
        self.only.clone().or_else(|| {
            let key = format_day(local(self.clock, start).date());
            self.schedule.find(&key).map(|item| item.key)
        })
    }
}

pub(super) struct OldSchedules {
    plans: Vec<Plan>,
    deliveries: BTreeMap<(String, String), i64>,
    snoozes: Vec<(String, String, i64, i64)>,
}

/// Read every old plan. The tables it reads are gone once the script has run.
pub(super) fn read(connection: &Connection) -> Result<OldSchedules, StoreError> {
    let shared = connection
        .prepare(
            "SELECT library_id FROM members WHERE lifecycle = 'active' \
             GROUP BY library_id HAVING count(*) > 1",
        )?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<BTreeSet<_>>>()?;
    let mut exceptions = BTreeMap::<String, Vec<Exception>>::new();
    let mut statement = connection.prepare(
        "SELECT page_id, id, occurrence_start, exception_type, override_start, override_end \
         FROM recurrence_exceptions ORDER BY page_id, id",
    )?;
    for row in statement.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            Exception {
                id: row.get(1)?,
                start: row.get(2)?,
                skipped: row.get::<_, String>(3)? == "skip",
                new_start: row.get(4)?,
                new_end: row.get(5)?,
            },
        ))
    })? {
        let (page_id, exception) = row?;
        exceptions.entry(page_id).or_default().push(exception);
    }
    let machine = machine_zone();
    let mut plans = Vec::new();
    let mut statement = connection.prepare(
        "SELECT old.page_block_id, old.library_id, block.metadata_revision, old.updated_at, \
           old.scheduled_start, old.scheduled_end, old.is_all_day, old.recurrence_json, \
           old.reminders_json, old.schedule_timezone \
         FROM scheduled_page_index old JOIN blocks block ON block.id = old.page_block_id \
         WHERE old.scheduled_start IS NOT NULL OR old.scheduled_end IS NOT NULL \
         ORDER BY old.page_block_id",
    )?;
    let rows = statement
        .query_map([], |row| {
            Ok(OldPlan {
                page_id: row.get(0)?,
                library_id: row.get(1)?,
                revision: row.get(2)?,
                updated_at: row.get(3)?,
                start: row.get(4)?,
                end: row.get(5)?,
                all_day: row.get(6)?,
                recurrence: row.get(7)?,
                reminders: row.get(8)?,
                zone: row.get(9)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for row in rows {
        let changes = exceptions.remove(&row.page_id).unwrap_or_default();
        let pinned = shared.contains(&row.library_id);
        plans.extend(row.convert(&changes, machine, pinned)?);
    }

    let by_page = plans
        .iter()
        .map(|plan| (plan.page_id.as_str(), plan))
        .collect::<BTreeMap<_, _>>();
    let key =
        |page_id: &str, start: &str| by_page.get(page_id)?.key_at(point(start, machine).ok()?.1);
    let mut deliveries = BTreeMap::new();
    let mut statement = connection
        .prepare("SELECT page_id, occurrence_start, delivered_at FROM reminder_receipts")?;
    for row in statement.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })? {
        let (page_id, start, delivered) = row?;
        if let Some(key) = key(&page_id, &start) {
            let delivered = point(&delivered, machine)?.1.timestamp_millis().max(0);
            deliveries
                .entry((page_id, key))
                .and_modify(|latest: &mut i64| *latest = (*latest).max(delivered))
                .or_insert(delivered);
        }
    }
    let mut snoozes = Vec::new();
    let mut statement = connection.prepare(
        "SELECT page_id, occurrence_start, due_at, created_at FROM reminder_snoozes \
         WHERE consumed_at IS NULL ORDER BY id",
    )?;
    for row in statement.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
        ))
    })? {
        let (page_id, start, due, created) = row?;
        if let Some(key) = key(&page_id, &start) {
            snoozes.push((
                page_id,
                key,
                point(&due, machine)?.1.timestamp_millis().max(0),
                point(&created, machine)?.1.timestamp_millis().max(0),
            ));
        }
    }
    drop(by_page);
    Ok(OldSchedules {
        plans,
        deliveries,
        snoozes,
    })
}

struct Exception {
    id: i64,
    start: String,
    skipped: bool,
    new_start: Option<String>,
    new_end: Option<String>,
}

struct OldPlan {
    page_id: String,
    library_id: String,
    revision: i64,
    updated_at: String,
    start: Option<String>,
    end: Option<String>,
    all_day: bool,
    recurrence: String,
    reminders: String,
    zone: Option<String>,
}

impl OldPlan {
    fn convert(
        self,
        changes: &[Exception],
        machine: Tz,
        shared: bool,
    ) -> Result<Option<Plan>, StoreError> {
        let named = self.zone.as_deref().and_then(|zone| parse_zone(zone).ok());
        let clock = named.unwrap_or(machine);
        let Some(slot) = slot(
            self.start.as_deref(),
            self.end.as_deref(),
            self.all_day,
            clock,
        )?
        else {
            return Ok(None);
        };
        let mut schedule = Schedule {
            // A zone that only repeats this computer's clock says nothing to a single reader.
            zone: (!slot.is_all_day() && (shared || clock != machine)).then_some(clock),
            reminders: reminders(&self.reminders)?,
            ..Schedule::default()
        };
        let mut only = None;
        match repeat(&self.recurrence, clock)?.and_then(|repeat| Rule::starting(slot, repeat)) {
            Some(rule) => {
                schedule.rules.push(rule);
                for change in changes {
                    let day = local(clock, point(&change.start, clock)?.1).date();
                    let made = schedule.rules[0].includes(day);
                    let record = if change.skipped {
                        made.then_some(Record::Skipped)
                    } else {
                        self::slot(
                            change.new_start.as_deref(),
                            change.new_end.as_deref(),
                            self.all_day,
                            clock,
                        )?
                        .map(Record::Open)
                    };
                    let key = if made {
                        format_day(day)
                    } else {
                        stable_uuid_v7(&self.page_id, "schedule-change", &change.id.to_string())
                    };
                    schedule.records.extend(record.map(|record| (key, record)));
                }
            }
            None => {
                let key = stable_uuid_v7(&self.page_id, "schedule-occurrence", "v242");
                schedule.records.insert(key.clone(), Record::Open(slot));
                only = Some(key);
            }
        }
        Ok(Some(Plan {
            page_id: self.page_id,
            library_id: self.library_id,
            revision: self.revision,
            updated_at: self.updated_at,
            schedule,
            only,
            clock,
        }))
    }
}

/// An old time as this clock reads it, and the moment it names.
fn point(value: &str, clock: Tz) -> Result<(NaiveDateTime, DateTime<Utc>), StoreError> {
    if let Ok(at) = DateTime::parse_from_rfc3339(value) {
        let at = at.with_timezone(&Utc);
        return Ok((local(clock, at), at));
    }
    let at = NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map(|day| day.and_time(NaiveTime::MIN))
        .or_else(|_| NaiveDateTime::parse_from_str(value, "%Y-%m-%dT%H:%M"))
        .or_else(|_| NaiveDateTime::parse_from_str(value, "%Y-%m-%dT%H:%M:%S%.f"))
        .map_err(|_| corrupt("A stored schedule time is invalid"))?;
    Ok((at, crate::schedule::time::instant(clock, at)))
}

fn slot(
    start: Option<&str>,
    end: Option<&str>,
    all_day: bool,
    clock: Tz,
) -> Result<Option<Slot>, StoreError> {
    let read = |value: Option<&str>| value.map(|value| point(value, clock)).transpose();
    let hour = Duration::hours(1);
    let ((start, from), (end, to)) = match (read(start)?, read(end)?) {
        (None, None) => return Ok(None),
        (Some(start), Some(end)) => (start, end),
        (Some(start), None) => (start, (start.0 + hour, start.1 + hour)),
        (None, Some(end)) => ((end.0 - hour, end.1 - hour), end),
    };
    if !(1900..=9999).contains(&start.year()) {
        return Ok(None);
    }
    let (start, length) = if all_day {
        (
            Start::Day(start.date()),
            (end.date() - start.date()).num_days().clamp(1, 366),
        )
    } else {
        (
            Start::At(crate::schedule::time::whole_minute(start)),
            (to - from).num_minutes().clamp(1, MAX_TIMED_MINUTES),
        )
    };
    Ok(Some(Slot {
        start,
        length: u32::try_from(length).unwrap_or(1),
    }))
}

fn repeat(recurrence: &str, clock: Tz) -> Result<Option<Repeat>, StoreError> {
    let value = json(recurrence)?;
    if value.is_null() {
        return Ok(None);
    }
    let until = value["endCondition"]["untilDate"]
        .as_str()
        .map(|until| point(until, clock).map(|(at, _)| format_day(at.date())))
        .transpose()?;
    let repeat = ScheduleRepeat {
        frequency: match value["frequency"].as_str() {
            Some("daily") => ScheduleFrequency::Daily,
            Some("weekly") => ScheduleFrequency::Weekly,
            Some("monthly") => ScheduleFrequency::Monthly,
            Some("yearly") => ScheduleFrequency::Yearly,
            _ => return Err(corrupt("A stored recurrence frequency is invalid")),
        },
        interval: u32::try_from(value["interval"].as_i64().unwrap_or(1).clamp(1, 999)).unwrap_or(1),
        weekdays: value["byWeekdays"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_u64)
            .filter_map(|day| u8::try_from(day).ok().filter(|day| *day <= 6))
            .collect(),
        until,
    };
    Repeat::from_contract(&repeat).map(Some)
}

fn reminders(value: &str) -> Result<Vec<u32>, StoreError> {
    let mut minutes = json(value)?
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|reminder| reminder["offsetMinutes"].as_i64())
        .map(|minutes| u32::try_from(minutes.clamp(0, MAX_REMINDER_MINUTES)).unwrap_or(0))
        .collect::<Vec<_>>();
    minutes.sort_unstable();
    minutes.dedup();
    minutes.truncate(10);
    Ok(minutes)
}

/// Store the converted plans and point Views at the one schedule field.
pub(super) fn write(
    connection: &Connection,
    old: OldSchedules,
) -> Result<ScheduleEvidence, StoreError> {
    let mut evidence = ScheduleEvidence {
        schedules: old.plans.len(),
        repeating: 0,
        changed_occurrences: 0,
        views: 0,
    };
    for plan in &old.plans {
        if plan.schedule.repeats() {
            evidence.repeating += 1;
            evidence.changed_occurrences += plan.schedule.records.len();
        }
        store::save(
            connection,
            &plan.library_id,
            &plan.page_id,
            None,
            &plan.schedule,
            plan.revision,
            &plan.updated_at,
        )?;
    }
    for ((page_id, key), delivered) in &old.deliveries {
        connection.execute(
            "INSERT INTO reminder_receipts(page_id, library_id, occurrence_key, delivered_at_ms) \
             SELECT id, library_id, ?2, ?3 FROM blocks WHERE id = ?1",
            params![page_id, key, delivered],
        )?;
    }
    for (page_id, key, due, created) in &old.snoozes {
        connection.execute(
            "INSERT INTO reminder_snoozes(library_id, page_id, occurrence_key, due_at_ms, \
               created_at_ms) \
             SELECT library_id, id, ?2, ?3, ?4 FROM blocks WHERE id = ?1",
            params![page_id, key, due, created],
        )?;
    }
    evidence.views = rewrite_views(
        connection,
        "SELECT id, NULL, config_json FROM database_views",
        "UPDATE database_views SET config_json = ?3, revision = revision + 1 \
         WHERE id = ?1 AND ?2 IS NULL",
    )?;
    rewrite_views(
        connection,
        "SELECT view_id, member_id, preferences_json FROM database_view_personal_preferences",
        "UPDATE database_view_personal_preferences SET preferences_json = ?3, \
           revision = revision + 1 WHERE view_id = ?1 AND member_id = ?2",
    )?;
    Ok(evidence)
}

fn rewrite_views(connection: &Connection, read: &str, write: &str) -> Result<usize, StoreError> {
    let rows = connection
        .prepare(read)?
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut changed = 0;
    for (view_id, member_id, config) in rows {
        if !OLD_FIELDS.iter().any(|field| config.contains(field)) {
            continue;
        }
        let mut value = json(&config)?;
        name_schedule_field(&mut value);
        connection.execute(write, params![view_id, member_id, value.to_string()])?;
        changed += 1;
    }
    Ok(changed)
}

/// Both old fields become the schedule field, once in each list. A View no longer groups by
/// it, because every time of day would be a group of its own.
fn name_schedule_field(value: &mut Value) {
    match value {
        Value::Object(fields) => {
            for group in ["group", "subgroup"] {
                if let Some(value) = fields.get_mut(group)
                    && names_old_field(value)
                {
                    *value = Value::Null;
                }
            }
            for (name, value) in fields {
                if matches!(name.as_str(), "propertyId" | "property_id")
                    && value.as_str().is_some_and(|id| OLD_FIELDS.contains(&id))
                {
                    *value = Value::from("schedule");
                    continue;
                }
                name_schedule_field(value);
                if let Value::Array(items) = value
                    && matches!(
                        name.as_str(),
                        "propertyOrder" | "property_order" | "fields" | "sorts"
                    )
                {
                    for item in &mut *items {
                        if item.as_str().is_some_and(|id| OLD_FIELDS.contains(&id)) {
                            *item = Value::from("schedule");
                        }
                    }
                    let mut seen = Vec::<Value>::new();
                    items.retain(|item| {
                        let field = item
                            .get("field")
                            .filter(|_| name == "sorts")
                            .unwrap_or(item);
                        let new = !seen.contains(field);
                        if new {
                            seen.push(field.clone());
                        }
                        new
                    });
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(name_schedule_field),
        _ => {}
    }
}

fn names_old_field(value: &Value) -> bool {
    match value {
        Value::Object(fields) => fields.values().any(names_old_field),
        Value::String(value) => OLD_FIELDS.contains(&value.as_str()),
        _ => false,
    }
}

/// Copy the old Properties into the derived index an older step rebuilt from them.
pub(super) fn repair_scheduled_page_index(
    connection: &Connection,
    now: &str,
) -> Result<usize, StoreError> {
    let page_ids = connection
        .prepare("SELECT page_block_id FROM scheduled_page_index ORDER BY page_block_id")?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for page_id in &page_ids {
        let start = old_property_value(connection, page_id, OLD_FIELDS[0])?;
        let end = old_property_value(connection, page_id, OLD_FIELDS[1])?;
        connection.execute(
            "UPDATE scheduled_page_index SET lifecycle = block.lifecycle, scheduled_start = ?2, \
               scheduled_end = ?3, \
               is_all_day = CASE WHEN ?2 IS NOT NULL AND ?3 IS NOT NULL \
                 THEN is_all_day ELSE 0 END, \
               source_metadata_revision = block.metadata_revision, updated_at = ?4 \
             FROM blocks block \
             WHERE scheduled_page_index.page_block_id = ?1 AND block.id = ?1 \
               AND block.type = 'page'",
            params![page_id, start, end, now],
        )?;
    }
    Ok(page_ids.len())
}

fn old_property_value(
    connection: &Connection,
    page_id: &str,
    property_id: &str,
) -> Result<Option<String>, StoreError> {
    let value = connection
        .query_row(
            "SELECT value.value_json FROM pages page \
             JOIN data_source_page_memberships membership \
               ON membership.page_block_id = page.block_id \
               AND membership.data_source_id = page.parent_id \
               AND membership.removed_at IS NULL \
             JOIN data_source_properties property \
               ON property.data_source_id = membership.data_source_id \
               AND property.id = ?2 AND property.lifecycle = 'active' \
             LEFT JOIN data_source_property_values value \
               ON value.data_source_id = membership.data_source_id \
               AND value.membership_id = membership.id \
               AND value.property_id = property.id \
             WHERE page.block_id = ?1 AND page.parent_kind = 'data_source' \
             LIMIT 1",
            params![page_id, property_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten();
    match value.as_deref().map(json).transpose()? {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value)),
        Some(_) => Err(corrupt("A stored schedule Property is not text")),
    }
}

fn json(value: &str) -> Result<Value, StoreError> {
    serde_json::from_str(value).map_err(|_| corrupt("Stored schedule JSON is invalid"))
}

fn corrupt(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::StoreCorrupt, message, false)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::infrastructure::migration::prepare_profile_store;
    use crate::infrastructure::sqlite::open_writer;
    use crate::schedule::tests::store::World;

    struct Old<'a> {
        page: &'a str,
        start: &'a str,
        end: Option<&'a str>,
        all_day: bool,
        repeat: &'a str,
    }

    /// Old schedules in every shape the old editor could write, across a clock change.
    #[test]
    fn old_schedules_become_rules_records_and_one_view_field() {
        let plans = [
            Old {
                page: "019b0000-0000-7000-8000-000000000001",
                start: "2026-03-02T14:30:00.000Z",
                end: Some("2026-03-02T15:15:00.000Z"),
                all_day: false,
                repeat: "null",
            },
            Old {
                page: "019b0000-0000-7000-8000-000000000002",
                start: "2026-03-07T05:00:00.000Z",
                end: Some("2026-03-10T04:00:00.000Z"),
                all_day: true,
                repeat: "null",
            },
            Old {
                page: "019b0000-0000-7000-8000-000000000003",
                start: "2026-03-02T14:00:00.000Z",
                end: Some("2026-03-02T15:00:00.000Z"),
                all_day: false,
                repeat: r#"{"frequency":"weekly","interval":1,"byWeekdays":[1,3],
                    "endCondition":{"type":"untilDate","untilDate":"2026-04-30"}}"#,
            },
        ];
        let world = World::new();
        for old in &plans {
            world.create(old.page, None);
        }
        let World { home, .. } = world;

        let mut connection = open_writer(&home.path().join("nodex.db")).unwrap();
        connection
            .pragma_update(None, "foreign_keys", false)
            .unwrap();
        connection
            .execute_batch(include_str!("../../tests/fixtures/rewind-v242-to-v241.sql"))
            .unwrap();
        let (library_id, view_id, config) = connection
            .query_row(
                "SELECT library.id, view.id, view.config_json \
                 FROM libraries library, database_views view LIMIT 1",
                [],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .unwrap();
        for old in &plans {
            connection
                .execute(
                    "INSERT INTO scheduled_page_index(page_block_id, library_id, lifecycle, \
                       scheduled_start, scheduled_end, is_all_day, recurrence_json, \
                       reminders_json, schedule_timezone, source_metadata_revision, updated_at) \
                     SELECT id, library_id, lifecycle, ?2, ?3, ?4, ?5, \
                       '[{\"offsetMinutes\":30},{\"offsetMinutes\":-5}]', 'America/New_York', \
                       metadata_revision, updated_at FROM blocks WHERE id = ?1",
                    params![old.page, old.start, old.end, old.all_day, old.repeat],
                )
                .unwrap();
        }
        let weekly = plans[2].page;
        for (start, kind, new_start, new_end) in [
            ("2026-03-04T14:00:00.000Z", "skip", None, None),
            (
                "2026-03-09T13:00:00.000Z",
                "override_time",
                Some("2026-03-10T18:00:00.000Z"),
                Some("2026-03-10T18:30:00.000Z"),
            ),
        ] {
            connection
                .execute(
                    "INSERT INTO recurrence_exceptions(library_id, page_id, occurrence_start, \
                       exception_type, override_start, override_end, created) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?3)",
                    params![library_id, weekly, start, kind, new_start, new_end],
                )
                .unwrap();
        }
        connection
            .execute(
                "INSERT INTO reminder_snoozes(project_id, library_id, page_id, occurrence_start, \
                   due_at, created_at) \
                 SELECT id, library_id, ?1, '2026-03-11T13:00:00.000Z', \
                   '2026-03-11T13:10:00.000Z', '2026-03-11T13:00:00.000Z' FROM projects LIMIT 1",
                [weekly],
            )
            .unwrap();
        let field = |id: &str| json!({"kind": "property", "propertyId": id});
        let mut config: Value = serde_json::from_str(&config).unwrap();
        config["rules"]["sorts"] = json!([
            {"field": field("scheduled_start"), "direction": "asc", "nulls": "last"},
            {"field": field("scheduled_end"), "direction": "desc", "nulls": "last"},
        ]);
        config["presentation"]["display"]["fields"] = json!([
            field("scheduled_start"),
            field("status"),
            field("scheduled_end")
        ]);
        config["presentation"]["display"]["propertyOrder"] =
            json!(["scheduled_end", "status", "scheduled_start"]);
        config["presentation"]["group"] = json!({"propertyId": "scheduled_start"});
        connection
            .execute(
                "UPDATE database_views SET config_json = ?1 WHERE id = ?2",
                params![config.to_string(), view_id],
            )
            .unwrap();
        connection
            .execute_batch(
                "DELETE FROM core_store_migration_history WHERE target_revision > 241;
                 PRAGMA user_version = 241;",
            )
            .unwrap();
        connection
            .pragma_update(None, "foreign_keys", true)
            .unwrap();

        prepare_profile_store(&mut connection, home.path()).unwrap();

        let read = |page: &str| {
            let schedule = store::load(&connection, page).unwrap().unwrap().schedule;
            let records = schedule
                .records
                .iter()
                .map(|(key, record)| {
                    let key = if key.len() == 10 { key } else { "placed" };
                    json!([key, record.contract()])
                })
                .collect::<Vec<_>>();
            json!([schedule.settings(), records])
        };
        assert_eq!(
            read(plans[0].page),
            json!([
                {"zone": "America/New_York", "reminders": [0, 30], "rules": []},
                [["placed", {"state": "open", "slot": {"start": "2026-03-02T09:30", "length": 45}}]]
            ])
        );
        assert_eq!(
            read(plans[1].page),
            json!([
                {"zone": null, "reminders": [0, 30], "rules": []},
                [["placed", {"state": "open", "slot": {"start": "2026-03-07", "length": 3}}]]
            ])
        );
        assert_eq!(
            read(weekly),
            json!([
                {"zone": "America/New_York", "reminders": [0, 30], "rules": [{
                    "start": "2026-03-02T09:00", "length": 60,
                    "repeat": {"frequency": "weekly", "interval": 1, "weekdays": [1, 3],
                        "until": "2026-04-30"}
                }]},
                [
                    ["2026-03-04", {"state": "skipped"}],
                    ["2026-03-09", {"state": "open",
                        "slot": {"start": "2026-03-10T14:00", "length": 30}}]
                ]
            ])
        );
        let snoozed: String = connection
            .query_row("SELECT occurrence_key FROM reminder_snoozes", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(snoozed, "2026-03-11");

        let config: String = connection
            .query_row(
                "SELECT config_json FROM database_views WHERE id = ?1",
                [&view_id],
                |row| row.get(0),
            )
            .unwrap();
        let view = crate::database::view_contract::decode_definition_json(&config).unwrap();
        let config: Value = serde_json::from_str(&config).unwrap();
        assert_eq!(view.rules.sorts.len(), 1);
        assert_eq!(view.presentation.group, None);
        assert_eq!(
            config["presentation"]["display"]["propertyOrder"],
            json!(["schedule", "status"])
        );
        assert_eq!(
            config["presentation"]["display"]["fields"],
            json!([field("schedule"), field("status")])
        );
    }
}
