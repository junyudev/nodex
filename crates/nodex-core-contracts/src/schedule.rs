//! When a Page happens. One Page has at most one schedule. The schedule names occurrences;
//! an occurrence keeps its key when it moves, so commands address keys and never times.
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::database::DatabaseViewPreferencesOverrideInput;
use crate::library::PageAssignee;

/// A place on a calendar in wall-clock time. An all-day `start` is `YYYY-MM-DD` and `length`
/// counts days. A timed `start` is `YYYY-MM-DDTHH:MM` and `length` counts minutes.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ScheduleSlot {
    pub start: String,
    pub length: u32,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ScheduleFrequency {
    Daily,
    Weekly,
    Monthly,
    Yearly,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ScheduleRepeat {
    pub frequency: ScheduleFrequency,
    pub interval: u32,
    /// Weekly only; 0 is Sunday. Empty means the weekday the repeat starts on.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub weekdays: Vec<u8>,
    /// The last day an occurrence may start on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<String>,
}

/// A repeat from the occurrence it starts with. Rules of one schedule never overlap.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ScheduleRule {
    #[serde(flatten)]
    pub slot: ScheduleSlot,
    pub repeat: ScheduleRepeat,
}

/// Where a suggested time comes from. It is not part of the plan until a person accepts it.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ScheduleProposal {
    /// Why this time, in the words of whoever suggests it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// The chat whose Agent suggested it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// The occurrence that moves here when the suggestion is accepted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replaces: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ScheduleOccurrence {
    /// Opaque and stable for the life of the occurrence.
    pub key: String,
    pub slot: ScheduleSlot,
    pub done: bool,
    /// Whether a repeat rule makes this occurrence.
    pub repeating: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal: Option<ScheduleProposal>,
}

