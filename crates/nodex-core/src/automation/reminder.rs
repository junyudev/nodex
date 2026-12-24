//! Delivers schedule reminders. An occurrence has one delivery mark: a reminder is due when
//! its time has come and is later than the last one delivered. So moving an occurrence before
//! its reminder reminds once, moving it later reminds again, and a computer that was asleep
//! hears only the latest of several missed reminders.
use std::collections::BTreeMap;

use nodex_core_contracts::BoundModuleContext;
use nodex_core_contracts::automation::{
    AutomationDueWorkPlan, AutomationIntent, ReminderLease, ReminderLeaseStatus, ReminderSnooze,
};
use nodex_core_contracts::library::PageAssignee;
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};

use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};
use crate::schedule::plan::Schedule;
use crate::schedule::{store, time};

/// Older reminders say nothing useful; the missed work itself stays visible on the calendar.
const CATCH_UP_MS: i64 = 24 * 60 * 60 * 1_000;
const MAX_CLAIM_LIMIT: u32 = 100;
const MIN_LEASE_DURATION_MS: u64 = 1_000;
const MAX_LEASE_DURATION_MS: u64 = 24 * 60 * 60 * 1_000;
const MAX_RETRY_DELAY_MS: u64 = 7 * 24 * 60 * 60 * 1_000;
const MAX_SNOOZE_MINUTES: u32 = 365 * 24 * 60;
const MAX_REASON_CODE_BYTES: usize = 128;

pub(super) struct ReminderMutationEffects {
    pub operation_kind: &'static str,
    pub leases: Vec<ReminderLease>,
    pub snoozes: Vec<ReminderSnooze>,
    pub lease_ids: Vec<String>,
    pub snooze_ids: Vec<i64>,
    pub committed_at: String,
}

#[derive(Clone)]
struct Candidate {
    page_id: String,
    occurrence_key: String,
    slot: nodex_core_contracts::schedule::ScheduleSlot,
    due_at_ms: i64,
    /// Which delivery attempt a claim would make.
    attempt: u32,
}

#[derive(Default)]
struct DueWork {
    /// The latest due reminder of each occurrence, oldest first.
    due: Vec<Candidate>,
    next_at_ms: Option<i64>,
}

pub(super) fn plan_due_work(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
) -> Result<AutomationDueWorkPlan, StoreError> {
    let (now_ms, _) = core_now(connection)?;
    let work = collect(connection, library_id, context, now_ms)?;
    Ok(AutomationDueWorkPlan {
        due_now: !work.due.is_empty(),
        next_wake_at_ms: work
            .due
            .first()
            .map(|candidate| candidate.due_at_ms)
            .or(work.next_at_ms),
        work_token: work.due.first().map(work_token),
    })
}

/// Hosts name their claim after this token, so every attempt needs its own. With the same
/// token, a retry would replay the receipt of the attempt that failed.
fn work_token(candidate: &Candidate) -> String {
    let digest = Sha256::digest(
        format!(
            "reminders:{}:{}:{}:{}",
            candidate.page_id, candidate.occurrence_key, candidate.due_at_ms, candidate.attempt
        )
        .as_bytes(),
    );
    format!("reminder-due:{}", hex_digest(&digest))
}

pub(super) fn apply(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    operation_id: &str,
    intent: &AutomationIntent,
) -> Result<ReminderMutationEffects, StoreError> {
    match intent {
        AutomationIntent::SnoozeReminder {
            page_id,
            occurrence_key,
            snooze_minutes,
        } => snooze(
            connection,
            library_id,
            page_id,
            occurrence_key,
            *snooze_minutes,
        ),
        AutomationIntent::ClaimDueReminders {
            work_token,
            limit,
            lease_duration_ms,
        } => claim_due(
            connection,
            library_id,
            context,
            operation_id,
            work_token,
            *limit,
            *lease_duration_ms,
        ),
        AutomationIntent::CompleteReminderLease { lease_id } => {
            settle(connection, lease_id, None, None)
        }
        AutomationIntent::FailReminderLease {
            lease_id,
            retry_delay_ms,
            reason_code,
        } => settle(connection, lease_id, *retry_delay_ms, Some(reason_code)),
        _ => Err(internal("Automation intent is not a reminder mutation")),
    }
}

