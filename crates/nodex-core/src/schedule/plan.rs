//! One Page's schedule in memory and every change a person can make to it.
//!
//! Rules make occurrences and name them by the day the rule puts them on. A record replaces
//! what a rule makes under the same key, and a record under any other key is an occurrence of
//! its own. So a one-off, a split, a moved, a finished and a skipped occurrence are one thing,
//! and a finished one keeps its time when the rules change later. A suggested time is a record
//! too, but no part of the plan reads it until a person accepts it.
use std::collections::BTreeMap;

use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, Utc};
use chrono_tz::Tz;
use nodex_core_contracts::schedule::{
    PageOccurrenceRecord, PageScheduleChange, PageScheduleSettings, ScheduleOccurrence,
    ScheduleProposal, ScheduleScope,
};

use super::invalid;
use super::rule::{Repeat, Rule, monday, weekday};
use super::time::{
    Slot, add_days, format_day, instant, local, machine_zone, parse_day, parse_zone,
};
use crate::infrastructure::sqlite::StoreError;

const MAX_RECORDS: usize = 10_000;
const MAX_REMINDERS: usize = 10;
const MAX_REMINDER_MINUTES: u32 = 365 * 24 * 60;
const MAX_PROPOSED: usize = 20;
const MAX_NOTE: usize = 1_000;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum Record {
    Open(Slot),
    Done {
        slot: Slot,
        settled_at: String,
    },
    Skipped,
    Proposed {
        slot: Slot,
        proposal: ScheduleProposal,
    },
}

impl Record {
    pub fn slot(&self) -> Option<Slot> {
        match self {
            Self::Open(slot) | Self::Done { slot, .. } | Self::Proposed { slot, .. } => Some(*slot),
            Self::Skipped => None,
        }
    }

    pub fn from_contract(record: &PageOccurrenceRecord) -> Result<Self, StoreError> {
        Ok(match record {
            PageOccurrenceRecord::Open { slot } => Self::Open(Slot::from_contract(slot)?),
            PageOccurrenceRecord::Done { slot, settled_at } => Self::Done {
                slot: Slot::from_contract(slot)?,
                settled_at: settled_at.clone(),
            },
            PageOccurrenceRecord::Skipped => Self::Skipped,
            PageOccurrenceRecord::Proposed { slot, proposal } => Self::Proposed {
                slot: Slot::from_contract(slot)?,
                proposal: proposal.clone(),
            },
        })
    }

    pub fn contract(&self) -> PageOccurrenceRecord {
        match self {
            Self::Open(slot) => PageOccurrenceRecord::Open {
                slot: slot.contract(),
            },
            Self::Done { slot, settled_at } => PageOccurrenceRecord::Done {
                slot: slot.contract(),
                settled_at: settled_at.clone(),
            },
            Self::Skipped => PageOccurrenceRecord::Skipped,
            Self::Proposed { slot, proposal } => PageOccurrenceRecord::Proposed {
                slot: slot.contract(),
                proposal: proposal.clone(),
            },
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Occurrence {
    pub key: String,
    pub slot: Slot,
    pub done: bool,
    pub repeating: bool,
    pub proposal: Option<ScheduleProposal>,
}

impl Occurrence {
    pub fn contract(&self, from: Tz, to: Tz) -> ScheduleOccurrence {
        ScheduleOccurrence {
            key: self.key.clone(),
            slot: self.slot.between(from, to).contract(),
            done: self.done,
            repeating: self.repeating,
            proposal: self.proposal.clone(),
        }
    }
}

/// `zone` is `None` when timed occurrences follow the reader's clock.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) struct Schedule {
    pub zone: Option<Tz>,
    pub reminders: Vec<u32>,
    pub rules: Vec<Rule>,
    pub records: BTreeMap<String, Record>,
}

/// What a change needs to know about the Page and the person making it.
pub(crate) struct Moment<'a> {
    pub now: DateTime<Utc>,
    /// The zone slots in the change are written in.
    pub reader: Tz,
    /// Several people read this Library, so new timed plans name their zone.
    pub shared: bool,
    pub page_done: bool,
    pub has_status: bool,
    /// The chat whose Agent makes the change.
    pub session: Option<&'a str>,
    pub mint: &'a mut dyn FnMut() -> String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum PageEffect {
    Complete,
    Reopen,
}

#[derive(Debug, Default)]
pub(crate) struct Applied {
    pub key: Option<String>,
    pub page: Option<PageEffect>,
}

impl Schedule {
    /// The zone this schedule's own clock runs in for a reader in `reader`.
    pub fn clock(&self, reader: Tz) -> Tz {
        self.zone.unwrap_or(reader)
    }

