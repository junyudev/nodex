//! What calendars read: one Page's schedule, every occurrence in a period, and the Pages
//! still waiting for a place.
use std::collections::{BTreeMap, BTreeSet};

use chrono::{DateTime, NaiveDate, Utc};
use chrono_tz::Tz;
use nodex_core_contracts::library::PageAssignee;
use nodex_core_contracts::schedule::{
    Calendar, CalendarColor, CalendarDatabase, CalendarEntry, CalendarPage, CalendarPlacement,
    CalendarScope, CalendarSources, PageSchedule, UnscheduledPage, UnscheduledPages,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

use super::plan::Schedule;
use super::time::{FIRST_DAY, LAST_DAY, add_days, format_day, local, parse_day};
use super::{corrupt, invalid, store};
use crate::database::date_value::DateValue;
use crate::database::{CalendarView, calendar_view};
use crate::infrastructure::sqlite::StoreError;

const MAX_PERIOD_DAYS: i64 = 400;
const MAX_ENTRIES: usize = 5_000;
const MAX_UNSCHEDULED: usize = 200;
const MAX_DATABASES: u32 = 1_000;
const UPCOMING: usize = 5;

pub(crate) fn page_schedule(
    connection: &Connection,
    page_id: &str,
    reader: Tz,
) -> Result<Option<PageSchedule>, StoreError> {
    let Some(stored) = store::load(connection, page_id)? else {
        return Ok(None);
    };
    let closed = store::is_closed(connection, page_id)?;
    Ok(Some(describe(
        page_id,
        &stored.schedule,
        stored.revision,
        closed,
        reader,
        Utc::now(),
    )))
}

fn describe(
    page_id: &str,
    schedule: &Schedule,
    revision: i64,
    closed: bool,
    reader: Tz,
    now: DateTime<Utc>,
) -> PageSchedule {
    let clock = schedule.clock(reader);
    let now = local(clock, now);
    let current = schedule.current(now, closed);
    let mut occurrences = schedule.placed();
    if !closed {
        occurrences.extend(schedule.upcoming(now, UPCOMING));
        occurrences.extend(schedule.proposed(now));
    }
    occurrences.sort_by_key(|item| item.slot.begins());
    let repeat = current
        .as_ref()
        .and_then(|item| parse_day(&item.key).ok())
        .and_then(|day| schedule.rules.iter().find(|rule| rule.includes(day)))
        .or(schedule.rules.last())
        .map(|rule| rule.repeat.contract());
    PageSchedule {
        page_id: page_id.to_owned(),
        revision,
        zone: schedule.zone.map(|zone| zone.name().to_owned()),
        reminders: schedule.reminders.clone(),
        repeat,
        current: current.map(|item| item.contract(clock, reader)),
        occurrences: occurrences
            .iter()
            .map(|item| item.contract(clock, reader))
            .collect(),
        done_count: u32::try_from(schedule.done_count()).unwrap_or(u32::MAX),
    }
}

/// How a scope chooses Pages and what places them.
struct Selection {
    /// `None` reads the whole Library.
    pages: Option<BTreeSet<String>>,
    by_schedule: bool,
    /// Date Properties shown next to or instead of the schedule, by Data Source.
    properties: Vec<(Option<String>, String)>,
    color_by: Option<String>,
    mine: Option<String>,
}

fn select(
    connection: &Connection,
    library_id: &str,
    member_id: &str,
    scope: &CalendarScope,
) -> Result<Selection, StoreError> {
    Ok(match scope {
        CalendarScope::Library { assigned_to_me } => Selection {
            pages: None,
            by_schedule: true,
            properties: vec![(None, "due_date".to_owned())],
            color_by: None,
            mine: assigned_to_me.then(|| member_id.to_owned()),
        },
        CalendarScope::View {
            view_id,
            preferences_override,
        } => {
            let CalendarView {
                data_source_id,
                page_ids,
                place_by,
                color_by,
            } = calendar_view(
                connection,
                library_id,
                view_id,
                preferences_override.as_deref(),
            )?;
            let by_schedule = place_by == crate::database::page_fields::SCHEDULE;
            Selection {
                pages: Some(page_ids.into_iter().collect()),
                by_schedule,
                properties: if by_schedule {
                    Vec::new()
                } else {
                    vec![(Some(data_source_id), place_by)]
                },
                color_by,
                mine: None,
            }
        }
    })
}

pub(crate) struct CalendarRequest<'a> {
    pub library_id: &'a str,
    pub member_id: &'a str,
    pub scope: &'a CalendarScope,
    pub first_day: &'a str,
    pub last_day: &'a str,
    pub reader: Tz,
}

