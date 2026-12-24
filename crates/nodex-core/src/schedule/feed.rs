//! Calendars a Member subscribes to. The Host asks each address and hands over what it
//! answered; this module keeps the events and shows them beside the Member's own work. Nothing
//! here ever writes back to where they came from.
use std::collections::BTreeMap;
use std::io::Read;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use chrono::NaiveDate;
use chrono_tz::Tz;
use flate2::read::GzDecoder;
use nodex_core_contracts::schedule::{
    CalendarEvent, CalendarFeedAnswer, CalendarFeedProblem, CalendarSubscription,
};
use rusqlite::{Connection, OptionalExtension, params};

use super::ical::{self, FeedEvent};
use super::time::{add_days, format_day};
use super::{corrupt, invalid, not_found};
use crate::infrastructure::sqlite::StoreError;

const MAX_SUBSCRIPTIONS: usize = 50;
const MAX_URL: usize = 2_048;
const MAX_TEXT: u64 = 32 * 1024 * 1024;

pub(crate) struct Subscriber<'a> {
    pub library_id: &'a str,
    pub member_id: &'a str,
}

/// Calendars share their addresses as `webcal:`, which is a web address by another name.
fn address(url: &str) -> Result<String, StoreError> {
    let url = url.trim();
    let (scheme, rest) = url
        .split_once("://")
        .ok_or_else(|| invalid("A calendar address starts with https:// or webcal://"))?;
    let scheme = match scheme.to_ascii_lowercase().as_str() {
        "https" | "webcal" | "webcals" => "https",
        "http" => "http",
        _ => {
            return Err(invalid(
                "A calendar address starts with https:// or webcal://",
            ));
        }
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if host.is_empty() || url.len() > MAX_URL || url.chars().any(|c| c.is_whitespace()) {
        return Err(invalid("This calendar address is not complete"));
    }
    Ok(format!("{scheme}://{rest}"))
}

fn host(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let host = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    host.rsplit_once('@').map_or(host, |(_, host)| host)
}

fn problem_text(problem: CalendarFeedProblem) -> &'static str {
    match problem {
        CalendarFeedProblem::Unreachable => "unreachable",
        CalendarFeedProblem::Refused => "refused",
        CalendarFeedProblem::NotACalendar => "not_a_calendar",
        CalendarFeedProblem::TooLarge => "too_large",
    }
}

pub(crate) fn subscriptions(
    connection: &Connection,
    subscriber: &Subscriber<'_>,
) -> Result<Vec<CalendarSubscription>, StoreError> {
    connection
        .prepare_cached(
            "SELECT id, COALESCE(name, feed_name), url, refreshed_at, problem, etag \
             FROM calendar_subscriptions WHERE member_id = ?1 AND library_id = ?2 \
             ORDER BY created_at, id",
        )?
        .query_map(
            params![subscriber.member_id, subscriber.library_id],
            |row| {
                let url = row.get::<_, String>(2)?;
                Ok(CalendarSubscription {
                    subscription_id: row.get(0)?,
                    name: row
                        .get::<_, Option<String>>(1)?
                        .unwrap_or_else(|| host(&url).to_owned()),
                    url,
                    refreshed_at: row.get(3)?,
                    problem: row.get::<_, Option<String>>(4)?.map(|problem| {
                        match problem.as_str() {
                            "refused" => CalendarFeedProblem::Refused,
                            "not_a_calendar" => CalendarFeedProblem::NotACalendar,
                            "too_large" => CalendarFeedProblem::TooLarge,
                            _ => CalendarFeedProblem::Unreachable,
                        }
                    }),
                    etag: row.get(5)?,
                })
            },
        )?
        .collect::<rusqlite::Result<_>>()
        .map_err(Into::into)
}

