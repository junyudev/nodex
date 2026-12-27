//! Reads an iCalendar text into the events a calendar shows, and finds where a repeating one
//! falls. Everything here is wall-clock time in the event's own zone, so a weekly meeting stays
//! at its hour when the clocks change.
use std::collections::BTreeMap;

use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc};
use chrono_tz::Tz;
use rrule::RRuleSet;
use serde::{Deserialize, Serialize};

use super::ical_zones::zone_named;
use super::time::{Slot, Start, add_days, format_day, instant, local, parse_day, whole_minute};
use crate::infrastructure::sqlite::StoreError;

const MAX_EVENTS: usize = 20_000;
const MAX_EXCEPTIONS: usize = 5_000;
const MAX_PLACES: u16 = 1_000;
const MAX_TITLE: usize = 500;
const MAX_NOTES: usize = 4_000;
const TIME_FORMAT: &str = "%Y-%m-%dT%H:%M";

/// One event as its calendar describes it. Starts are `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM` in
/// `zone`; without a zone they follow the reader's clock.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct FeedEvent {
    pub start: String,
    pub length: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub zone: Option<String>,
    /// The repeat without its end.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
    /// The last moment the repeat may start at.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub until: Option<String>,
    /// Starts the repeat does not make by itself.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub also: Vec<String>,
    /// Starts that were cancelled or moved. A day stands for any start on it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub except: Vec<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

#[derive(Debug, Default)]
pub(super) struct Feed {
    pub name: Option<String>,
    /// By an identity that survives the next time the same calendar is read.
    pub events: BTreeMap<String, FeedEvent>,
}

struct Property {
    name: String,
    parameters: Vec<(String, String)>,
    value: String,
}

impl Property {
    fn parameter(&self, name: &str) -> Option<&str> {
        self.parameters
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }
}

type Component = Vec<Property>;

fn one<'a>(component: &'a [Property], name: &str) -> Option<&'a Property> {
    component.iter().find(|property| property.name == name)
}

/// `None` when the text is not an iCalendar at all. One broken event leaves the others alone.
pub(super) fn parse(text: &str) -> Option<Feed> {
    let mut lines = unfold(text).into_iter();
    if !lines
        .find(|line| !line.trim().is_empty())?
        .trim_start_matches('\u{feff}')
        .eq_ignore_ascii_case("BEGIN:VCALENDAR")
    {
        return None;
    }
    let mut open = Vec::<String>::new();
    let mut calendar = Component::new();
    let mut current = Component::new();
    let mut events = Vec::<Component>::new();
    let mut zones = BTreeMap::<String, Tz>::new();
    let mut zone_offset = None::<String>;
    for line in lines {
        let Some(property) = property(&line) else {
            continue;
        };
        match property.name.as_str() {
            "BEGIN" => {
                let name = property.value.to_ascii_uppercase();
                if name == "VEVENT" || name == "VTIMEZONE" {
                    current = Component::new();
                    zone_offset = None;
                }
                open.push(name);
            }
            "END" => match open.pop().as_deref() {
                Some("VEVENT") if events.len() < MAX_EVENTS => {
                    events.push(std::mem::take(&mut current));
                }
                Some("VTIMEZONE") => {
                    if let Some(id) = one(&current, "TZID")
                        && let Some(zone) = zone_named(
                            &id.value,
                            one(&current, "X-LIC-LOCATION").map(|place| place.value.as_str()),
                            zone_offset.as_deref(),
                        )
                    {
                        zones.insert(id.value.clone(), zone);
                    }
                }
                _ => {}
            },
            "TZOFFSETTO" if open.last().is_some_and(|name| name == "STANDARD") => {
                zone_offset = Some(property.value);
            }
            _ => match open.last().map(String::as_str) {
                None => calendar.push(property),
                Some("VEVENT" | "VTIMEZONE") => current.push(property),
                // An alarm inside an event describes the alarm, not the event.
                Some(_) => {}
            },
        }
    }
    let reader = Reader {
        fallback: one(&calendar, "X-WR-TIMEZONE")
            .and_then(|zone| zone_named(&zone.value, None, None)),
        zones,
    };
    Some(Feed {
        name: one(&calendar, "X-WR-CALNAME")
            .or_else(|| one(&calendar, "NAME"))
            .and_then(|name| text_of(&name.value, MAX_TITLE)),
        events: reader.events(events),
    })
}

