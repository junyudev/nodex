//! Wall-clock places on a calendar and the one way to turn them into instants.
use std::str::FromStr;

use chrono::{
    DateTime, Datelike, Days, Duration, LocalResult, NaiveDate, NaiveDateTime, NaiveTime, Offset,
    SecondsFormat, TimeZone, Timelike, Utc,
};
use chrono_tz::Tz;
use nodex_core_contracts::schedule::ScheduleSlot;

use super::invalid;
use crate::infrastructure::sqlite::StoreError;

const DAY_FORMAT: &str = "%Y-%m-%d";
const TIME_FORMAT: &str = "%Y-%m-%dT%H:%M";
const MAX_DAYS: u32 = 366;
const MAX_MINUTES: u32 = 31 * 24 * 60;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) enum Start {
    Day(NaiveDate),
    At(NaiveDateTime),
}

/// An all-day slot counts days; a timed one counts minutes.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Slot {
    pub start: Start,
    pub length: u32,
}

impl Slot {
    pub fn parse(start: &str, length: u32) -> Result<Self, StoreError> {
        let start = if start.len() == 10 {
            parse_day(start).map(Start::Day)?
        } else {
            NaiveDateTime::parse_from_str(start, TIME_FORMAT)
                .ok()
                .filter(|value| (1900..=9999).contains(&value.year()) && start.len() == 16)
                .map(Start::At)
                .ok_or_else(|| {
                    invalid("A schedule start is YYYY-MM-DD for all day or YYYY-MM-DDTHH:MM")
                })?
        };
        let limit = match start {
            Start::Day(_) => MAX_DAYS,
            Start::At(_) => MAX_MINUTES,
        };
        if length == 0 || length > limit {
            return Err(invalid(
                "A schedule lasts from one minute to 31 days, or up to 366 days when it is all day",
            ));
        }
        Ok(Self { start, length })
    }

    pub fn from_contract(slot: &ScheduleSlot) -> Result<Self, StoreError> {
        Self::parse(&slot.start, slot.length)
    }

    pub fn contract(self) -> ScheduleSlot {
        ScheduleSlot {
            start: self.start_text(),
            length: self.length,
        }
    }

    pub fn start_text(self) -> String {
        match self.start {
            Start::Day(day) => format_day(day),
            Start::At(at) => at.format(TIME_FORMAT).to_string(),
        }
    }

    pub fn is_all_day(self) -> bool {
        matches!(self.start, Start::Day(_))
    }

    pub fn day(self) -> NaiveDate {
        match self.start {
            Start::Day(day) => day,
            Start::At(at) => at.date(),
        }
    }

    pub fn begins(self) -> NaiveDateTime {
        match self.start {
            Start::Day(day) => day.and_time(NaiveTime::MIN),
            Start::At(at) => at,
        }
    }

    pub fn ends(self) -> NaiveDateTime {
        match self.start {
            Start::Day(day) => add_days(day, i64::from(self.length)).and_time(NaiveTime::MIN),
            Start::At(at) => at + Duration::minutes(i64::from(self.length)),
        }
    }

    /// The last day any part of the slot falls on.
    pub fn last_day(self) -> NaiveDate {
        (self.ends() - Duration::minutes(1)).date()
    }

    /// Days after the first one that the slot reaches into.
    pub fn extra_days(self) -> i64 {
        (self.last_day() - self.day()).num_days()
    }

    pub fn on_day(self, day: NaiveDate) -> Self {
        Self {
            start: match self.start {
                Start::Day(_) => Start::Day(day),
                Start::At(at) => Start::At(day.and_time(at.time())),
            },
            length: self.length,
        }
    }

    /// The same moment as another zone's clock reads it. All-day slots name days, not moments.
    pub fn between(self, from: Tz, to: Tz) -> Self {
        match self.start {
            Start::At(at) if from != to => Self {
                start: Start::At(local(to, instant(from, at))),
                length: self.length,
            },
            _ => self,
        }
    }
}

pub(crate) fn parse_day(value: &str) -> Result<NaiveDate, StoreError> {
    NaiveDate::parse_from_str(value, DAY_FORMAT)
        .ok()
        .filter(|day| value.len() == 10 && (1900..=9999).contains(&day.year()))
        .ok_or_else(|| invalid("A schedule day is YYYY-MM-DD"))
}

pub(crate) fn format_day(day: NaiveDate) -> String {
    day.format(DAY_FORMAT).to_string()
}

/// The ends of the calendar. Every day between them is written in ten characters, so text
/// order is day order.
pub(crate) const FIRST_DAY: NaiveDate = NaiveDate::from_ymd_opt(1, 1, 1).unwrap();
pub(crate) const LAST_DAY: NaiveDate = NaiveDate::from_ymd_opt(9999, 12, 31).unwrap();

/// Day arithmetic that stops at the ends of the calendar.
pub(crate) fn add_days(day: NaiveDate, days: i64) -> NaiveDate {
    let amount = Days::new(days.unsigned_abs());
    if days >= 0 {
        day.checked_add_days(amount)
            .map_or(LAST_DAY, |day| day.min(LAST_DAY))
    } else {
        day.checked_sub_days(amount)
            .map_or(FIRST_DAY, |day| day.max(FIRST_DAY))
    }
}

pub(crate) fn parse_zone(value: &str) -> Result<Tz, StoreError> {
    Tz::from_str(value.trim()).map_err(|_| invalid("The time zone is not an IANA zone name"))
}

/// The zone a caller names, or the clock of the computer this Core runs on.
pub(crate) fn reader_zone(zone: Option<&str>) -> Result<Tz, StoreError> {
    zone.map_or_else(|| Ok(machine_zone()), parse_zone)
}

/// The clock of the computer this Core runs on.
pub(crate) fn machine_zone() -> Tz {
    iana_time_zone::get_timezone()
        .ok()
        .and_then(|name| Tz::from_str(&name).ok())
        .unwrap_or(Tz::UTC)
}

/// A repeated local hour means its first pass; a skipped one moves forward by the gap.
pub(crate) fn instant(zone: Tz, at: NaiveDateTime) -> DateTime<Utc> {
    match zone.from_local_datetime(&at) {
        LocalResult::Single(value) => value.with_timezone(&Utc),
        LocalResult::Ambiguous(first, second) => first.min(second).with_timezone(&Utc),
        LocalResult::None => {
            // The offset in force before the gap places the clock right after it.
            let before = zone
                .offset_from_utc_datetime(&(at - Duration::hours(26)))
                .fix();
            DateTime::<Utc>::from_naive_utc_and_offset(
                at - Duration::seconds(i64::from(before.local_minus_utc())),
                Utc,
            )
        }
    }
}

pub(crate) fn local(zone: Tz, at: DateTime<Utc>) -> NaiveDateTime {
    let value = at.with_timezone(&zone).naive_local();
    value.with_nanosecond(0).unwrap_or(value)
}

pub(crate) fn whole_minute(at: NaiveDateTime) -> NaiveDateTime {
    at.with_nanosecond(0)
        .and_then(|at| at.with_second(0))
        .unwrap_or(at)
}

pub(crate) fn format_instant(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}
