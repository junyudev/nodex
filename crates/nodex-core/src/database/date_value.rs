//! The one text form of a date: a day (`2026-03-02`), a wall-clock time
//! (`2026-03-02T09:30`) or an instant (`2026-03-02T01:30:00.000Z`), alone or as a range
//! `START/END`. The last day of an all-day range is part of it; a timed range stops at its end.
//!
//! Filters compare days: a value *is* every day it touches, it is *before* the days after it
//! and *after* the days before it, so exactly one of the three holds for any day.
use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveDateTime, Utc};
use chrono_tz::Tz;
use rusqlite::Connection;
use rusqlite::functions::FunctionFlags;
use serde_json::Value;

use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};
use crate::schedule::time::{
    Slot, Start, add_days, format_day, format_instant, local, machine_zone,
};

/// How long a value that names only a moment looks on a calendar.
const POINT_MINUTES: u32 = 30;
const TIME_FORMAT: &str = "%Y-%m-%dT%H:%M";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Point {
    Day(NaiveDate),
    Clock(NaiveDateTime),
    Instant(DateTime<Utc>),
}

impl Point {
    fn parse(value: &str) -> Option<Self> {
        let point = match value.len() {
            10 => Self::Day(NaiveDate::parse_from_str(value, "%Y-%m-%d").ok()?),
            16 => Self::Clock(NaiveDateTime::parse_from_str(value, TIME_FORMAT).ok()?),
            _ => Self::Instant(
                DateTime::parse_from_rfc3339(value)
                    .ok()?
                    .with_timezone(&Utc),
            ),
        };
        // Four digits name the year, so text order stays time order.
        (1..=9999)
            .contains(&point.clock(Tz::UTC).year())
            .then_some(point)
    }

    fn text(self) -> String {
        match self {
            Self::Day(day) => format_day(day),
            Self::Clock(at) => at.format(TIME_FORMAT).to_string(),
            Self::Instant(at) => format_instant(at),
        }
    }