fn snooze(
    connection: &Connection,
    library_id: &str,
    page_id: &str,
    occurrence_key: &str,
    snooze_minutes: u32,
) -> Result<ReminderMutationEffects, StoreError> {
    crate::library::require_page_read_access(connection, library_id, page_id)?;
    if store::load(connection, page_id)?
        .and_then(|stored| stored.schedule.find(occurrence_key))
        .is_none()
    {
        return Err(not_found(
            "This occurrence is no longer on the Page's schedule",
        ));
    }
    if !(1..=MAX_SNOOZE_MINUTES).contains(&snooze_minutes) {
        return Err(invalid("Reminder snooze duration exceeds its bound"));
    }
    let (now_ms, committed_at) = core_now(connection)?;
    let snooze = connection.query_row(
        "INSERT INTO reminder_snoozes(library_id, page_id, occurrence_key, due_at_ms, created_at_ms) \
         VALUES (?1, ?2, ?3, ?4, ?5) \
         RETURNING id, page_id, occurrence_key, due_at_ms, created_at_ms",
        params![
            library_id,
            page_id,
            occurrence_key,
            now_ms + i64::from(snooze_minutes) * 60_000,
            now_ms
        ],
        |row| {
            Ok(ReminderSnooze {
                snooze_id: row.get(0)?,
                page_id: row.get(1)?,
                occurrence_key: row.get(2)?,
                due_at_ms: row.get(3)?,
                created_at_ms: row.get(4)?,
            })
        },
    )?;
    Ok(ReminderMutationEffects {
        operation_kind: "snooze_reminder",
        leases: Vec::new(),
        lease_ids: Vec::new(),
        snooze_ids: vec![snooze.snooze_id],
        snoozes: vec![snooze],
        committed_at,
    })
}

fn claim_due(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    operation_id: &str,
    token: &str,
    limit: u32,
    lease_duration_ms: u64,
) -> Result<ReminderMutationEffects, StoreError> {
    if !(1..=MAX_CLAIM_LIMIT).contains(&limit) {
        return Err(invalid("Reminder claim limit is invalid"));
    }
    if !(MIN_LEASE_DURATION_MS..=MAX_LEASE_DURATION_MS).contains(&lease_duration_ms) {
        return Err(invalid("Reminder lease duration is invalid"));
    }
    let (now_ms, committed_at) = core_now(connection)?;
    let work = collect(connection, library_id, context, now_ms)?;
    if work.due.first().map(work_token).as_deref() != Some(token) {
        return Err(StoreError::new(
            StoreErrorCode::Conflict,
            "Reminder due-work token is stale; plan due work again",
            true,
        ));
    }
    let expires_at_ms = now_ms
        + i64::try_from(lease_duration_ms)
            .map_err(|_| invalid("Reminder lease duration exceeds the timestamp range"))?;
    let mut lease_ids = expire_claims(connection, now_ms)?;
    let mut leases = Vec::new();
    for candidate in work.due.iter().take(limit as usize) {
        let lease_id = lease_id(operation_id, candidate);
        connection.execute(
            "INSERT INTO core_reminder_leases(lease_id, library_id, page_id, occurrence_key, \
               start_local, length, due_at_ms, title, attempt, status, claimed_at_ms, expires_at_ms) \
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, substr(model.title, 1, 4096), ?8, 'claimed', ?9, ?10 \
             FROM page_read_model model WHERE model.page_block_id = ?3",
            params![
                lease_id,
                library_id,
                candidate.page_id,
                candidate.occurrence_key,
                candidate.slot.start,
                candidate.slot.length,
                candidate.due_at_ms,
                candidate.attempt,
                now_ms,
                expires_at_ms,
            ],
        )?;
        leases.push(
            read_lease(connection, &lease_id)?
                .ok_or_else(|| corrupt("Claimed reminder lease is unavailable"))?,
        );
        lease_ids.push(lease_id);
    }
    lease_ids.sort();
    lease_ids.dedup();
    Ok(ReminderMutationEffects {
        operation_kind: "claim_due_reminders",
        leases,
        snoozes: Vec::new(),
        lease_ids,
        snooze_ids: Vec::new(),
        committed_at,
    })
}