    pub fn is_empty(&self) -> bool {
        self.rules.is_empty() && self.records.is_empty()
    }

    pub fn repeats(&self) -> bool {
        !self.rules.is_empty()
    }

    pub fn from_settings(settings: &PageScheduleSettings) -> Result<Self, StoreError> {
        Ok(Self {
            zone: settings.zone.as_deref().map(parse_zone).transpose()?,
            reminders: normalize_reminders(&settings.reminders)?,
            rules: settings
                .rules
                .iter()
                .map(Rule::from_contract)
                .collect::<Result<_, _>>()?,
            records: BTreeMap::new(),
        })
    }

    pub fn settings(&self) -> PageScheduleSettings {
        PageScheduleSettings {
            zone: self.zone.map(|zone| zone.name().to_owned()),
            reminders: self.reminders.clone(),
            rules: self.rules.iter().map(Rule::contract).collect(),
        }
    }

    /// The first and last days anything falls on. The last is open while a rule has no end.
    pub fn bounds(&self) -> Option<(NaiveDate, Option<NaiveDate>)> {
        let slots = self.records.values().filter_map(Record::slot);
        let first = slots
            .clone()
            .map(Slot::day)
            .chain(self.rules.iter().map(Rule::first_day))
            .min()?;
        let endless = self.rules.iter().any(|rule| rule.repeat.until.is_none());
        let last = slots
            .map(Slot::last_day)
            .chain(self.rules.iter().filter_map(|rule| {
                rule.repeat
                    .until
                    .map(|until| add_days(until, rule.slot.extra_days()))
            }))
            .max();
        Some((first, if endless { None } else { last }))
    }

    /// Occurrences that touch any day from `first` to `last`, in time order. A closed Page
    /// keeps what happened and stops repeating.
    pub fn between(&self, first: NaiveDate, last: NaiveDate, closed: bool) -> Vec<Occurrence> {
        let mut found = self
            .records
            .iter()
            .filter_map(|(key, record)| self.recorded(key, record))
            .filter(|item| item.slot.day() <= last && item.slot.last_day() >= first)
            .collect::<Vec<_>>();
        if !closed {
            for rule in &self.rules {
                let mut from = add_days(first, -rule.slot.extra_days());
                while let Some(day) = rule.next(from).filter(|day| *day <= last) {
                    let key = format_day(day);
                    if !self.records.contains_key(&key) {
                        found.push(made(rule, day, key));
                    }
                    from = add_days(day, 1);
                }
            }
        }
        found.sort_by(|a, b| (a.slot.begins(), &a.key).cmp(&(b.slot.begins(), &b.key)));
        found
    }

    /// Times someone suggested that a person can still accept: one that has passed lapses.
    pub fn proposed(&self, now: NaiveDateTime) -> impl Iterator<Item = Occurrence> {
        self.records
            .iter()
            .filter_map(|(key, record)| suggested(key, record))
            .filter(move |item| item.slot.ends() > now)
    }

    /// The occurrence a person means when they say when the Page is: the first open one that
    /// has not ended, else the latest open one, else the latest one.
    pub fn current(&self, now: NaiveDateTime, closed: bool) -> Option<Occurrence> {
        self.next_open(now, closed)
            .or_else(|| self.last_open(now, closed))
            .or_else(|| {
                self.records
                    .iter()
                    .filter_map(|(key, record)| self.recorded(key, record))
                    .max_by_key(|item| item.slot.begins())
            })
    }

