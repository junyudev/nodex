//! Repeat rules. A rule's slot is always its own first occurrence, and every occurrence is
//! found by arithmetic from there, so month ends never drift and old rules cost nothing.
use chrono::{Datelike, NaiveDate};
use nodex_core_contracts::schedule::{ScheduleFrequency, ScheduleRepeat, ScheduleRule};

use super::invalid;
use super::time::{Slot, add_days, format_day, parse_day};
use crate::infrastructure::sqlite::StoreError;

const MAX_INTERVAL: u32 = 999;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Repeat {
    pub frequency: ScheduleFrequency,
    pub interval: u32,
    /// Weekly only, sorted; 0 is Sunday.
    pub weekdays: Vec<u8>,
    pub until: Option<NaiveDate>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Rule {
    pub slot: Slot,
    pub repeat: Repeat,
}

pub(crate) fn weekday(day: NaiveDate) -> u8 {
    day.weekday().num_days_from_sunday() as u8
}

pub(crate) fn monday(day: NaiveDate) -> NaiveDate {
    add_days(day, -i64::from(day.weekday().num_days_from_monday()))
}

impl Repeat {
    pub fn from_contract(repeat: &ScheduleRepeat) -> Result<Self, StoreError> {
        if repeat.interval == 0 || repeat.interval > MAX_INTERVAL {
            return Err(invalid("A repeat interval is from 1 to 999"));
        }
        let mut weekdays = repeat.weekdays.clone();
        weekdays.sort_unstable();
        weekdays.dedup();
        if weekdays.last().is_some_and(|day| *day > 6) {
            return Err(invalid(
                "Repeat weekdays are from 0, Sunday, to 6, Saturday",
            ));
        }
        if repeat.frequency != ScheduleFrequency::Weekly {
            weekdays.clear();
        }
        Ok(Self {
            frequency: repeat.frequency,
            interval: repeat.interval,
            weekdays,
            until: repeat.until.as_deref().map(parse_day).transpose()?,
        })
    }

    pub fn contract(&self) -> ScheduleRepeat {
        ScheduleRepeat {
            frequency: self.frequency,
            interval: self.interval,
            weekdays: self.weekdays.clone(),
            until: self.until.map(format_day),
        }
    }
}

impl Rule {
    /// Starts on the first matching day at or after the slot. `None` when the repeat ends first.
    pub fn starting(slot: Slot, mut repeat: Repeat) -> Option<Self> {
        if repeat.frequency == ScheduleFrequency::Weekly && repeat.weekdays.is_empty() {
            repeat.weekdays = vec![weekday(slot.day())];
        }
        let mut rule = Self { slot, repeat };
        if rule.repeat.frequency == ScheduleFrequency::Weekly {
            let first = (0..7)
                .map(|offset| add_days(slot.day(), offset))
                .find(|day| rule.repeat.weekdays.contains(&weekday(*day)))?;
            rule.slot = slot.on_day(first);
        }
        rule.repeat
            .until
            .is_none_or(|until| rule.slot.day() <= until)
            .then_some(rule)
    }

    pub fn from_contract(rule: &ScheduleRule) -> Result<Self, StoreError> {
        Self::starting(
            Slot::from_contract(&rule.slot)?,
            Repeat::from_contract(&rule.repeat)?,
        )
        .ok_or_else(|| invalid("The repeat ends before it starts"))
    }

    pub fn contract(&self) -> ScheduleRule {
        ScheduleRule {
            slot: self.slot.contract(),
            repeat: self.repeat.contract(),
        }
    }

    /// The repeat as an iCalendar `RRULE` value. A month without the start's day uses its last
    /// one, which the standard writes as the latest of several candidate days.
    pub fn rrule(&self) -> String {
        let (name, by_day) = match self.repeat.frequency {
            ScheduleFrequency::Daily => ("DAILY", None),
            ScheduleFrequency::Weekly => (
                "WEEKLY",
                Some(format!(
                    "BYDAY={}",
                    self.repeat
                        .weekdays
                        .iter()
                        .map(|day| ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][usize::from(*day)])
                        .collect::<Vec<_>>()
                        .join(",")
                )),
            ),
            ScheduleFrequency::Monthly => ("MONTHLY", self.last_days(false)),
            ScheduleFrequency::Yearly => ("YEARLY", self.last_days(true)),
        };
        let mut parts = vec![format!("FREQ={name}")];
        if self.repeat.interval > 1 {
            parts.push(format!("INTERVAL={}", self.repeat.interval));
        }
        parts.extend(by_day);
        parts.extend(
            self.repeat
                .until
                .map(|until| format!("UNTIL={}", until.format("%Y%m%d"))),
        );
        parts.join(";")
    }

    fn last_days(&self, yearly: bool) -> Option<String> {
        let first = self.first_day();
        let clamped = if yearly {
            first.month() == 2 && first.day() == 29
        } else {
            first.day() > 28
        };
        clamped.then(|| {
            let days = (28..=first.day())
                .map(|day| day.to_string())
                .collect::<Vec<_>>()
                .join(",");
            let month = if yearly { "BYMONTH=2;" } else { "" };
            format!("{month}BYMONTHDAY={days};BYSETPOS=-1")
        })
    }

    pub fn first_day(&self) -> NaiveDate {
        self.slot.day()
    }

    /// The same rule ending no later than `day`. `None` when nothing is left.
    pub fn until(mut self, day: NaiveDate) -> Option<Self> {
        let until = self.repeat.until.map_or(day, |until| until.min(day));
        self.repeat.until = Some(until);
        (self.first_day() <= until).then_some(self)
    }

    pub fn includes(&self, day: NaiveDate) -> bool {
        self.next(day) == Some(day)
    }

    /// The first occurrence day at or after `from`.
    pub fn next(&self, from: NaiveDate) -> Option<NaiveDate> {
        let from = from.max(self.first_day());
        let day = if self.repeat.frequency == ScheduleFrequency::Weekly {
            self.week_scan(from, 1)
        } else {
            let index = self
                .index_at(add_days(from, -1))
                .map_or(0, |index| index + 1);
            self.nth(index)
        }?;
        self.repeat
            .until
            .is_none_or(|until| day <= until)
            .then_some(day)
    }

    /// The last occurrence day at or before `from`.
    pub fn previous(&self, from: NaiveDate) -> Option<NaiveDate> {
        let from = self.repeat.until.map_or(from, |until| from.min(until));
        if from < self.first_day() {
            return None;
        }
        if self.repeat.frequency == ScheduleFrequency::Weekly {
            self.week_scan(from, -1)
        } else {
            self.index_at(from).and_then(|index| self.nth(index))
        }
    }

    /// The day this rule makes in place of `day`, which `old` made, once the occurrence of
    /// `old` on `anchor` became this rule's occurrence on `moved`.
    pub fn counterpart(
        &self,
        old: &Rule,
        anchor: NaiveDate,
        moved: NaiveDate,
        day: NaiveDate,
    ) -> Option<NaiveDate> {
        let shift = (moved - anchor).num_days();
        match self.repeat.frequency {
            ScheduleFrequency::Weekly if weekday(day) != weekday(anchor) => Some(day),
            ScheduleFrequency::Weekly | ScheduleFrequency::Daily => Some(add_days(day, shift)),
            ScheduleFrequency::Monthly | ScheduleFrequency::Yearly => {
                let offset = old.index_at(day)? - old.index_at(anchor)?;
                self.nth(self.index_at(moved)? + offset)
            }
        }
    }

    fn week_scan(&self, from: NaiveDate, step: i64) -> Option<NaiveDate> {
        let origin = monday(self.first_day());
        let interval = i64::from(self.repeat.interval) * 7;
        let mut day = from;
        // One aligned week, reached in one jump, always holds a matching weekday; the first
        // week may not, because the rule can start in its middle.
        for _ in 0..24 {
            let into = (monday(day) - origin).num_days().rem_euclid(interval);
            if into != 0 {
                day = if step > 0 {
                    add_days(monday(day), interval - into)
                } else {
                    add_days(monday(day), 6 - into)
                };
            }
            if day < self.first_day() {
                return None;
            }
            if self.repeat.weekdays.contains(&weekday(day)) {
                return Some(day);
            }
            day = add_days(day, step);
        }
        None
    }

    fn months(&self) -> i64 {
        let interval = i64::from(self.repeat.interval);
        if self.repeat.frequency == ScheduleFrequency::Yearly {
            interval * 12
        } else {
            interval
        }
    }

    fn nth(&self, index: i64) -> Option<NaiveDate> {
        if index < 0 {
            return None;
        }
        let first = self.first_day();
        if self.repeat.frequency == ScheduleFrequency::Daily {
            return Some(add_days(first, index * i64::from(self.repeat.interval)));
        }
        let month =
            i64::from(first.year()) * 12 + i64::from(first.month0()) + index * self.months();
        let year = i32::try_from(month.div_euclid(12)).ok()?;
        let start = NaiveDate::from_ymd_opt(year, month.rem_euclid(12) as u32 + 1, 1)?;
        start.with_day(first.day().min(u32::from(start.num_days_in_month())))
    }

    /// The index of the last occurrence at or before `day`, ignoring the end of the rule.
    fn index_at(&self, day: NaiveDate) -> Option<i64> {
        let first = self.first_day();
        if day < first {
            return None;
        }
        if self.repeat.frequency == ScheduleFrequency::Daily {
            return Some((day - first).num_days() / i64::from(self.repeat.interval));
        }
        let months = i64::from(day.year() - first.year()) * 12 + i64::from(day.month0())
            - i64::from(first.month0());
        let index = months / self.months();
        if self.nth(index)? <= day {
            Some(index)
        } else {
            index.checked_sub(1).filter(|index| *index >= 0)
        }
    }
}
