//! When a Page happens. The schedule belongs to the Page, so it follows the Page between
//! Databases, and every surface reads and changes it through this module.
pub(crate) mod feed;
mod ical;
mod ical_zones;
mod mutation;
pub(crate) mod plan;
mod read;
pub(crate) mod rule;
pub(crate) mod store;
pub(crate) mod time;

pub(crate) use mutation::{
    CapturedSchedule, ScheduleCommand, begin_page_schedule, change_page_schedules,
    restore_page_schedules,
};
pub(crate) use read::{
    CalendarRequest, calendar, calendar_sources, page_schedule, unscheduled_pages,
};

use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};

fn invalid(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::InvalidInput, message, false)
}

fn not_found(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::NotFound, message, false)
}

fn corrupt(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::StoreCorrupt, message, false)
}

#[cfg(test)]
pub(crate) mod tests;