    fn next_open(&self, now: NaiveDateTime, closed: bool) -> Option<Occurrence> {
        let recorded = self
            .records
            .iter()
            .filter_map(|(key, record)| self.recorded(key, record))
            .filter(|item| !item.done && item.slot.ends() > now);
        let generated = self
            .rules
            .iter()
            .filter(|_| !closed)
            .filter_map(|rule| self.next_made(rule, now));
        recorded
            .chain(generated)
            .min_by_key(|item| item.slot.begins())
    }

    fn next_made(&self, rule: &Rule, now: NaiveDateTime) -> Option<Occurrence> {
        let mut from = add_days(now.date(), -rule.slot.extra_days() - 1);
        loop {
            let day = rule.next(from)?;
            let key = format_day(day);
            if !self.records.contains_key(&key) && rule.slot.on_day(day).ends() > now {
                return Some(made(rule, day, key));
            }
            from = add_days(day, 1);
        }
    }

    fn last_open(&self, now: NaiveDateTime, closed: bool) -> Option<Occurrence> {
        let recorded = self
            .records
            .iter()
            .filter_map(|(key, record)| self.recorded(key, record))
            .filter(|item| !item.done);
        let generated = self.rules.iter().filter(|_| !closed).filter_map(|rule| {
            let mut from = now.date();
            loop {
                let day = rule.previous(from)?;
                let key = format_day(day);
                if !self.records.contains_key(&key) {
                    return Some(made(rule, day, key));
                }
                from = add_days(day, -1);
            }
        });
        recorded
            .chain(generated)
            .max_by_key(|item| item.slot.begins())
    }

    /// The next few open occurrences from the current one on.
    pub fn upcoming(&self, now: NaiveDateTime, limit: usize) -> Vec<Occurrence> {
        let mut found = Vec::new();
        for rule in &self.rules {
            let mut from = add_days(now.date(), -rule.slot.extra_days() - 1);
            let mut taken = 0;
            while taken < limit {
                let Some(day) = rule.next(from) else { break };
                let key = format_day(day);
                if !self.records.contains_key(&key) && rule.slot.on_day(day).ends() > now {
                    found.push(made(rule, day, key));
                    taken += 1;
                }
                from = add_days(day, 1);
            }
        }
        found.extend(
            self.records
                .iter()
                .filter_map(|(key, record)| self.recorded(key, record))
                .filter(|item| !item.done && item.slot.ends() > now && item.repeating),
        );
        found.sort_by_key(|item| item.slot.begins());
        found.truncate(limit);
        found
    }

    /// Every occurrence a person placed by hand.
    pub fn placed(&self) -> Vec<Occurrence> {
        let mut found = self
            .records
            .iter()
            .filter_map(|(key, record)| self.recorded(key, record))
            .filter(|item| !item.repeating)
            .collect::<Vec<_>>();
        found.sort_by_key(|item| item.slot.begins());
        found
    }

    pub fn done_count(&self) -> usize {
        self.records
            .values()
            .filter(|record| matches!(record, Record::Done { .. }))
            .count()
    }

    pub fn find(&self, key: &str) -> Option<Occurrence> {
        if let Some(record) = self.records.get(key) {
            return self
                .recorded(key, record)
                .or_else(|| suggested(key, record));
        }
        let day = parse_day(key).ok()?;
        self.rule_at(day)
            .map(|index| made(&self.rules[index], day, key.to_owned()))
    }

    /// An occurrence of the plan itself; what is only suggested is not one.
    fn recorded(&self, key: &str, record: &Record) -> Option<Occurrence> {
        if matches!(record, Record::Proposed { .. }) {
            return None;
        }
        Some(Occurrence {
            key: key.to_owned(),
            slot: record.slot()?,
            done: matches!(record, Record::Done { .. }),
            repeating: self.rule_of(key).is_some(),
            proposal: None,
        })
    }

    fn rule_at(&self, day: NaiveDate) -> Option<usize> {
        self.rules.iter().position(|rule| rule.includes(day))
    }

    fn rule_of(&self, key: &str) -> Option<(usize, NaiveDate)> {
        let day = parse_day(key).ok()?;
        self.rule_at(day).map(|index| (index, day))
    }