/// The Member who already has this subscription; `None` when nobody does.
fn holder(
    connection: &Connection,
    id: &str,
) -> Result<Option<(String, String, String)>, StoreError> {
    Ok(connection
        .query_row(
            "SELECT member_id, library_id, url FROM calendar_subscriptions WHERE id = ?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?)
}

fn require(
    connection: &Connection,
    subscriber: &Subscriber<'_>,
    id: &str,
) -> Result<(), StoreError> {
    holder(connection, id)?
        .filter(|(member, library, _)| {
            member == subscriber.member_id && library == subscriber.library_id
        })
        .map(|_| ())
        .ok_or_else(|| not_found("This calendar is no longer subscribed"))
}

pub(crate) fn put(
    connection: &Connection,
    subscriber: &Subscriber<'_>,
    id: &str,
    url: &str,
    name: Option<&str>,
    now: &str,
) -> Result<(), StoreError> {
    let url = address(url)?;
    let name = name.map(str::trim).filter(|name| !name.is_empty());
    if name.is_some_and(|name| name.chars().count() > 256) {
        return Err(invalid("A calendar name has at most 256 characters"));
    }
    if id.is_empty() || id.len() > 128 {
        return Err(invalid("A subscription id has from 1 to 128 characters"));
    }
    let taken = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM calendar_subscriptions \
           WHERE member_id = ?1 AND library_id = ?2 AND url = ?3 AND id <> ?4)",
        params![subscriber.member_id, subscriber.library_id, url, id],
        |row| row.get::<_, bool>(0),
    )?;
    if taken {
        return Err(invalid("This calendar is already subscribed"));
    }
    if let Some((_, _, known)) = holder(connection, id)? {
        require(connection, subscriber, id)?;
        connection.execute(
            "UPDATE calendar_subscriptions SET name = ?2 WHERE id = ?1",
            params![id, name],
        )?;
        if known != url {
            connection.execute(
                "DELETE FROM calendar_events WHERE subscription_id = ?1",
                [id],
            )?;
            connection.execute(
                "UPDATE calendar_subscriptions SET url = ?2, feed_name = NULL, etag = NULL, \
                   refreshed_at = NULL, problem = NULL WHERE id = ?1",
                params![id, url],
            )?;
        }
        return Ok(());
    }
    if subscriptions(connection, subscriber)?.len() >= MAX_SUBSCRIPTIONS {
        return Err(invalid("A Member subscribes to at most 50 calendars"));
    }
    connection.execute(
        "INSERT INTO calendar_subscriptions(id, library_id, member_id, url, name, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            id,
            subscriber.library_id,
            subscriber.member_id,
            url,
            name,
            now
        ],
    )?;
    Ok(())
}

pub(crate) fn remove(
    connection: &Connection,
    subscriber: &Subscriber<'_>,
    id: &str,
) -> Result<(), StoreError> {
    require(connection, subscriber, id)?;
    connection.execute("DELETE FROM calendar_subscriptions WHERE id = ?1", [id])?;
    Ok(())
}

/// Returns whether anything a reader sees changed.
pub(crate) fn record(
    connection: &Connection,
    subscriber: &Subscriber<'_>,
    id: &str,
    answer: &CalendarFeedAnswer,
    now: &str,
) -> Result<bool, StoreError> {
    require(connection, subscriber, id)?;
    let (content, problem) = match answer {
        CalendarFeedAnswer::Failed { problem } => (None, Some(*problem)),
        CalendarFeedAnswer::Unchanged => (None, None),
        CalendarFeedAnswer::Content { gzip, etag } => match read_text(gzip)? {
            Err(problem) => (None, Some(problem)),
            Ok(text) => match ical::parse(&text) {
                None => (None, Some(CalendarFeedProblem::NotACalendar)),
                Some(feed) => (Some((feed, etag)), None),
            },
        },
    };
    let mut changed = connection.execute(
        "UPDATE calendar_subscriptions SET problem = ?2 WHERE id = ?1 AND problem IS NOT ?2",
        params![id, problem.map(problem_text)],
    )? > 0;
    if problem.is_some() {
        return Ok(changed);
    }
    connection.execute(
        "UPDATE calendar_subscriptions SET refreshed_at = ?2 WHERE id = ?1",
        params![id, now],
    )?;
    if let Some((feed, etag)) = content {
        changed |= connection.execute(
            "UPDATE calendar_subscriptions SET feed_name = ?2 \
             WHERE id = ?1 AND feed_name IS NOT ?2",
            params![id, feed.name],
        )? > 0;
        connection.execute(
            "UPDATE calendar_subscriptions SET etag = ?2 WHERE id = ?1",
            params![id, etag],
        )?;
        changed |= replace_events(connection, id, &feed.events)?;
    }
    Ok(changed)
}