/// A line that starts with a space continues the one before it.
fn unfold(text: &str) -> Vec<String> {
    let mut lines = Vec::<String>::new();
    for line in text.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        match (line.strip_prefix([' ', '\t']), lines.last_mut()) {
            (Some(rest), Some(last)) => last.push_str(rest),
            _ => lines.push(line.to_owned()),
        }
    }
    lines
}

fn property(line: &str) -> Option<Property> {
    let mut quoted = false;
    let mut parts = Vec::new();
    let mut from = 0;
    let mut value = None;
    for (at, character) in line.char_indices() {
        match character {
            '"' => quoted = !quoted,
            ';' if !quoted => {
                parts.push(&line[from..at]);
                from = at + 1;
            }
            ':' if !quoted => {
                parts.push(&line[from..at]);
                value = Some(&line[at + 1..]);
                break;
            }
            _ => {}
        }
    }
    let mut parts = parts.into_iter();
    Some(Property {
        name: parts.next()?.trim().to_ascii_uppercase(),
        parameters: parts
            .filter_map(|part| part.split_once('='))
            .map(|(key, value)| {
                (
                    key.trim().to_ascii_uppercase(),
                    value.trim_matches('"').to_owned(),
                )
            })
            .collect(),
        value: value?.trim().to_owned(),
    })
}

fn text_of(value: &str, limit: usize) -> Option<String> {
    let mut text = String::new();
    let mut characters = value.chars();
    while let Some(character) = characters.next() {
        text.push(match character {
            '\\' => match characters.next() {
                Some('n' | 'N') => '\n',
                Some(other) => other,
                None => break,
            },
            other => other,
        });
    }
    let text = text.trim();
    (!text.is_empty()).then(|| text.chars().take(limit).collect())
}

/// A moment as the feed writes it: a day, a clock time, or a clock time in a named zone.
#[derive(Clone, Copy)]
struct When {
    start: Start,
    zone: Option<Tz>,
}

impl When {
    /// The same moment on the clock another event of the feed uses.
    fn on(self, zone: Option<Tz>) -> Start {
        match (self.start, self.zone, zone) {
            (Start::At(at), Some(from), Some(to)) if from != to => {
                Start::At(local(to, instant(from, at)))
            }
            _ => self.start,
        }
    }
}

struct Reader {
    zones: BTreeMap<String, Tz>,
    fallback: Option<Tz>,
}

impl Reader {
    fn zone(&self, id: &str) -> Option<Tz> {
        self.zones
            .get(id)
            .copied()
            .or_else(|| zone_named(id, None, None))
            .or(self.fallback)
    }

    fn when(&self, value: &str, zone: Option<&str>) -> Option<When> {
        let value = value.trim();
        if value.len() == 8 {
            return NaiveDate::parse_from_str(value, "%Y%m%d")
                .ok()
                .map(|day| When {
                    start: Start::Day(day),
                    zone: None,
                });
        }
        let (clock, utc) = match value.strip_suffix(['Z', 'z']) {
            Some(clock) => (clock, true),
            None => (value, false),
        };
        let at = NaiveDateTime::parse_from_str(clock, "%Y%m%dT%H%M%S").ok()?;
        Some(When {
            start: Start::At(at),
            zone: if utc {
                Some(Tz::UTC)
            } else {
                zone.and_then(|zone| self.zone(zone))
            },
        })
    }