    /// Apply one change. The caller turns a returned Page effect into a Status.
    pub fn apply(
        &mut self,
        change: &PageScheduleChange,
        moment: &mut Moment<'_>,
    ) -> Result<Applied, StoreError> {
        let mut applied = Applied::default();
        match change {
            PageScheduleChange::Set { slot, repeat } => {
                let slot = self.incoming(slot, moment)?;
                self.forget_proposals();
                let key = self.set(slot, moment)?;
                applied.key = Some(match repeat {
                    Some(repeat) => self.repeat_from(&key, Repeat::from_contract(repeat)?)?,
                    None => key,
                });
            }
            PageScheduleChange::AddOccurrence { slot } => {
                let slot = self.incoming(slot, moment)?;
                applied.key = Some(self.add(slot, moment));
            }
            PageScheduleChange::MoveOccurrence { key, slot, scope } => {
                let key = &self.accept(key)?;
                let slot = self.incoming(slot, moment)?;
                applied.key = Some(match (scope, self.rule_of(key)) {
                    (ScheduleScope::Following, Some((index, day))) => {
                        self.move_following(index, day, slot)
                    }
                    _ => {
                        self.place(key, slot);
                        key.clone()
                    }
                });
            }
            PageScheduleChange::RemoveOccurrence { key, scope } => {
                self.require(key)?;
                match (scope, self.rule_of(key)) {
                    (ScheduleScope::Following, Some((index, day))) => {
                        self.end_before(index, day);
                        self.settle_orphans(moment);
                    }
                    (ScheduleScope::One, Some(_)) => {
                        self.records.insert(key.clone(), Record::Skipped);
                    }
                    (_, None) => {
                        self.records.remove(key);
                    }
                }
            }
            PageScheduleChange::SetOccurrenceDone { key, done } => {
                let key = &self.accept(key)?;
                let item = self.require(key)?;
                applied.page = if *done {
                    self.finish(item, moment)
                } else {
                    self.reopen(item, moment)
                };
                applied.key = Some(key.clone());
            }
            PageScheduleChange::SetRepeat { key, repeat } => {
                let key = &self.accept(key)?;
                applied.key = Some(match repeat {
                    Some(repeat) => {
                        let repeat = Repeat::from_contract(repeat)?;
                        let key = self.repeat_from(key, repeat)?;
                        self.settle_orphans(moment);
                        key
                    }
                    None => self.stop_repeating(key, moment)?,
                });
            }
            PageScheduleChange::SetZone { zone } => {
                self.zone = zone.as_deref().map(parse_zone).transpose()?;
            }
            PageScheduleChange::SetReminders { reminders } => {
                self.reminders = normalize_reminders(reminders)?;
            }
            PageScheduleChange::Propose { slots, note } => self.propose(slots, note, moment)?,
            PageScheduleChange::AcceptProposal { key } => {
                applied.key = Some(self.accept(key)?);
            }
            PageScheduleChange::Clear => {
                *self = Self::default();
            }
        }
        if self.records.len() > MAX_RECORDS {
            return Err(invalid("A Page keeps at most 10,000 occurrences"));
        }
        Ok(applied)
    }

    /// A slot in this schedule's own clock. The first timed plan in a shared Library takes
    /// the zone of the person who makes it.
    fn incoming(
        &mut self,
        slot: &nodex_core_contracts::schedule::ScheduleSlot,
        moment: &Moment<'_>,
    ) -> Result<Slot, StoreError> {
        let slot = Slot::from_contract(slot)?;
        if self.is_empty() && self.zone.is_none() && moment.shared && !slot.is_all_day() {
            self.zone = Some(moment.reader);
        }
        Ok(slot.between(moment.reader, self.clock(moment.reader)))
    }

    fn require(&self, key: &str) -> Result<Occurrence, StoreError> {
        self.find(key)
            .ok_or_else(|| super::not_found("This occurrence is no longer on the Page's schedule"))
    }

    fn forget_proposals(&mut self) {
        self.records
            .retain(|_, record| !matches!(record, Record::Proposed { .. }));
    }