fn read_text(gzip: &str) -> Result<Result<String, CalendarFeedProblem>, StoreError> {
    let bytes = STANDARD
        .decode(gzip)
        .map_err(|_| invalid("The calendar content is not Base64"))?;
    let mut text = Vec::new();
    GzDecoder::new(bytes.as_slice())
        .take(MAX_TEXT + 1)
        .read_to_end(&mut text)
        .map_err(|_| invalid("The calendar content is not gzip"))?;
    if text.len() as u64 > MAX_TEXT {
        return Ok(Err(CalendarFeedProblem::TooLarge));
    }
    Ok(Ok(String::from_utf8_lossy(&text).into_owned()))
}

/// Most readings of a calendar find what the last one did, so only differences are written.
fn replace_events(
    connection: &Connection,
    id: &str,
    events: &BTreeMap<String, FeedEvent>,
) -> Result<bool, StoreError> {
    let mut known = connection
        .prepare_cached("SELECT id, event_json FROM calendar_events WHERE subscription_id = ?1")?
        .query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<BTreeMap<String, String>>>()?;
    let mut write = connection.prepare_cached(
        "INSERT INTO calendar_events(subscription_id, id, first_day, last_day, event_json) \
         VALUES (?1, ?2, ?3, ?4, ?5) \
         ON CONFLICT(subscription_id, id) DO UPDATE SET first_day = excluded.first_day, \
           last_day = excluded.last_day, event_json = excluded.event_json",
    )?;
    let mut changed = false;
    for (event_id, event) in events {
        let json = serde_json::to_string(event)
            .map_err(|_| corrupt("A calendar event cannot be encoded"))?;
        if known.remove(event_id).as_ref() == Some(&json) {
            continue;
        }
        // An event outside the calendar Nodex can show has no place on it.
        let Ok((first, last)) = event.bounds() else {
            continue;
        };
        write.execute(params![
            id,
            event_id,
            format_day(first),
            last.map(format_day),
            json
        ])?;
        changed = true;
    }
    let mut remove = connection
        .prepare_cached("DELETE FROM calendar_events WHERE subscription_id = ?1 AND id = ?2")?;
    for event_id in known.keys() {
        remove.execute(params![id, event_id])?;
        changed = true;
    }
    Ok(changed)
}

/// What the Member's subscriptions hold from `first` to `last`, on the reader's clock.
pub(crate) fn between(
    connection: &Connection,
    subscriber: &Subscriber<'_>,
    (first, last): (NaiveDate, NaiveDate),
    reader: Tz,
) -> Result<Vec<CalendarEvent>, StoreError> {
    // An event's own days can lie one day beside the reader's.
    let (from, to) = (add_days(first, -1), add_days(last, 1));
    let mut statement = connection.prepare_cached(
        "SELECT event.subscription_id, event.id, event.event_json \
         FROM calendar_subscriptions subscription \
         JOIN calendar_events event ON event.subscription_id = subscription.id \
         WHERE subscription.member_id = ?1 AND subscription.library_id = ?2 \
           AND event.first_day <= ?4 AND (event.last_day IS NULL OR event.last_day >= ?3)",
    )?;
    let rows = statement.query_map(
        params![
            subscriber.member_id,
            subscriber.library_id,
            format_day(from),
            format_day(to)
        ],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        },
    )?;
    let mut found = Vec::new();
    for row in rows {
        let (subscription_id, id, json) = row?;
        let event = serde_json::from_str::<FeedEvent>(&json)
            .map_err(|_| corrupt("A stored calendar event is invalid"))?;
        let clock = event.zone().unwrap_or(reader);
        for place in event.between(from, to)? {
            let slot = place.between(clock, reader);
            if slot.day() > last || slot.last_day() < first {
                continue;
            }
            found.push(CalendarEvent {
                event_id: format!("{id}:{}", place.start_text()),
                subscription_id: subscription_id.clone(),
                title: event.title.clone(),
                slot: slot.contract(),
                location: event.location.clone(),
                url: event.url.clone(),
                notes: event.notes.clone(),
            });
        }
    }
    found.sort_by(|a, b| (&a.slot.start, &a.event_id).cmp(&(&b.slot.start, &b.event_id)));
    Ok(found)
}