    fn whens<'a>(
        &'a self,
        component: &'a [Property],
        name: &'a str,
    ) -> impl Iterator<Item = When> + 'a {
        component
            .iter()
            .filter(move |property| property.name == name)
            .flat_map(move |property| {
                property.value.split(',').filter_map(move |value| {
                    // A period names its start first.
                    let start = value.split('/').next().unwrap_or(value);
                    self.when(start, property.parameter("TZID"))
                })
            })
    }

    fn events(&self, components: Vec<Component>) -> BTreeMap<String, FeedEvent> {
        struct Read {
            sequence: i64,
            cancelled: bool,
            replaces: Option<When>,
            event: Option<FeedEvent>,
        }
        // By identity and, for one changed occurrence, the start it had.
        let mut read = BTreeMap::<(String, String), Read>::new();
        for component in components {
            let Some(uid) = one(&component, "UID")
                .map(|uid| uid.value.clone())
                .filter(|uid| !uid.is_empty())
                .or_else(|| {
                    let field =
                        |name| one(&component, name).map_or("", |value| value.value.as_str());
                    Some(format!("{}|{}", field("DTSTART"), field("SUMMARY")))
                })
            else {
                continue;
            };
            let replaces = self.whens(&component, "RECURRENCE-ID").next();
            let instance = one(&component, "RECURRENCE-ID").map_or("", |value| &value.value);
            let sequence = one(&component, "SEQUENCE")
                .and_then(|value| value.value.parse().ok())
                .unwrap_or(0);
            let key = (uid, instance.to_owned());
            if read
                .get(&key)
                .is_some_and(|known| known.sequence > sequence)
            {
                continue;
            }
            read.insert(
                key,
                Read {
                    sequence,
                    cancelled: one(&component, "STATUS")
                        .is_some_and(|status| status.value.eq_ignore_ascii_case("CANCELLED")),
                    replaces,
                    event: self.event(&component),
                },
            );
        }
        let mut exceptions = BTreeMap::<String, Vec<When>>::new();
        for ((uid, _), item) in &read {
            if let Some(when) = item.replaces {
                exceptions.entry(uid.clone()).or_default().push(when);
            }
        }
        read.into_iter()
            .filter(|(_, item)| !item.cancelled)
            .filter_map(|((uid, instance), item)| {
                let mut event = item.event?;
                if instance.is_empty() {
                    let zone = event.zone.as_deref().and_then(|zone| zone.parse().ok());
                    event.except.extend(
                        exceptions
                            .remove(&uid)
                            .into_iter()
                            .flatten()
                            .map(|when| start_text(when.on(zone))),
                    );
                    event.except.sort_unstable();
                    event.except.dedup();
                    event.except.truncate(MAX_EXCEPTIONS);
                } else {
                    event.rule = None;
                    event.until = None;
                    event.also.clear();
                }
                let id = crate::document::sha256(format!("{uid}\n{instance}").as_bytes());
                Some((id[..32].to_owned(), event))
            })
            .collect()
    }

    fn event(&self, component: &[Property]) -> Option<FeedEvent> {
        let start = self.whens(component, "DTSTART").next()?;
        let slot = self.slot(component, start)?;
        let rule = one(component, "RRULE").and_then(|rule| self.rule(&rule.value, start.zone));
        let text =
            |name, limit| one(component, name).and_then(|value| text_of(&value.value, limit));
        let texts = |name| {
            let mut found = self
                .whens(component, name)
                .map(|when| start_text(when.on(start.zone)))
                .take(MAX_EXCEPTIONS)
                .collect::<Vec<_>>();
            found.sort_unstable();
            found.dedup();
            found
        };
        let (rule, until) = rule.unzip();
        Some(FeedEvent {
            start: slot.start_text(),
            length: slot.length,
            zone: start.zone.map(|zone| zone.name().to_owned()),
            rule,
            until: until.flatten(),
            also: texts("RDATE"),
            except: texts("EXDATE"),
            title: text("SUMMARY", MAX_TITLE).unwrap_or_default(),
            location: text("LOCATION", MAX_TITLE),
            url: text("URL", MAX_NOTES)
                .filter(|url| url.starts_with("https://") || url.starts_with("http://")),
            notes: text("DESCRIPTION", MAX_NOTES),
        })
    }

    fn slot(&self, component: &[Property], start: When) -> Option<Slot> {
        let end = self.whens(component, "DTEND").next();
        let duration = one(component, "DURATION").and_then(|value| duration(&value.value));
        let length = match (start.start, end) {
            (Start::Day(day), Some(end)) => (match end.start {
                Start::Day(end) => end,
                Start::At(end) => end.date(),
            } - day)
                .num_days(),
            (Start::Day(_), None) => duration.map_or(1, |value| value.num_days()),
            (Start::At(at), Some(end)) => match end.on(start.zone) {
                Start::At(end) => (whole_minute(end) - whole_minute(at)).num_minutes(),
                Start::Day(end) => (end.and_time(NaiveTime::MIN) - at).num_minutes(),
            },
            (Start::At(_), None) => duration.map_or(0, |value| value.num_minutes()),
        };
        let limit = if matches!(start.start, Start::Day(_)) {
            366
        } else {
            31 * 24 * 60
        };
        Slot::parse(
            &start_text(start.start),
            u32::try_from(length.clamp(1, limit)).ok()?,
        )
        .ok()
    }

    /// The repeat and, apart from it, its last moment on the event's own clock.
    fn rule(&self, value: &str, zone: Option<Tz>) -> Option<(String, Option<String>)> {
        let mut until = None;
        let mut kept = Vec::new();
        for part in value.split(';') {
            let (name, value) = part.split_once('=')?;
            match name.trim().to_ascii_uppercase().as_str() {
                // Nothing on a calendar repeats faster than daily.
                "FREQ" if !matches!(value, "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY") => {
                    return None;
                }
                "UNTIL" => until = Some(start_text(self.when(value, None)?.on(zone))),
                name if name.starts_with("X-") || value.is_empty() => {}
                name => kept.push(format!("{name}={value}")),
            }
        }
        let rule = kept.join(";");
        expand(
            &rule,
            NaiveDate::from_ymd_opt(2024, 1, 1)?.and_time(NaiveTime::MIN),
            None,
        )?;
        Some((rule, until))
    }
}