    fn propose(
        &mut self,
        slots: &[nodex_core_contracts::schedule::ScheduleSlot],
        note: &Option<String>,
        moment: &mut Moment<'_>,
    ) -> Result<(), StoreError> {
        if slots.is_empty() || slots.len() > MAX_PROPOSED {
            return Err(invalid("Suggest from 1 to 20 times for a Page"));
        }
        if moment.page_done {
            return Err(invalid("This Page is finished, so it needs no time"));
        }
        let note = note
            .as_deref()
            .map(str::trim)
            .filter(|note| !note.is_empty())
            .map(|note| note.chars().take(MAX_NOTE).collect::<String>());
        let slots = slots
            .iter()
            .map(|slot| self.incoming(slot, moment))
            .collect::<Result<Vec<_>, _>>()?;
        let now = local(self.clock(moment.reader), moment.now);
        if slots.iter().any(|slot| slot.ends() <= now) {
            return Err(invalid("Suggest a time that has not passed yet"));
        }
        self.forget_proposals();
        let mut replaces = match self
            .placed()
            .into_iter()
            .filter(|item| !item.done)
            .collect::<Vec<_>>()
            .as_slice()
        {
            [only] if !self.repeats() => Some(only.key.clone()),
            _ => None,
        };
        for slot in slots {
            let proposal = ScheduleProposal {
                note: note.clone(),
                session_id: moment.session.map(str::to_owned),
                replaces: replaces.take(),
            };
            self.records
                .insert((moment.mint)(), Record::Proposed { slot, proposal });
        }
        Ok(())
    }

    /// Make a suggested time part of the plan. Returns the key of the occurrence it became,
    /// which is `key` itself when nothing was only suggested.
    fn accept(&mut self, key: &str) -> Result<String, StoreError> {
        let Some(Record::Proposed { slot, proposal }) = self.records.get(key).cloned() else {
            return self.require(key).map(|item| item.key);
        };
        self.records.remove(key);
        // An occurrence keeps its key when it moves.
        let key = proposal
            .replaces
            .filter(|key| !self.repeats() && matches!(self.records.get(key), Some(Record::Open(_))))
            .unwrap_or_else(|| key.to_owned());
        self.records.insert(key.clone(), Record::Open(slot));
        Ok(key)
    }

    fn add(&mut self, slot: Slot, moment: &mut Moment<'_>) -> String {
        let key = (moment.mint)();
        self.records.insert(key.clone(), Record::Open(slot));
        key
    }

    fn set(&mut self, slot: Slot, moment: &mut Moment<'_>) -> Result<String, StoreError> {
        if self.repeats() {
            return Err(invalid(
                "This Page repeats. Move or skip one occurrence by its key, or clear the schedule first",
            ));
        }
        let open = self
            .placed()
            .into_iter()
            .filter(|item| !item.done)
            .collect::<Vec<_>>();
        match open.as_slice() {
            [] => Ok(self.add(slot, moment)),
            [only] => {
                self.place(&only.key, slot);
                Ok(only.key.clone())
            }
            _ => Err(invalid(
                "This Page has several open occurrences. Move one by its key, or add another",
            )),
        }
    }

    /// Record a new time under the same key. An occurrence back in its rule's place needs no
    /// record.
    fn place(&mut self, key: &str, slot: Slot) {
        let made = self
            .rule_of(key)
            .map(|(index, day)| self.rules[index].slot.on_day(day));
        match self.records.get_mut(key) {
            Some(Record::Done { slot: placed, .. }) => *placed = slot,
            _ if made == Some(slot) => {
                self.records.remove(key);
            }
            _ => {
                self.records.insert(key.to_owned(), Record::Open(slot));
            }
        }
    }

    fn finish(&mut self, item: Occurrence, moment: &Moment<'_>) -> Option<PageEffect> {
        if item.done || moment.page_done {
            return None;
        }
        let others = self.repeats()
            || self
                .records
                .iter()
                .any(|(key, record)| *key != item.key && matches!(record, Record::Open(_)));
        if !others && moment.has_status {
            return Some(PageEffect::Complete);
        }
        self.records.insert(
            item.key,
            Record::Done {
                slot: item.slot,
                settled_at: super::time::format_instant(moment.now),
            },
        );
        None
    }

    fn reopen(&mut self, item: Occurrence, moment: &Moment<'_>) -> Option<PageEffect> {
        if item.done {
            self.records
                .insert(item.key.clone(), Record::Open(item.slot));
            self.place(&item.key, item.slot);
        }
        moment.page_done.then_some(PageEffect::Reopen)
    }