pub(crate) fn calendar(
    connection: &Connection,
    request: &CalendarRequest<'_>,
) -> Result<Calendar, StoreError> {
    let first = parse_day(request.first_day)?;
    let last = parse_day(request.last_day)?;
    if last < first || (last - first).num_days() > MAX_PERIOD_DAYS {
        return Err(invalid("A calendar period is from 1 to 400 days"));
    }
    let selection = select(
        connection,
        request.library_id,
        request.member_id,
        request.scope,
    )?;
    let mut entries = Vec::new();
    let now = Utc::now();
    if selection.by_schedule {
        let schedules = store::between(connection, request.library_id, first, last)?
            .into_iter()
            .filter(|(page_id, _)| {
                selection
                    .pages
                    .as_ref()
                    .is_none_or(|pages| pages.contains(page_id))
            })
            .collect::<Vec<_>>();
        let closed = closed_pages(connection, schedules.iter().map(|(id, _)| id.as_str()))?;
        for (page_id, stored) in &schedules {
            let clock = stored.schedule.clock(request.reader);
            // The schedule's own days can lie one day beside the reader's.
            let margin = i64::from(clock != request.reader);
            let state = closed.get(page_id).map(String::as_str);
            let suggested = stored
                .schedule
                .proposed(local(clock, now))
                .filter(|_| state.is_none())
                .collect::<Vec<_>>();
            for item in stored
                .schedule
                .between(
                    add_days(first, -margin),
                    add_days(last, margin),
                    state.is_some(),
                )
                .into_iter()
                .chain(suggested)
            {
                let slot = item.slot.between(clock, request.reader);
                if slot.day() > last || slot.last_day() < first {
                    continue;
                }
                if state == Some("canceled") && !item.done {
                    continue;
                }
                entries.push(CalendarEntry {
                    page_id: page_id.clone(),
                    slot: slot.contract(),
                    placement: CalendarPlacement::Occurrence {
                        key: item.key,
                        repeating: item.repeating,
                        done: item.done || state == Some("done"),
                        proposal: item.proposal,
                    },
                });
            }
        }
    }
    for (data_source_id, property_id) in &selection.properties {
        read_property_entries(
            connection,
            request,
            &selection,
            data_source_id.as_deref(),
            property_id,
            (first, last),
            &mut entries,
        )?;
    }
    let ids = entries
        .iter()
        .map(|entry| entry.page_id.as_str())
        .collect::<BTreeSet<_>>();
    let mut pages = read_pages(connection, &ids, selection.color_by.as_deref())?;
    if let Some(member) = &selection.mine {
        pages.retain(|_, page| page.mine(member));
    }
    entries.retain(|entry| pages.contains_key(&entry.page_id));
    entries.sort_by(|a, b| (&a.slot.start, &a.page_id).cmp(&(&b.slot.start, &b.page_id)));
    let mut events = match request.scope {
        CalendarScope::Library { .. } => super::feed::between(
            connection,
            &super::feed::Subscriber {
                library_id: request.library_id,
                member_id: request.member_id,
            },
            (first, last),
            request.reader,
        )?,
        CalendarScope::View { .. } => Vec::new(),
    };
    let truncated = entries.len() > MAX_ENTRIES || events.len() > MAX_ENTRIES;
    entries.truncate(MAX_ENTRIES);
    events.truncate(MAX_ENTRIES);
    Ok(Calendar {
        zone: request.reader.name().to_owned(),
        first_day: request.first_day.to_owned(),
        last_day: request.last_day.to_owned(),
        entries,
        pages: pages.into_values().map(|row| row.page).collect(),
        events,
        truncated,
    })
}