/// Slots are in the zone the reader asked for.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageSchedule {
    pub page_id: String,
    pub revision: i64,
    /// The zone timed occurrences are pinned to. `None` follows each reader's clock.
    pub zone: Option<String>,
    /// Minutes before the start. An all-day occurrence starts at 09:00 for this purpose.
    pub reminders: Vec<u32>,
    pub repeat: Option<ScheduleRepeat>,
    /// The first open occurrence that has not ended, else the latest one.
    pub current: Option<ScheduleOccurrence>,
    /// Every occurrence a person placed, the next few a repeat makes, and suggested times.
    pub occurrences: Vec<ScheduleOccurrence>,
    pub done_count: u32,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ScheduleScope {
    #[default]
    One,
    /// This occurrence and every later one. Earlier occurrences are history.
    Following,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PageScheduleChange {
    /// Give the Page its schedule, or move the only open occurrence it has.
    Set {
        slot: ScheduleSlot,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        repeat: Option<ScheduleRepeat>,
    },
    /// Add one more sitting.
    AddOccurrence {
        slot: ScheduleSlot,
    },
    MoveOccurrence {
        key: String,
        slot: ScheduleSlot,
        #[serde(default)]
        scope: ScheduleScope,
    },
    /// Skip an occurrence a repeat makes, or take a placed one off the calendar.
    RemoveOccurrence {
        key: String,
        #[serde(default)]
        scope: ScheduleScope,
    },
    /// The only open occurrence of a Page that does not repeat completes the Page itself.
    SetOccurrenceDone {
        key: String,
        done: bool,
    },
    /// Repeat from this occurrence on, or stop repeating and keep only this occurrence.
    SetRepeat {
        key: String,
        repeat: Option<ScheduleRepeat>,
    },
    SetZone {
        zone: Option<String>,
    },
    SetReminders {
        reminders: Vec<u32>,
    },
    /// Suggest times for a person to accept, in place of what was suggested before. The first
    /// moves the only open occurrence of a Page that does not repeat; others add sittings.
    /// Moving a suggested occurrence accepts it where it lands, and removing it declines it.
    Propose {
        slots: Vec<ScheduleSlot>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
    AcceptProposal {
        key: String,
    },
    Clear,
}

/// The schedule a new Page starts with. The slot is written in `zone`, or on the Core
/// computer's clock.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageScheduleDraft {
    pub slot: ScheduleSlot,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat: Option<ScheduleRepeat>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reminders: Vec<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageScheduleEdit {
    pub page_id: String,
    pub change: PageScheduleChange,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum PageOccurrenceRecord {
    Open {
        slot: ScheduleSlot,
    },
    Done {
        slot: ScheduleSlot,
        settled_at: String,
    },
    Skipped,
    Proposed {
        slot: ScheduleSlot,
        proposal: ScheduleProposal,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageScheduleSettings {
    pub zone: Option<String>,
    pub reminders: Vec<u32>,
    pub rules: Vec<ScheduleRule>,
}

/// A record as a change found it; `None` means there was no record.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageOccurrenceSnapshot {
    pub key: String,
    pub record: Option<PageOccurrenceRecord>,
}

/// What one change replaced. Restoring it is refused unless the schedule is as that change left
/// it, so a row of changes can be taken back one after another.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageScheduleSnapshot {
    pub page_id: String,
    /// Stands for the schedule the change left, and for the Status when it changed that too.
    pub expected: String,
    pub settings: Option<PageScheduleSettings>,
    /// Only the records the change touched.
    pub occurrences: Vec<PageOccurrenceSnapshot>,
    /// The Status the change replaced.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageScheduleCommit {
    pub page_id: String,
    pub schedule: Option<PageSchedule>,
    /// The occurrences the changes placed, moved or settled, in order.
    pub keys: Vec<String>,
    pub undo: PageScheduleSnapshot,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CalendarScope {
    /// Every readable Page of the Library.
    Library {
        #[serde(default)]
        assigned_to_me: bool,
    },
    /// The Pages one Database View shows, placed the way that View places them.
    View {
        view_id: String,
        /// How this reader sees the View, when they changed it only for themselves.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        preferences_override: Option<Box<DatabaseViewPreferencesOverrideInput>>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CalendarPlacement {
    Occurrence {
        key: String,
        repeating: bool,
        done: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        proposal: Option<ScheduleProposal>,
    },
    /// The value of a Date Property. It has no occurrences and never repeats.
    Property {
        property_id: String,
        /// Whether the value names an end as well.
        ranged: bool,
        revision: i64,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct CalendarEntry {
    pub page_id: String,
    pub slot: ScheduleSlot,
    pub placement: CalendarPlacement,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct UnscheduledPage {
    pub page: CalendarPage,
    /// The latest open occurrence, when its time has passed.
    pub missed: Option<ScheduleOccurrence>,
    /// What writing the Date Property that places Pages here expects; `None` when their
    /// schedule places them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value_revision: Option<i64>,
}

/// Open Pages with nothing planned ahead, most urgent first.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct UnscheduledPages {
    pub items: Vec<UnscheduledPage>,
    pub total: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct CalendarColor {
    pub option_id: String,
    pub color: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct CalendarPage {
    pub page_id: String,
    pub page_key: Option<String>,
    pub title: String,
    pub database_id: Option<String>,
    pub database_name: Option<String>,
    pub data_source_id: Option<String>,
    pub status: Option<String>,
    pub priority: Option<String>,
    pub estimate: Option<String>,
    pub due_date: Option<String>,
    pub assignee: Option<PageAssignee>,
    pub auto_start: bool,
    /// The option the View colors by.
    pub color: Option<CalendarColor>,
}

/// Everything a calendar shows between two days, both included. Slots are in `zone`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct Calendar {
    pub zone: String,
    pub first_day: String,
    pub last_day: String,
    pub entries: Vec<CalendarEntry>,
    pub pages: Vec<CalendarPage>,
    /// What the reader's subscribed calendars hold. Only the calendar of the whole Library
    /// shows them.
    pub events: Vec<CalendarEvent>,
    /// Whether the period holds more than one read returns.
    pub truncated: bool,
}

/// One event of a subscribed calendar. Nodex shows it and never changes it.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct CalendarEvent {
    /// Stable while the event keeps its place in its own calendar.
    pub event_id: String,
    pub subscription_id: String,
    pub title: String,
    pub slot: ScheduleSlot,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

/// Everything the calendar of the whole Library can show, for its reader to choose from.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct CalendarSources {
    pub databases: Vec<CalendarDatabase>,
    /// Whether a Page outside every Database has a time.
    pub outside: bool,
    /// The reader's own subscriptions.
    pub subscriptions: Vec<CalendarSubscription>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct CalendarDatabase {
    pub database_id: String,
    pub name: String,
    pub data_source_id: String,
    /// Whether any of its Pages has a schedule or a due date.
    pub planned: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CalendarFeedProblem {
    Unreachable,
    /// The address answers that the reader may not have it, or that nothing is there.
    Refused,
    NotACalendar,
    TooLarge,
}

/// A calendar published at an address, which one Member reads next to their work.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct CalendarSubscription {
    pub subscription_id: String,
    pub name: String,
    pub url: String,
    /// When its address last answered. `None` until the first time.
    pub refreshed_at: Option<String>,
    pub problem: Option<CalendarFeedProblem>,
    /// What the address called the version Nodex holds.
    pub etag: Option<String>,
}

/// What asking a subscribed address came to.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CalendarFeedAnswer {
    /// An iCalendar text, compressed with gzip and encoded as Base64.
    Content {
        gzip: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        etag: Option<String>,
    },
    Unchanged,
    Failed {
        problem: CalendarFeedProblem,
    },
}