/// Every reminder of the requesting Member that is due or comes next.
fn collect(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    now_ms: i64,
) -> Result<DueWork, StoreError> {
    let machine = time::machine_zone();
    let now = chrono::DateTime::from_timestamp_millis(now_ms)
        .ok_or_else(|| corrupt("The Core clock is outside the calendar"))?;
    let member = crate::infrastructure::actors::requesting_member(connection, context)?;
    let snoozes = pending_snoozes(connection, library_id)?;
    let mut work = DueWork::default();
    let mut statement = connection.prepare_cached(&format!(
        "SELECT schedule.page_id, \
           schedule.reminders_json <> '[]' \
             OR EXISTS(SELECT 1 FROM reminder_snoozes snooze \
               WHERE snooze.page_id = schedule.page_id AND snooze.consumed_at_ms IS NULL), \
           {closed}, \
           (SELECT work.value_json FROM block_properties work \
             WHERE work.block_id = schedule.page_id AND work.property_key = 'work') \
         FROM page_schedules schedule \
         JOIN blocks block ON block.id = schedule.page_id AND block.lifecycle = 'active' \
         WHERE schedule.library_id = ?1 \
           AND (schedule.last_day IS NULL OR schedule.last_day >= ?2) \
         ORDER BY schedule.page_id",
        closed = store::closed_sql("schedule.page_id"),
    ))?;
    let since = time::format_day(time::add_days(now.date_naive(), -3));
    let rows = statement
        .query_map(params![library_id, since], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, bool>(1)?,
                row.get::<_, bool>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (page_id, reminds, closed, page_work) in rows {
        if !reminds || closed || !belongs_to(page_work.as_deref(), &member)? {
            continue;
        }
        let Some(stored) = store::load(connection, &page_id)? else {
            continue;
        };
        let schedule = &stored.schedule;
        let clock = schedule.clock(machine);
        let today = time::local(clock, now).date();
        let ahead = i64::from(schedule.reminders.last().copied().unwrap_or(0)) / (24 * 60) + 2;
        for item in schedule.between(
            time::add_days(today, -2),
            time::add_days(today, ahead),
            false,
        ) {
            if item.done {
                continue;
            }
            let key = (page_id.clone(), item.key.clone());
            let delivered = delivered_at(connection, &page_id, &item.key)?;
            let mut due = None::<i64>;
            let times = schedule
                .reminders
                .iter()
                .map(|minutes| {
                    Schedule::reminder_due(item.slot, *minutes, clock).timestamp_millis()
                })
                .chain(snoozes.get(&key).into_iter().flatten().copied());
            for at in times {
                if delivered.is_some_and(|delivered| at <= delivered) {
                    continue;
                }
                if at > now_ms {
                    work.next_at_ms = Some(work.next_at_ms.map_or(at, |next| next.min(at)));
                } else if at >= now_ms - CATCH_UP_MS {
                    due = Some(due.map_or(at, |due| due.max(at)));
                }
            }
            if let Some(due_at_ms) = due
                && let Some(attempt) = next_attempt(connection, &page_id, &item.key, now_ms)?
            {
                work.due.push(Candidate {
                    page_id: page_id.clone(),
                    occurrence_key: item.key,
                    slot: item.slot.between(clock, machine).contract(),
                    due_at_ms,
                    attempt,
                });
            }
        }
    }
    work.due.sort_by(|a, b| {
        (a.due_at_ms, &a.page_id, &a.occurrence_key).cmp(&(
            b.due_at_ms,
            &b.page_id,
            &b.occurrence_key,
        ))
    });
    Ok(work)
}

/// A schedule reminds whoever does the work: the assigned Member, or the owner of work that
/// is unassigned or handed to an Agent.
fn belongs_to(page_work: Option<&str>, member: &str) -> Result<bool, StoreError> {
    let Some(value) = page_work
        .map(serde_json::from_str::<serde_json::Value>)
        .transpose()
        .map_err(|_| corrupt("Stored Page work is invalid"))?
        .filter(|value| !value.is_null())
    else {
        return Ok(true);
    };
    let work = crate::library::parse_page_work(&value)?;
    Ok(match work.assignee {
        Some(PageAssignee::Member { member_id }) => member_id == member,
        _ => work.owner == member,
    })
}

fn pending_snoozes(
    connection: &Connection,
    library_id: &str,
) -> Result<BTreeMap<(String, String), Vec<i64>>, StoreError> {
    let mut snoozes = BTreeMap::<_, Vec<i64>>::new();
    let mut statement = connection.prepare_cached(
        "SELECT page_id, occurrence_key, due_at_ms FROM reminder_snoozes \
         WHERE library_id = ?1 AND consumed_at_ms IS NULL",
    )?;
    for row in statement.query_map([library_id], |row| {
        Ok(((row.get(0)?, row.get(1)?), row.get(2)?))
    })? {
        let (key, due) = row?;
        snoozes.entry(key).or_default().push(due);
    }
    Ok(snoozes)
}

fn delivered_at(
    connection: &Connection,
    page_id: &str,
    occurrence_key: &str,
) -> Result<Option<i64>, StoreError> {
    Ok(connection
        .prepare_cached(
            "SELECT delivered_at_ms FROM reminder_receipts \
             WHERE page_id = ?1 AND occurrence_key = ?2",
        )?
        .query_row(params![page_id, occurrence_key], |row| row.get(0))
        .optional()?)
}

/// The attempt that may start now, or nothing while an earlier one is claimed or waits to
/// be retried.
fn next_attempt(
    connection: &Connection,
    page_id: &str,
    occurrence_key: &str,
    now_ms: i64,
) -> Result<Option<u32>, StoreError> {
    let last = connection
        .prepare_cached(
            "SELECT attempt, CASE status WHEN 'claimed' THEN expires_at_ms > ?3 \
               WHEN 'failed' THEN COALESCE(retry_at_ms, 0) > ?3 ELSE 0 END \
             FROM core_reminder_leases WHERE page_id = ?1 AND occurrence_key = ?2 \
             ORDER BY attempt DESC LIMIT 1",
        )?
        .query_row(params![page_id, occurrence_key, now_ms], |row| {
            Ok((row.get::<_, u32>(0)?, row.get::<_, bool>(1)?))
        })
        .optional()?;
    Ok(match last {
        None => Some(1),
        Some((_, true)) => None,
        Some((attempt, false)) => Some(attempt.saturating_add(1)),
    })
}

fn settle(
    connection: &Connection,
    lease_id: &str,
    retry_delay_ms: Option<u64>,
    reason_code: Option<&str>,
) -> Result<ReminderMutationEffects, StoreError> {
    let lease = read_lease(connection, lease_id)?
        .ok_or_else(|| not_found("Reminder lease is unavailable"))?;
    if lease.status != ReminderLeaseStatus::Claimed {
        return Err(conflict("Reminder lease is already settled"));
    }
    let failed = reason_code.is_some();
    if !failed && retry_delay_ms.is_some() {
        return Err(invalid("Completed reminder lease cannot own a retry delay"));
    }
    let reason_code = reason_code.map(normalize_reason_code).transpose()?;
    let delay = retry_delay_ms.unwrap_or(0);
    if delay > MAX_RETRY_DELAY_MS {
        return Err(invalid("Reminder retry delay exceeds its bound"));
    }
    let (now_ms, committed_at) = core_now(connection)?;
    if lease.expires_at_ms <= now_ms {
        return Err(conflict("Reminder lease expired before settlement"));
    }
    let retry_at_ms = if failed {
        Some(
            now_ms
                + i64::try_from(delay)
                    .map_err(|_| invalid("Reminder retry delay exceeds the timestamp range"))?,
        )
    } else {
        connection.execute(
            "INSERT INTO reminder_receipts(page_id, library_id, occurrence_key, delivered_at_ms) \
             SELECT page_id, library_id, occurrence_key, ?2 FROM core_reminder_leases \
             WHERE lease_id = ?1 \
             ON CONFLICT(page_id, occurrence_key) DO UPDATE \
               SET delivered_at_ms = excluded.delivered_at_ms",
            params![lease_id, now_ms],
        )?;
        None
    };
    let snooze_ids = if failed {
        Vec::new()
    } else {
        connection
            .prepare_cached(
                "UPDATE reminder_snoozes SET consumed_at_ms = ?3 \
                 WHERE page_id = ?1 AND occurrence_key = ?2 AND consumed_at_ms IS NULL \
                   AND due_at_ms <= ?3 RETURNING id",
            )?
            .query_map(
                params![lease.page_id, lease.occurrence_key, now_ms],
                |row| row.get(0),
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    connection.execute(
        "UPDATE core_reminder_leases SET status = ?1, settled_at_ms = ?2, \
           retry_at_ms = ?3, reason_code = ?4 WHERE lease_id = ?5 AND status = 'claimed'",
        params![
            if failed { "failed" } else { "completed" },
            now_ms,
            retry_at_ms,
            reason_code,
            lease_id,
        ],
    )?;
    let stored = read_lease(connection, lease_id)?
        .ok_or_else(|| corrupt("Settled reminder lease is unavailable"))?;
    Ok(ReminderMutationEffects {
        operation_kind: if failed {
            "fail_reminder_lease"
        } else {
            "complete_reminder_lease"
        },
        leases: vec![stored],
        snoozes: Vec::new(),
        lease_ids: vec![lease_id.to_owned()],
        snooze_ids,
        committed_at,
    })
}

fn expire_claims(connection: &Connection, now_ms: i64) -> Result<Vec<String>, StoreError> {
    Ok(connection
        .prepare_cached(
            "UPDATE core_reminder_leases SET status = 'failed', settled_at_ms = ?1, \
               retry_at_ms = ?1, reason_code = 'lease_expired' \
             WHERE status = 'claimed' AND expires_at_ms <= ?1 RETURNING lease_id",
        )?
        .query_map([now_ms], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}

fn read_lease(
    connection: &Connection,
    lease_id: &str,
) -> Result<Option<ReminderLease>, StoreError> {
    connection
        .query_row(
            "SELECT lease_id, page_id, occurrence_key, start_local, length, due_at_ms, title, \
               attempt, status, claimed_at_ms, expires_at_ms, settled_at_ms, retry_at_ms, \
               reason_code \
             FROM core_reminder_leases WHERE lease_id = ?1",
            [lease_id],
            |row| {
                Ok((
                    row.get::<_, String>(8)?,
                    ReminderLease {
                        lease_id: row.get(0)?,
                        page_id: row.get(1)?,
                        occurrence_key: row.get(2)?,
                        slot: nodex_core_contracts::schedule::ScheduleSlot {
                            start: row.get(3)?,
                            length: row.get(4)?,
                        },
                        due_at_ms: row.get(5)?,
                        title: row.get(6)?,
                        attempt: row.get(7)?,
                        status: ReminderLeaseStatus::Claimed,
                        claimed_at_ms: row.get(9)?,
                        expires_at_ms: row.get(10)?,
                        settled_at_ms: row.get(11)?,
                        retry_at_ms: row.get(12)?,
                        reason_code: row.get(13)?,
                    },
                ))
            },
        )
        .optional()?
        .map(|(status, mut lease)| {
            lease.status = match status.as_str() {
                "claimed" => ReminderLeaseStatus::Claimed,
                "completed" => ReminderLeaseStatus::Completed,
                "failed" => ReminderLeaseStatus::Failed,
                _ => return Err(corrupt("Reminder lease status is invalid")),
            };
            Ok(lease)
        })
        .transpose()
}

fn core_now(connection: &Connection) -> Result<(i64, String), StoreError> {
    connection
        .query_row(
            "SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
            [],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        )
        .map_err(Into::into)
}

fn lease_id(operation_id: &str, candidate: &Candidate) -> String {
    let digest = Sha256::digest(
        format!(
            "{operation_id}:{}:{}:{}",
            candidate.page_id, candidate.occurrence_key, candidate.attempt,
        )
        .as_bytes(),
    );
    format!("reminder-lease:{}", hex_digest(&digest))
}

fn hex_digest(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut result = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        result.push(char::from(HEX[usize::from(byte >> 4)]));
        result.push(char::from(HEX[usize::from(byte & 0x0f)]));
    }
    result
}

fn normalize_reason_code(value: &str) -> Result<String, StoreError> {
    let value = value.trim();
    if value.is_empty() || value.len() > MAX_REASON_CODE_BYTES {
        return Err(invalid("Reminder failure reason code is invalid"));
    }
    Ok(value.to_owned())
}

fn invalid(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::InvalidInput, message, false)
}

fn not_found(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::NotFound, message, false)
}

fn conflict(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::RevisionConflict, message, true)
}

fn corrupt(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::StoreCorrupt, message, false)
}

fn internal(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::Internal, message, false)
}