fn start_text(start: Start) -> String {
    match start {
        Start::Day(day) => format_day(day),
        Start::At(at) => at.format(TIME_FORMAT).to_string(),
    }
}

/// `P1W`, `P1DT2H30M`, `PT45M`.
fn duration(value: &str) -> Option<Duration> {
    let mut total = Duration::zero();
    let mut number = 0_i64;
    for character in value.trim_start_matches('+').strip_prefix('P')?.chars() {
        match character {
            '0'..='9' => {
                number = number
                    .checked_mul(10)?
                    .checked_add(i64::from(character.to_digit(10)?))?;
                continue;
            }
            'T' => continue,
            'W' => total += Duration::try_weeks(number)?,
            'D' => total += Duration::try_days(number)?,
            'H' => total += Duration::try_hours(number)?,
            'M' => total += Duration::try_minutes(number)?,
            'S' => total += Duration::try_seconds(number)?,
            _ => return None,
        }
        number = 0;
    }
    Some(total)
}

/// Where a rule from `start` puts occurrences between two clock times. The clock is written as
/// UTC, so no zone moves an occurrence while it is counted.
fn expand(
    rule: &str,
    start: NaiveDateTime,
    between: Option<(NaiveDateTime, NaiveDateTime)>,
) -> Option<Vec<NaiveDateTime>> {
    let set = format!("DTSTART:{}\nRRULE:{rule}", start.format("%Y%m%dT%H%M%SZ"))
        .parse::<RRuleSet>()
        .ok()?;
    let Some((from, to)) = between else {
        return Some(Vec::new());
    };
    let clock =
        |at: NaiveDateTime| -> DateTime<rrule::Tz> { rrule::Tz::UTC.from_utc_datetime(&at) };
    Some(
        set.after(clock(from))
            .before(clock(to))
            .all(MAX_PLACES)
            .dates
            .into_iter()
            .map(|at| at.with_timezone(&Utc).naive_utc())
            .collect(),
    )
}

/// Skip the whole periods of a plain daily or weekly rule that ended long before `from`, so an
/// old standing event costs what a new one does.
fn forwarded(rule: &str, start: NaiveDateTime, from: NaiveDateTime) -> NaiveDateTime {
    let field = |name: &str| {
        rule.split(';')
            .find_map(|part| part.strip_prefix(name)?.strip_prefix('='))
    };
    if field("COUNT").is_some() || field("BYSETPOS").is_some() {
        return start;
    }
    let days = match field("FREQ") {
        Some("DAILY") => 1,
        Some("WEEKLY") => 7,
        _ => return start,
    } * field("INTERVAL")
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(1)
        .max(1);
    let periods = (from - start).num_days() / days - 1;
    if periods <= 0 {
        return start;
    }
    add_days(start.date(), periods * days).and_time(start.time())
}