/// What a reader can choose between on the calendar of the whole Library.
pub(crate) fn calendar_sources(
    connection: &Connection,
    library_id: &str,
    member_id: &str,
) -> Result<CalendarSources, StoreError> {
    const PLANNED: &str = "SELECT schedule.page_id AS page_id FROM page_schedules schedule \
           JOIN blocks block ON block.id = schedule.page_id AND block.lifecycle = 'active' \
           WHERE schedule.library_id = ?1";
    let databases = connection
        .prepare_cached(&format!(
            "WITH planned(source_id) AS (\
               SELECT membership.data_source_id FROM ({PLANNED}) scheduled \
               JOIN data_source_page_memberships membership \
                 ON membership.page_block_id = scheduled.page_id AND membership.removed_at IS NULL \
               UNION \
               SELECT due.data_source_id FROM data_source_property_values due \
               JOIN data_source_page_memberships membership ON membership.id = due.membership_id \
                 AND membership.data_source_id = due.data_source_id \
                 AND membership.removed_at IS NULL \
               JOIN blocks block ON block.id = membership.page_block_id \
                 AND block.library_id = ?1 AND block.lifecycle = 'active' \
               WHERE due.property_id = 'due_date' AND json_type(due.value_json) = 'text') \
             SELECT container.block_id, container.name, source.id, \
               source.id IN (SELECT source_id FROM planned) \
             FROM database_containers container \
             JOIN blocks block ON block.id = container.block_id AND block.library_id = ?1 \
             JOIN data_sources source ON source.home_database_block_id = container.block_id \
               AND source.lifecycle = 'active' \
             WHERE container.lifecycle = 'active' \
             ORDER BY container.name COLLATE NOCASE, container.block_id LIMIT ?2"
        ))?
        .query_map(params![library_id, MAX_DATABASES], |row| {
            Ok(CalendarDatabase {
                database_id: row.get(0)?,
                name: row.get(1)?,
                data_source_id: row.get(2)?,
                planned: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let outside = connection.query_row(
        &format!(
            "SELECT EXISTS({PLANNED} AND NOT EXISTS(\
               SELECT 1 FROM data_source_page_memberships membership \
               WHERE membership.page_block_id = schedule.page_id \
                 AND membership.removed_at IS NULL))"
        ),
        [library_id],
        |row| row.get(0),
    )?;
    Ok(CalendarSources {
        databases,
        outside,
        subscriptions: super::feed::subscriptions(
            connection,
            &super::feed::Subscriber {
                library_id,
                member_id,
            },
        )?,
    })
}

/// The Pages of a set whose workflow is over, with the Status that says so.
fn closed_pages<'a>(
    connection: &Connection,
    pages: impl Iterator<Item = &'a str>,
) -> Result<BTreeMap<String, String>, StoreError> {
    let pages = pages.collect::<Vec<_>>();
    Ok(connection
        .prepare_cached(
            "SELECT membership.page_block_id, json_extract(status.value_json, '$') \
             FROM json_each(?1) wanted \
             JOIN data_source_page_memberships membership \
               ON membership.page_block_id = wanted.value AND membership.removed_at IS NULL \
             JOIN data_source_property_values status \
               ON status.data_source_id = membership.data_source_id \
               AND status.membership_id = membership.id AND status.property_id = 'status' \
             WHERE json_extract(status.value_json, '$') IN ('done', 'canceled')",
        )?
        .query_map([json!(pages).to_string()], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?
        .collect::<rusqlite::Result<_>>()?)
}

fn read_property_entries(
    connection: &Connection,
    request: &CalendarRequest<'_>,
    selection: &Selection,
    data_source_id: Option<&str>,
    property_id: &str,
    (first, last): (NaiveDate, NaiveDate),
    entries: &mut Vec<CalendarEntry>,
) -> Result<(), StoreError> {
    // Text order is time order inside one value form; a day of margin covers the others.
    let mut statement = connection.prepare_cached(
        "SELECT membership.page_block_id, json_extract(value.value_json, '$'), value.revision \
         FROM data_source_property_values value \
         JOIN data_source_page_memberships membership ON membership.id = value.membership_id \
           AND membership.data_source_id = value.data_source_id AND membership.removed_at IS NULL \
         JOIN blocks block ON block.id = membership.page_block_id AND block.library_id = ?1 \
           AND block.lifecycle = 'active' \
         WHERE value.property_id = ?2 AND (?3 IS NULL OR value.data_source_id = ?3) \
           AND value.value_type IN ('date', 'datetime') AND json_type(value.value_json) = 'text' \
           AND substr(json_extract(value.value_json, '$'), 1, 10) <= ?5 \
           AND (instr(json_extract(value.value_json, '$'), '/') > 0 \
             OR substr(json_extract(value.value_json, '$'), 1, 10) >= ?4)",
    )?;
    let rows = statement.query_map(
        params![
            request.library_id,
            property_id,
            data_source_id,
            format_day(add_days(first, -1)),
            format_day(add_days(last, 1)),
        ],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        },
    )?;
    for row in rows {
        let (page_id, value, revision) = row?;
        if selection
            .pages
            .as_ref()
            .is_some_and(|pages| !pages.contains(&page_id))
        {
            continue;
        }
        let (slot, ranged) = DateValue::parse(&value)
            .map_err(|_| corrupt("A stored Date value is invalid"))?
            .slot(request.reader);
        if slot.day() > last || slot.last_day() < first {
            continue;
        }
        entries.push(CalendarEntry {
            page_id,
            slot: slot.contract(),
            placement: CalendarPlacement::Property {
                property_id: property_id.to_owned(),
                ranged,
                revision,
            },
        });
    }
    Ok(())
}

struct PageRow {
    page: CalendarPage,
    owner: Option<String>,
}

impl PageRow {
    /// Work a person does themselves, or handed to an Agent and still owns.
    fn mine(&self, member: &str) -> bool {
        match &self.page.assignee {
            Some(PageAssignee::Member { member_id }) => member_id == member,
            _ => self.owner.as_deref() == Some(member),
        }
    }
}

fn read_pages(
    connection: &Connection,
    ids: &BTreeSet<&str>,
    color_by: Option<&str>,
) -> Result<BTreeMap<String, PageRow>, StoreError> {
    let value = |property: &str| {
        format!(
            "(SELECT json_extract(value.value_json, '$') FROM data_source_property_values value \
               WHERE value.data_source_id = membership.data_source_id \
                 AND value.membership_id = membership.id AND value.property_id = {property})"
        )
    };
    let sql = format!(
        "SELECT model.page_block_id, \
           CASE WHEN assignment.number IS NULL THEN NULL \
             ELSE prefix.normalized_prefix || '-' || assignment.number END, \
           model.title, container.block_id, container.name, source.id, \
           CASE WHEN status_property.id IS NULL THEN NULL ELSE {status} END, \
           {priority}, {estimate}, {due_date}, \
           (SELECT work.value_json FROM block_properties work \
             WHERE work.block_id = model.page_block_id AND work.property_key = 'work'), \
           color_property.config_json, {color} \
         FROM json_each(?1) wanted \
         JOIN page_read_model model \
           ON model.page_block_id = wanted.value AND model.lifecycle = 'active' \
         LEFT JOIN data_source_page_memberships membership \
           ON membership.page_block_id = model.page_block_id AND membership.removed_at IS NULL \
         LEFT JOIN data_sources source ON source.id = membership.data_source_id \
         LEFT JOIN database_containers container ON container.block_id = source.home_database_block_id \
         LEFT JOIN page_key_assignments assignment \
           ON assignment.database_block_id = container.block_id \
           AND assignment.page_block_id = model.page_block_id \
         LEFT JOIN page_key_prefixes prefix \
           ON prefix.database_block_id = assignment.database_block_id AND prefix.retired_at IS NULL \
         LEFT JOIN data_source_properties status_property \
           ON status_property.data_source_id = source.id AND status_property.id = 'status' \
           AND status_property.lifecycle = 'active' \
         LEFT JOIN data_source_properties color_property \
           ON color_property.data_source_id = source.id AND color_property.id = ?2 \
           AND color_property.lifecycle = 'active'",
        status = value("'status'"),
        priority = value("'priority'"),
        estimate = value("'estimate'"),
        due_date = value("'due_date'"),
        color = value("?2"),
    );
    let mut statement = connection.prepare_cached(&sql)?;
    let rows = statement.query_map(params![json!(ids).to_string(), color_by], |row| {
        Ok((
            CalendarPage {
                page_id: row.get(0)?,
                page_key: row.get(1)?,
                title: row.get(2)?,
                database_id: row.get(3)?,
                database_name: row.get(4)?,
                data_source_id: row.get(5)?,
                status: row.get(6)?,
                priority: row.get(7)?,
                estimate: row.get(8)?,
                due_date: row.get(9)?,
                assignee: None,
                auto_start: false,
                color: None,
            },
            row.get::<_, Option<String>>(10)?,
            row.get::<_, Option<String>>(11)?,
            row.get::<_, Option<String>>(12)?,
        ))
    })?;
    let mut pages = BTreeMap::new();
    for row in rows {
        let (mut page, work, config, option) = row?;
        let mut owner = None;
        if let Some(work) = work {
            let value = serde_json::from_str::<Value>(&work)
                .map_err(|_| corrupt("Stored Page work is invalid"))?;
            if !value.is_null() {
                let work = crate::library::parse_page_work(&value)?;
                owner = Some(work.owner);
                page.assignee = work.assignee;
                page.auto_start = work.auto_start;
            }
        }
        page.color = config.zip(option).and_then(|(config, option)| {
            let config = serde_json::from_str::<Value>(&config).ok()?;
            let option = option_named(&config, &option)?;
            Some(CalendarColor {
                option_id: option["id"].as_str()?.to_owned(),
                color: option["color"].as_str().map(str::to_owned),
            })
        });
        pages.insert(page.page_id.clone(), PageRow { page, owner });
    }
    Ok(pages)
}

/// A multi-select value colors by its first option.
fn option_named<'a>(config: &'a Value, value: &str) -> Option<&'a Value> {
    let first = serde_json::from_str::<Vec<String>>(value)
        .ok()
        .and_then(|values| values.into_iter().next())
        .unwrap_or_else(|| value.to_owned());
    config["options"]
        .as_array()?
        .iter()
        .find(|option| option["id"] == first.as_str())
}

/// The open Pages a tray may offer. A calendar that places by a Date Property leaves out the
/// Pages that have one; schedules are weighed by the caller, since a passed one waits again.
fn tray_candidates(
    connection: &Connection,
    library_id: &str,
    selection: &Selection,
) -> Result<BTreeSet<String>, StoreError> {
    let collect = |sql: &str, values: &[&dyn rusqlite::ToSql]| {
        connection
            .prepare_cached(sql)?
            .query_map(values, |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<BTreeSet<_>>>()
    };
    let Some(pages) = &selection.pages else {
        // Triage is not agreed work yet and review waits for someone else.
        return Ok(collect(
            "SELECT page.block_id FROM pages page \
             JOIN blocks block ON block.id = page.block_id AND block.lifecycle = 'active' \
             JOIN data_source_page_memberships membership \
               ON membership.page_block_id = page.block_id AND membership.removed_at IS NULL \
             JOIN data_source_property_values status \
               ON status.data_source_id = membership.data_source_id \
               AND status.membership_id = membership.id AND status.property_id = 'status' \
             WHERE page.library_id = ?1 \
               AND json_extract(status.value_json, '$') IN ('plan', 'doing')",
            &[&library_id],
        )?);
    };
    let placed_by = (!selection.by_schedule)
        .then(|| selection.properties.first())
        .flatten()
        .map(|(_, property_id)| property_id.as_str());
    let pages = json!(pages).to_string();
    Ok(collect(
        &format!(
            "SELECT page.value FROM json_each(?1) page \
             WHERE NOT {closed} AND (?2 IS NULL OR NOT EXISTS(\
               SELECT 1 FROM data_source_page_memberships membership \
               JOIN data_source_property_values placed \
                 ON placed.membership_id = membership.id \
                 AND placed.data_source_id = membership.data_source_id \
                 AND placed.property_id = ?2 \
               WHERE membership.page_block_id = page.value AND membership.removed_at IS NULL \
                 AND json_type(placed.value_json) <> 'null'))",
            closed = store::closed_sql("page.value"),
        ),
        &[&pages, &placed_by],
    )?)
}

/// Open Pages without a place ahead: never planned, or planned and passed.
pub(crate) fn unscheduled_pages(
    connection: &Connection,
    library_id: &str,
    member_id: &str,
    scope: &CalendarScope,
    query: &str,
    reader: Tz,
) -> Result<UnscheduledPages, StoreError> {
    let selection = select(connection, library_id, member_id, scope)?;
    let candidates = tray_candidates(connection, library_id, &selection)?;
    let now = Utc::now();
    let today = local(reader, now).date();
    let mut missed = BTreeMap::new();
    let mut planned = BTreeSet::new();
    let schedules = if selection.by_schedule {
        store::between(connection, library_id, FIRST_DAY, LAST_DAY)?
    } else {
        Vec::new()
    };
    for (page_id, stored) in schedules {
        if !candidates.contains(&page_id) {
            continue;
        }
        let clock = stored.schedule.clock(reader);
        let now = local(clock, now);
        let Some(item) = stored
            .schedule
            .current(now, false)
            .filter(|item| !item.done)
        else {
            continue;
        };
        if item.slot.ends() > now {
            planned.insert(page_id);
        } else {
            missed.insert(page_id, item.contract(clock, reader));
        }
    }
    let ids = candidates
        .iter()
        .filter(|id| !planned.contains(*id))
        .map(String::as_str)
        .collect::<BTreeSet<_>>();
    let query = query.trim().to_lowercase();
    let mut rows = read_pages(connection, &ids, selection.color_by.as_deref())?
        .into_values()
        .filter(|row| {
            selection
                .mine
                .as_ref()
                .is_none_or(|member| row.mine(member))
        })
        .filter(|row| {
            query.is_empty()
                || row.page.title.to_lowercase().contains(&query)
                || row
                    .page
                    .page_key
                    .as_ref()
                    .is_some_and(|key| key.to_lowercase().contains(&query))
        })
        .map(|row| UnscheduledPage {
            missed: missed.remove(&row.page.page_id),
            value_revision: None,
            page: row.page,
        })
        .collect::<Vec<_>>();
    let soon = format_day(add_days(today, 7));
    rows.sort_by_cached_key(|row| {
        let page = &row.page;
        let due = page.due_date.clone().unwrap_or_else(|| "~".to_owned());
        (
            row.missed.is_none(),
            due > soon,
            page.priority.clone().unwrap_or_else(|| "~".to_owned()),
            due,
            page.status.as_deref() != Some("doing"),
            page.title.clone(),
        )
    });
    let total = u32::try_from(rows.len()).unwrap_or(u32::MAX);
    rows.truncate(MAX_UNSCHEDULED);
    if let Some((_, property_id)) = selection
        .properties
        .first()
        .filter(|_| !selection.by_schedule)
    {
        let mut revision = connection.prepare_cached(
            "SELECT value.revision FROM data_source_property_values value \
             JOIN data_source_page_memberships membership ON membership.id = value.membership_id \
               AND membership.data_source_id = value.data_source_id \
               AND membership.removed_at IS NULL \
             WHERE membership.page_block_id = ?1 AND value.property_id = ?2",
        )?;
        for row in &mut rows {
            row.value_revision = Some(
                revision
                    .query_row([&row.page.page_id, property_id], |row| row.get(0))
                    .optional()?
                    .unwrap_or(0),
            );
        }
    }
    Ok(UnscheduledPages { items: rows, total })
}