    /// End the rule before `day` and drop the rules after it. Returns the end those rules had.
    fn end_before(&mut self, index: usize, day: NaiveDate) -> Option<NaiveDate> {
        let end = self.rules.last().and_then(|rule| rule.repeat.until);
        let tail = self.rules.split_off(index);
        self.rules.extend(
            tail.into_iter()
                .next()
                .and_then(|rule| rule.until(add_days(day, -1))),
        );
        end
    }

    /// Records under days no rule makes any more. Finished ones are history; the rest were
    /// changes to a plan that is gone.
    fn settle_orphans(&mut self, moment: &mut Moment<'_>) {
        let orphans = self
            .records
            .keys()
            .filter(|key| parse_day(key).is_ok() && self.rule_of(key).is_none())
            .cloned()
            .collect::<Vec<_>>();
        for key in orphans {
            if let Some(record @ Record::Done { .. }) = self.records.remove(&key) {
                self.records.insert((moment.mint)(), record);
            }
        }
    }

    fn move_following(&mut self, index: usize, day: NaiveDate, slot: Slot) -> String {
        let old = self.rules[index].clone();
        let moved = slot.day();
        let shift = (moved - day).num_days();
        let mut repeat = old.repeat.clone();
        let mut from = moved;
        if !repeat.weekdays.is_empty() {
            repeat.weekdays.retain(|value| *value != weekday(day));
            repeat.weekdays.push(weekday(moved));
            repeat.weekdays.sort_unstable();
            repeat.weekdays.dedup();
            // The other weekdays between the old place and a later new one stay where they are,
            // unless skipping weeks would then leave the new place out.
            if (1..7).contains(&shift)
                && (repeat.interval == 1 || monday(add_days(day, 1)) == monday(moved))
            {
                from = add_days(day, 1);
            }
        }
        repeat.until = self.end_before(index, day.min(moved));
        if let Some(until) = &mut repeat.until {
            *until = (*until).max(moved);
        }
        let Some(rule) = Rule::starting(slot.on_day(from), repeat) else {
            unreachable!("the rule ends at or after the moved occurrence");
        };

        let later = self
            .records
            .keys()
            .filter(|key| parse_day(key).is_ok_and(|value| value >= day))
            .cloned()
            .collect::<Vec<_>>();
        let records = later
            .into_iter()
            .filter_map(|key| self.records.remove(&key).map(|record| (key, record)))
            .collect::<Vec<_>>();
        self.rules.push(rule.clone());
        for (key, record) in records {
            let value = parse_day(&key).expect("filtered to days");
            if value == day {
                if let Record::Done { settled_at, .. } = record {
                    self.records
                        .insert(format_day(moved), Record::Done { slot, settled_at });
                }
                continue;
            }
            let target = old
                .includes(value)
                .then(|| rule.counterpart(&old, day, moved, value))
                .flatten()
                .map_or(key, format_day);
            self.records.entry(target).or_insert(record);
        }
        format_day(moved)
    }

    /// Repeat from the occurrence on. Returns the key of the first one the new rule makes.
    fn repeat_from(&mut self, key: &str, repeat: Repeat) -> Result<String, StoreError> {
        let item = self.require(key)?;
        let rule = Rule::starting(item.slot, repeat)
            .ok_or_else(|| invalid("The repeat ends before it starts"))?;
        let first = format_day(rule.first_day());
        if let Some((index, day)) = self.rule_of(key) {
            self.end_before(index, day.min(rule.first_day()));
        } else if self.repeats() {
            return Err(invalid(
                "This occurrence is not part of the repeat. Choose one the repeat makes",
            ));
        }
        if let Some(record) = self.records.remove(key)
            && matches!(record, Record::Done { .. })
        {
            self.records.insert(first.clone(), record);
        }
        self.rules.push(rule);
        Ok(first)
    }