impl FeedEvent {
    fn slot(&self) -> Result<Slot, StoreError> {
        Slot::parse(&self.start, self.length)
    }

    pub fn zone(&self) -> Option<Tz> {
        self.zone.as_deref().and_then(|zone| zone.parse().ok())
    }

    /// The first and last days any of it falls on. The last is open while the repeat has no end.
    pub fn bounds(&self) -> Result<(NaiveDate, Option<NaiveDate>), StoreError> {
        let slot = self.slot()?;
        let mut first = slot.day();
        let mut last = slot.last_day();
        for start in &self.also {
            let placed = Slot::parse(start, self.length)?;
            first = first.min(placed.day());
            last = last.max(placed.last_day());
        }
        if self.rule.is_none() {
            return Ok((first, Some(last)));
        }
        let end = self
            .until
            .as_deref()
            .map(|until| parse_day(&until[..until.len().min(10)]))
            .transpose()?
            .map(|until| last.max(add_days(until, slot.extra_days())));
        Ok((first, end))
    }

    /// Every place of the event that touches the days from `first` to `last`, on its own clock.
    pub fn between(&self, first: NaiveDate, last: NaiveDate) -> Result<Vec<Slot>, StoreError> {
        let slot = self.slot()?;
        let from = add_days(first, -slot.extra_days()).and_time(NaiveTime::MIN);
        let to = add_days(last, 1).and_time(NaiveTime::MIN);
        let mut starts = vec![slot.begins()];
        if let Some(rule) = &self.rule {
            let begins = forwarded(rule, slot.begins(), from);
            starts.extend(expand(rule, begins, Some((from, to))).unwrap_or_default());
        }
        let mut places = starts
            .into_iter()
            .map(|at| Slot {
                start: match slot.start {
                    Start::Day(_) => Start::Day(at.date()),
                    Start::At(_) => Start::At(at),
                },
                length: slot.length,
            })
            .filter(|place| {
                self.until.as_deref().is_none_or(|until| {
                    // A day ends the repeat after its last minute.
                    let start = place.start_text();
                    start[..start.len().min(until.len())] <= *until
                })
            })
            .collect::<Vec<_>>();
        for start in &self.also {
            places.push(Slot::parse(start, slot.length)?);
        }
        places.retain(|place| {
            let start = place.start_text();
            place.day() <= last
                && place.last_day() >= first
                && !self.except.iter().any(|except| {
                    *except == start || (except.len() == 10 && start.starts_with(except))
                })
        });
        places.sort_by_key(|place| place.begins());
        places.dedup();
        Ok(places)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(body: &str) -> Feed {
        parse(&format!(
            "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Team\\, all\r\n{}\r\nEND:VCALENDAR\r\n",
            body.trim().replace('\n', "\r\n")
        ))
        .expect("an iCalendar")
    }

    fn day(text: &str) -> NaiveDate {
        parse_day(text).unwrap()
    }

    fn places(event: &FeedEvent, first: &str, last: &str) -> Vec<(String, u32)> {
        event
            .between(day(first), day(last))
            .unwrap()
            .into_iter()
            .map(|slot| (slot.start_text(), slot.length))
            .collect()
    }

    #[test]
    fn reads_folded_text_alarms_and_every_kind_of_time() {
        let feed = feed(
            "BEGIN:VTIMEZONE
TZID:Romance Standard Time
BEGIN:STANDARD
DTSTART:16010101T030000
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
UID:a
SUMMARY:Review \\; budget and
  a long tail
DESCRIPTION:First\\nSecond
LOCATION:Room 4
URL:https://example.com/a
DTSTART;TZID=\"Romance Standard Time\":20270104T090000
DTEND;TZID=\"Romance Standard Time\":20270104T103000
BEGIN:VALARM
DESCRIPTION:Not this
TRIGGER:-PT10M
END:VALARM
END:VEVENT
BEGIN:VEVENT
UID:b
SUMMARY:Trip
DTSTART;VALUE=DATE:20270105
DTEND;VALUE=DATE:20270108
END:VEVENT
BEGIN:VEVENT
UID:c
DTSTART:20270106T120000Z
DURATION:P1DT2H
END:VEVENT
BEGIN:VEVENT
UID:d
DTSTART:20270106T080000
END:VEVENT
BEGIN:VEVENT
UID:broken
DTSTART:tomorrow
END:VEVENT",
        );
        assert_eq!(feed.name.as_deref(), Some("Team, all"));
        let mut events = feed.events.into_values().collect::<Vec<_>>();
        events.sort_by(|a, b| a.start.cmp(&b.start));
        let short = events
            .iter()
            .map(|event| (event.start.as_str(), event.length, event.zone.as_deref()))
            .collect::<Vec<_>>();
        assert_eq!(
            short,
            [
                ("2027-01-04T09:00", 90, Some("Europe/Paris")),
                ("2027-01-05", 3, None),
                ("2027-01-06T08:00", 1, None),
                ("2027-01-06T12:00", 26 * 60, Some("UTC")),
            ]
        );
        assert_eq!(events[0].title, "Review ; budget and a long tail");
        assert_eq!(events[0].notes.as_deref(), Some("First\nSecond"));
        assert_eq!(events[0].url.as_deref(), Some("https://example.com/a"));
        assert!(parse("<!doctype html><title>Sign in</title>").is_none());
    }

    #[test]
    fn a_repeat_keeps_its_hour_and_leaves_out_what_was_moved_or_cancelled() {
        let feed = feed(
            "BEGIN:VEVENT
UID:weekly
SUMMARY:Planning
DTSTART;TZID=America/New_York:20150302T100000
DTEND;TZID=America/New_York:20150302T110000
RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20270405T140000Z
EXDATE;TZID=America/New_York:20270308T100000
END:VEVENT
BEGIN:VEVENT
UID:weekly
RECURRENCE-ID:20270315T140000Z
SUMMARY:Planning, later
DTSTART;TZID=America/New_York:20270316T150000
DTEND;TZID=America/New_York:20270316T160000
END:VEVENT
BEGIN:VEVENT
UID:weekly
RECURRENCE-ID:20270322T140000Z
STATUS:CANCELLED
DTSTART:20270322T140000Z
END:VEVENT",
        );
        assert_eq!(feed.events.len(), 2);
        let weekly = feed
            .events
            .values()
            .find(|event| event.rule.is_some())
            .unwrap();
        // The clocks change on March 14; the last start is the end of the repeat itself.
        assert_eq!(
            places(weekly, "2027-03-01", "2027-05-01"),
            [
                ("2027-03-01T10:00".to_owned(), 60),
                ("2027-03-29T10:00".to_owned(), 60),
                ("2027-04-05T10:00".to_owned(), 60),
            ]
        );
        assert_eq!(
            weekly.bounds().unwrap(),
            (day("2015-03-02"), Some(day("2027-04-05")))
        );
    }

    #[test]
    fn finds_places_of_counted_monthly_and_long_events() {
        let event = |start: &str, length, rule: &str| FeedEvent {
            start: start.to_owned(),
            length,
            rule: Some(rule.to_owned()),
            ..FeedEvent::default()
        };
        let second_tuesday = event("2026-01-13", 1, "FREQ=MONTHLY;BYDAY=2TU");
        assert_eq!(
            places(&second_tuesday, "2027-02-01", "2027-03-31"),
            [("2027-02-09".to_owned(), 1), ("2027-03-09".to_owned(), 1)]
        );
        assert_eq!(second_tuesday.bounds().unwrap().1, None);
        let thrice = event("2027-01-01T09:00", 30, "FREQ=DAILY;COUNT=3");
        assert_eq!(places(&thrice, "2027-01-02", "2027-01-31").len(), 2);
        // A sprint that began before the period still reaches into it, every other week.
        let sprint = event("2020-01-06", 14, "FREQ=WEEKLY;INTERVAL=2");
        assert_eq!(
            places(&sprint, "2027-01-15", "2027-01-15"),
            [("2027-01-11".to_owned(), 14)]
        );
    }
}