    fn clock(self, zone: Tz) -> NaiveDateTime {
        match self {
            Self::Day(day) => day.and_time(chrono::NaiveTime::MIN),
            Self::Clock(at) => at,
            Self::Instant(at) => local(zone, at),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct DateValue {
    start: Point,
    end: Option<Point>,
}

fn invalid() -> StoreError {
    StoreError::new(
        StoreErrorCode::InvalidInput,
        "A Date is YYYY-MM-DD, YYYY-MM-DDTHH:MM or an RFC 3339 time, or two of the same kind as \
         START/END",
        false,
    )
}

impl DateValue {
    pub fn parse(value: &str) -> Result<Self, StoreError> {
        let (start, end) = match value.split_once('/') {
            Some((start, end)) => (start, Some(end)),
            None => (value, None),
        };
        let start = Point::parse(start).ok_or_else(invalid)?;
        let end = end
            .map(|end| Point::parse(end).ok_or_else(invalid))
            .transpose()?;
        let ordered = match (start, end) {
            (_, None) => true,
            (Point::Day(start), Some(Point::Day(end))) => end >= start,
            (Point::Clock(start), Some(Point::Clock(end))) => end > start,
            (Point::Instant(start), Some(Point::Instant(end))) => end > start,
            _ => false,
        };
        if !ordered {
            return Err(invalid());
        }
        // A range of one day is that day.
        let end = end.filter(|end| *end != start);
        Ok(Self { start, end })
    }

    pub fn text(&self) -> String {
        match self.end {
            Some(end) => format!("{}/{}", self.start.text(), end.text()),
            None => self.start.text(),
        }
    }

    pub fn first_day(&self, zone: Tz) -> NaiveDate {
        self.start.clock(zone).date()
    }

    pub fn last_day(&self, zone: Tz) -> NaiveDate {
        match self.end {
            None => self.first_day(zone),
            Some(Point::Day(day)) => day,
            Some(end) => (end.clock(zone) - Duration::minutes(1)).date(),
        }
    }

    /// Text whose order is time order across every form. A day sorts before its times.
    fn order(&self, zone: Tz) -> String {
        match self.start {
            Point::Day(day) => format_day(day),
            timed => timed.clock(zone).format(TIME_FORMAT).to_string(),
        }
    }

    /// The place on a reader's calendar, and whether the value names its end.
    pub fn slot(&self, zone: Tz) -> (Slot, bool) {
        let begins = self.start.clock(zone);
        let slot = if let Point::Day(day) = self.start {
            Slot {
                start: Start::Day(day),
                length: u32::try_from((self.last_day(zone) - day).num_days() + 1).unwrap_or(1),
            }
        } else {
            Slot {
                start: Start::At(begins),
                length: self.end.map_or(POINT_MINUTES, |end| {
                    u32::try_from((end.clock(zone) - begins).num_minutes())
                        .unwrap_or(1)
                        .max(1)
                }),
            }
        };
        (slot, self.end.is_some())
    }
}

/// The canonical text of a value written to a Date Property. A due date is one whole day,
/// because everything that counts down to it counts days.
pub(crate) fn normalize(property_id: &str, value: &Value) -> Result<Value, StoreError> {
    let value = value
        .as_str()
        .ok_or_else(invalid)
        .and_then(DateValue::parse)?;
    if property_id == "due_date" && !matches!(value.start, Point::Day(_) if value.end.is_none()) {
        return Err(StoreError::new(
            StoreErrorCode::InvalidInput,
            "A due date is one day, YYYY-MM-DD",
            false,
        ));
    }
    Ok(Value::String(value.text()))
}

/// The days a relative filter covers, today included.
pub(crate) fn relative_days(past: bool, count: u64, unit: &str) -> (NaiveDate, NaiveDate) {
    let today = local(machine_zone(), Utc::now()).date();
    let count = i64::try_from(count).unwrap_or(i64::MAX).min(10_000);
    let months = u32::try_from(count).unwrap_or(u32::MAX);
    let edge = match (unit, past) {
        ("day", _) => add_days(today, if past { -count } else { count }),
        ("week", _) => add_days(today, 7 * if past { -count } else { count }),
        (unit, past) => {
            let months = chrono::Months::new(if unit == "year" {
                months.saturating_mul(12)
            } else {
                months
            });
            if past {
                today.checked_sub_months(months).unwrap_or(NaiveDate::MIN)
            } else {
                today.checked_add_months(months).unwrap_or(NaiveDate::MAX)
            }
        }
    };
    if past { (edge, today) } else { (today, edge) }
}

pub(crate) fn register(connection: &Connection) -> Result<(), StoreError> {
    let flags = FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DIRECTONLY;
    let define = |name: &str, read: fn(&DateValue) -> String| {
        connection.create_scalar_function(name, 1, flags, move |context| {
            let value = context.get::<Option<String>>(0)?;
            Ok(value.and_then(|value| DateValue::parse(&value).ok().map(|value| read(&value))))
        })
    };
    define("nodex_date_first", |value| {
        format_day(value.first_day(machine_zone()))
    })?;
    define("nodex_date_last", |value| {
        format_day(value.last_day(machine_zone()))
    })?;
    define("nodex_date_order", |value| value.order(machine_zone()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_day_a_time_and_an_instant_share_one_grammar_and_one_order() {
        let zone: Tz = "Asia/Shanghai".parse().unwrap();
        for text in [
            "2026-03-02",
            "2026-03-02/2026-03-05",
            "2026-03-02T09:30",
            "2026-03-02T09:30/2026-03-02T11:00",
            "2026-03-02T01:30:00.000Z",
            "2026-03-02T01:30:00.000Z/2026-03-02T03:00:00.000Z",
        ] {
            assert_eq!(DateValue::parse(text).unwrap().text(), text);
        }
        for text in [
            "",
            "2026-02-30",
            "2026-03-05/2026-03-02",
            "2026-03-02/2026-03-02T09:30",
            "2026-03-02T09:30/2026-03-02T09:30",
        ] {
            assert!(DateValue::parse(text).is_err(), "{text}");
        }
        assert_eq!(
            DateValue::parse("2026-03-02/2026-03-02").unwrap().text(),
            "2026-03-02"
        );

        // Midnight ends the day before; an instant falls on the reader's day.
        let night = DateValue::parse("2026-03-02T22:00/2026-03-03T00:00").unwrap();
        assert_eq!(format_day(night.last_day(zone)), "2026-03-02");
        let instant = DateValue::parse("2026-03-01T16:30:00.000Z").unwrap();
        assert_eq!(format_day(instant.first_day(zone)), "2026-03-02");
        assert_eq!(instant.order(zone), "2026-03-02T00:30");
        assert!(DateValue::parse("2026-03-02").unwrap().order(zone) < instant.order(zone));
    }

    #[test]
    fn a_written_date_becomes_canonical_and_a_due_date_stays_a_day() {
        let written = |property, value: &str| normalize(property, &Value::from(value)).ok();
        assert_eq!(
            written("p1", "2026-03-02T09:30:00+08:00"),
            Some(Value::from("2026-03-02T01:30:00.000Z"))
        );
        assert_eq!(written("p1", "1813-01-28"), Some("1813-01-28".into()));
        assert_eq!(written("due_date", "2026-03-02"), Some("2026-03-02".into()));
        for value in ["2026-03-02T09:30", "2026-03-02/2026-03-05"] {
            assert!(written("p1", value).is_some());
            assert!(written("due_date", value).is_none());
        }
    }
}