    /// Keep this occurrence and what was finished; everything the repeat would make goes.
    fn stop_repeating(&mut self, key: &str, moment: &mut Moment<'_>) -> Result<String, StoreError> {
        let item = self.require(key)?;
        if !self.repeats() {
            return Ok(item.key);
        }
        self.rules.clear();
        let kept = (moment.mint)();
        let record = self.records.remove(key).unwrap_or(Record::Open(item.slot));
        self.records.insert(kept.clone(), record);
        self.settle_orphans(moment);
        Ok(kept)
    }

    /// The part of the plan a copy of the Page takes: everything still open.
    pub fn for_copy(&self, now: NaiveDateTime, mint: &mut dyn FnMut() -> String) -> Self {
        let mut copy = self.clone();
        copy.records = self
            .records
            .iter()
            .filter(|(key, record)| match record {
                Record::Open(_) => true,
                Record::Done { .. } | Record::Proposed { .. } => false,
                Record::Skipped => parse_day(key).is_ok_and(|day| day >= now.date()),
            })
            .map(|(key, record)| {
                if self.rule_of(key).is_some() {
                    (key.clone(), record.clone())
                } else {
                    (mint(), record.clone())
                }
            })
            .collect();
        copy.rules = self
            .rules
            .iter()
            .filter_map(|rule| {
                let next = rule.next(now.date())?;
                Some(Rule {
                    slot: rule.slot.on_day(next),
                    repeat: rule.repeat.clone(),
                })
            })
            .collect();
        copy
    }

    /// When a reminder for this occurrence is due. An all-day occurrence starts at 09:00.
    pub fn reminder_due(slot: Slot, minutes: u32, clock: Tz) -> DateTime<Utc> {
        let begins = if slot.is_all_day() {
            slot.begins() + Duration::hours(9)
        } else {
            slot.begins()
        };
        instant(clock, begins) - Duration::minutes(i64::from(minutes))
    }

    /// Whether the time planned for the Page is still to come. An all-day occurrence starts at
    /// 09:00, as it does for reminders.
    pub fn is_ahead(&self, now: DateTime<Utc>) -> bool {
        let clock = self.clock(machine_zone());
        self.current(super::time::local(clock, now), false)
            .is_some_and(|item| !item.done && Self::reminder_due(item.slot, 0, clock) > now)
    }

    /// The value the built-in schedule field shows, filters and sorts by. Times that follow the
    /// reader's clock have no offset; pinned ones are instants.
    pub fn field_value(&self, now: DateTime<Utc>, closed: bool) -> Option<String> {
        let clock = self.clock(machine_zone());
        let item = self.current(super::time::local(clock, now), closed)?;
        Some(slot_value(item.slot, self.zone))
    }
}

pub(crate) fn slot_value(slot: Slot, zone: Option<Tz>) -> String {
    if slot.is_all_day() {
        let first = format_day(slot.day());
        return if slot.length == 1 {
            first
        } else {
            format!("{first}/{}", format_day(slot.last_day()))
        };
    }
    let text = |at: NaiveDateTime| match zone {
        Some(zone) => super::time::format_instant(instant(zone, at)),
        None => at.format("%Y-%m-%dT%H:%M").to_string(),
    };
    format!("{}/{}", text(slot.begins()), text(slot.ends()))
}

fn suggested(key: &str, record: &Record) -> Option<Occurrence> {
    let Record::Proposed { slot, proposal } = record else {
        return None;
    };
    Some(Occurrence {
        key: key.to_owned(),
        slot: *slot,
        done: false,
        repeating: false,
        proposal: Some(proposal.clone()),
    })
}

fn made(rule: &Rule, day: NaiveDate, key: String) -> Occurrence {
    Occurrence {
        key,
        slot: rule.slot.on_day(day),
        done: false,
        repeating: true,
        proposal: None,
    }
}

fn normalize_reminders(reminders: &[u32]) -> Result<Vec<u32>, StoreError> {
    let mut reminders = reminders.to_vec();
    reminders.sort_unstable();
    reminders.dedup();
    if reminders.len() > MAX_REMINDERS
        || reminders
            .last()
            .is_some_and(|minutes| *minutes > MAX_REMINDER_MINUTES)
    {
        return Err(invalid(
            "A schedule has at most 10 reminders, each up to a year before the start",
        ));
    }
    Ok(reminders)
}
