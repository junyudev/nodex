//! Script triggers: the Host runs an Automation's command on an interval and reports what it
//! printed. Each record the trigger has not seen becomes one immutable script Trigger and one
//! ordinary decision, exactly as a clock occurrence does. Failing commands share the
//! Automation's Problem.
use std::collections::BTreeSet;
use std::ops::RangeInclusive;

use nodex_core_contracts::automation::{
    Automation, AutomationExecutionKind, AutomationFailure, AutomationFailureCode,
    AutomationFailureStage, AutomationInput, AutomationMode, AutomationOccurrenceRecord,
    AutomationProblemOpened, AutomationScriptCheck, AutomationScriptRecord,
    AutomationScriptTriggerWork, AutomationStatus, AutomationTrigger, AutomationTriggerKind,
};
use rusqlite::{Connection, OptionalExtension, params};

use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};

use super::clock::{DecisionRecord, record_decision};

/// How often a script trigger may check: every 30 seconds to once a day.
pub(crate) const INTERVAL_MS: RangeInclusive<u64> = 30_000..=86_400_000;
const MAX_COMMAND_BYTES: usize = 8 * 1024;
const MAX_RECORDS_PER_CHECK: usize = 100;
/// New records one check can start. A script that prints its whole current list delivers the
/// rest on later checks, so a first run never floods the Owner with work.
const MAX_NEW_RECORDS_PER_CHECK: usize = 20;
const MAX_RECORD_ID_CHARS: usize = 256;
const MAX_TITLE_CHARS: usize = 500;
const MAX_URL_CHARS: usize = 2048;
const MAX_BODY_CHARS: usize = 8192;
const MAX_ERROR_CHARS: usize = 1000;
/// Records one run carries as evidence; a decision that waited may hold more.
const MAX_EVIDENCE_RECORDS: i64 = 20;

pub(super) struct ScriptInput<'a> {
    pub(super) command: &'a str,
    pub(super) interval_ms: u64,
    pub(super) working_directory: Option<&'a str>,
}

/// The saved columns of a script trigger.
pub(crate) struct ScriptColumns {
    pub(crate) command: String,
    pub(crate) interval_ms: i64,
    pub(crate) working_directory: String,
}

pub(super) struct PreparedScript {
    pub(super) columns: ScriptColumns,
    /// Anything about the script changed, so it checks again at once.
    pub(super) changed: bool,
    /// What the script observes changed: records it saw before may be new again.
    pub(super) revision_changed: bool,
    pub(super) current_next_check: Option<i64>,
}

/// Validates a script trigger and resolves its folder: one of the execution Project's source
/// roots, defaulting to the Automation's first folder or its chat's first Project folder.
pub(super) fn prepare(
    connection: &Connection,
    input: &AutomationInput,
    script: ScriptInput<'_>,
    current: Option<&Automation>,
) -> Result<PreparedScript, StoreError> {
    let command = script.command.trim();
    if command.is_empty() || command.len() > MAX_COMMAND_BYTES || command.contains('\0') {
        return Err(invalid(
            "A script trigger's command must contain 1 byte to 8 KiB of text",
        ));
    }
    if !INTERVAL_MS.contains(&script.interval_ms) {
        return Err(invalid(
            "A script trigger checks every 30 seconds to every 24 hours",
        ));
    }
    let saved = current.and_then(|automation| match &automation.trigger {
        AutomationTrigger::Script {
            command,
            interval_ms,
            working_directory,
            next_check_at_ms,
        } => Some((
            command.as_str(),
            *interval_ms,
            working_directory.as_str(),
            *next_check_at_ms,
        )),
        _ => None,
    });
    let roots = project_roots(connection, input)?;
    let working_directory = match script.working_directory {
        Some(directory) => {
            super::mutation::normalize_absolute_path(directory, "script working directory")?
        }
        None => match saved {
            Some((_, _, directory, _)) => directory.to_owned(),
            None => match input.cwds.as_deref().and_then(<[String]>::first) {
                Some(cwd) => super::mutation::normalize_absolute_path(cwd, "cwd")?,
                None => roots
                    .first()
                    .cloned()
                    .ok_or_else(|| invalid("A script trigger needs a Project with a folder"))?,
            },
        },
    };
    // A saved folder stays valid until it changes; readiness reports one that disappeared.
    let folder_changed = saved.is_none_or(|(_, _, directory, _)| directory != working_directory);
    if folder_changed && !roots.contains(&working_directory) {
        return Err(invalid(
            "A script trigger runs in one of its Project's folders",
        ));
    }
    let revision_changed = folder_changed || saved.is_none_or(|(saved, ..)| saved != command);
    let changed =
        revision_changed || saved.is_none_or(|(_, interval, ..)| interval != script.interval_ms);
    Ok(PreparedScript {
        columns: ScriptColumns {
            command: command.to_owned(),
            interval_ms: i64::try_from(script.interval_ms)
                .map_err(|_| invalid("A script trigger's interval is invalid"))?,
            working_directory,
        },
        changed,
        revision_changed,
        current_next_check: saved.and_then(|(.., next)| next),
    })
}

/// The execution Project's source roots: a Cron Automation's Project, or a heartbeat chat's.
fn project_roots(
    connection: &Connection,
    input: &AutomationInput,
) -> Result<Vec<String>, StoreError> {
    let project = match input.kind {
        AutomationExecutionKind::Cron => input.project_id.clone(),
        AutomationExecutionKind::Heartbeat => connection
            .query_row(
                "SELECT project_id FROM project_sessions WHERE id=?1",
                [input.target_session_id.as_deref()],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten(),
    };
    let project = project.ok_or_else(|| {
        invalid("A script trigger runs in a Project folder, so it needs a Project")
    })?;
    connection
        .prepare(
            "SELECT root FROM project_sources WHERE project_id=?1 ORDER BY \"order\", root_key",
        )?
        .query_map([project], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .iter()
        .map(|root| super::mutation::normalize_absolute_path(root, "Project source"))
        .collect()
}

/// The Host's work list: active script triggers whose Owner is still a Member.
pub(super) fn work(
    connection: &Connection,
) -> Result<Vec<AutomationScriptTriggerWork>, StoreError> {
    connection
        .prepare(
            "SELECT automation.automation_id,automation.schedule_revision,automation.script_command,
                    automation.script_working_directory,automation.script_interval_ms,automation.next_run_at
             FROM automations automation
             JOIN members owner ON owner.id=automation.owner_member_id AND owner.lifecycle='active'
             WHERE automation.trigger_kind='script' AND automation.status='ACTIVE'
               AND automation.next_run_at IS NOT NULL
             ORDER BY automation.next_run_at,automation.automation_id",
        )?
        .query_map([], |row| {
            Ok(AutomationScriptTriggerWork {
                automation_id: row.get(0)?,
                trigger_revision: row.get(1)?,
                command: row.get(2)?,
                working_directory: row.get(3)?,
                interval_ms: u64::try_from(row.get::<_, i64>(4)?).unwrap_or(*INTERVAL_MS.start()),
                next_check_at_ms: row.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(Into::into)
}

pub(super) struct RecordedCheck {
    /// The check started work or changed the Automation's Problem. A quiet check only moves
    /// the next one and publishes nothing.
    pub(super) changed: bool,
    pub(super) problem_opened: Option<AutomationProblemOpened>,
}

/// Records one check. A check of a paused, deleted or edited trigger changes nothing.
pub(super) fn record_check(
    connection: &Connection,
    library_id: &str,
    automation_id: &str,
    trigger_revision: i64,
    check: &AutomationScriptCheck,
    now: i64,
) -> Result<RecordedCheck, StoreError> {
    let records = match check {
        AutomationScriptCheck::Records { records } => normalize_records(records)?,
        AutomationScriptCheck::Nothing | AutomationScriptCheck::Failed { .. } => Vec::new(),
    };
    let quiet = RecordedCheck {
        changed: false,
        problem_opened: None,
    };
    let automation = super::read::read_definition(connection, automation_id)?.ok_or_else(|| {
        StoreError::new(StoreErrorCode::NotFound, "Automation is unavailable", false)
    })?;
    let AutomationTrigger::Script { interval_ms, .. } = automation.trigger else {
        return Ok(quiet);
    };
    let revision: i64 = connection.query_row(
        "SELECT schedule_revision FROM automations WHERE automation_id=?1",
        [automation_id],
        |row| row.get(0),
    )?;
    if automation.status != AutomationStatus::Active || revision != trigger_revision {
        return Ok(quiet);
    }
    let next = now.saturating_add(i64::try_from(interval_ms).unwrap_or(i64::MAX));
    connection.execute(
        "UPDATE automations SET next_run_at=?2 WHERE automation_id=?1",
        params![automation_id, next],
    )?;
    if let AutomationScriptCheck::Failed { error } = check {
        let failure = failure(error);
        let opened = crate::workspace::record_script_failure(
            connection,
            library_id,
            automation_id,
            &failure,
        )?;
        return Ok(RecordedCheck {
            changed: true,
            problem_opened: opened,
        });
    }
    let resolved =
        crate::workspace::resolve_script_failures(connection, library_id, automation_id)?;
    let started = record_new(connection, &automation, revision, &records, now)?;
    Ok(RecordedCheck {
        changed: resolved || started > 0,
        problem_opened: None,
    })
}

/// The failure a script check records: its one-line account is both reason and detail, unless
/// it looks like it carries a credential.
fn failure(error: &str) -> AutomationFailure {
    let line = error
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_ERROR_CHARS)
        .collect::<String>();
    let safe = super::failure::bounded_detail(&line);
    AutomationFailure {
        stage: AutomationFailureStage::Admission,
        code: AutomationFailureCode::ScriptFailed,
        params: safe
            .iter()
            .map(|error| ("error".to_owned(), error.clone()))
            .collect(),
        detail: safe,
    }
}

fn normalize_records(
    records: &[AutomationScriptRecord],
) -> Result<Vec<AutomationScriptRecord>, StoreError> {
    if records.len() > MAX_RECORDS_PER_CHECK {
        return Err(invalid("A script check reports at most 100 records"));
    }
    let text = |value: &Option<String>, maximum: usize| {
        value
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| value.chars().take(maximum).collect::<String>())
    };
    records
        .iter()
        .map(|record| {
            let id = record.id.trim();
            let length = id.chars().count();
            if length == 0 || length > MAX_RECORD_ID_CHARS || id.chars().any(char::is_control) {
                return Err(invalid(
                    "A script record needs an id of 1 to 256 printable characters",
                ));
            }
            Ok(AutomationScriptRecord {
                id: id.to_owned(),
                title: text(&record.title, usize::MAX).map(|title| {
                    title
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                        .chars()
                        .take(MAX_TITLE_CHARS)
                        .collect()
                }),
                url: text(&record.url, usize::MAX).filter(|url| {
                    url.chars().count() <= MAX_URL_CHARS && !url.contains(char::is_whitespace)
                }),
                body: text(&record.body, MAX_BODY_CHARS),
            })
        })
        .collect()
}

/// Each unseen record becomes an immutable Trigger and a decision. Records seen by this trigger
/// revision never fire again, across restarts and repeated output.
fn record_new(
    connection: &Connection,
    automation: &Automation,
    revision: i64,
    records: &[AutomationScriptRecord],
    now: i64,
) -> Result<usize, StoreError> {
    let mut started = 0usize;
    let mut seen = BTreeSet::new();
    for record in records {
        if started == MAX_NEW_RECORDS_PER_CHECK {
            break;
        }
        if !seen.insert(record.id.as_str()) {
            continue;
        }
        let key = format!(
            "script:{}:{revision}:{}",
            automation.automation_id, record.id
        );
        let known: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM automation_script_triggers WHERE semantic_key=?1)",
            [&key],
            |row| row.get(0),
        )?;
        if known {
            continue;
        }
        // Records of one check keep their printed order as distinct occurrence times.
        let at = now + i64::try_from(started).expect("bounded record count");
        connection.execute(
            "INSERT INTO automation_script_triggers(id,automation_id,trigger_revision,record_id,title,url,body,received_at_ms,semantic_key)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?1)",
            params![
                key,
                automation.automation_id,
                revision,
                record.id,
                record.title,
                record.url,
                record.body,
                at
            ],
        )?;
        decide(connection, automation, &key, at)?;
        started += 1;
    }
    if started > 0 {
        connection.execute(
            "UPDATE automations SET last_run_at=?2 WHERE automation_id=?1",
            params![automation.automation_id, now],
        )?;
    }
    Ok(started)
}

/// Dry run records the decision, Run admits it to start, and Ask first holds it for the Inbox,
/// joining the one decision already waiting there.
fn decide(
    connection: &Connection,
    automation: &Automation,
    trigger_id: &str,
    at: i64,
) -> Result<(), StoreError> {
    if automation.mode == AutomationMode::AskFirst
        && let Some(waiting) = waiting_decision(connection, &automation.automation_id)?
    {
        link(connection, &waiting, trigger_id)?;
        connection.execute(
            "UPDATE automation_decisions SET missed_count=missed_count+1,last_scheduled_for_ms=MAX(last_scheduled_for_ms,?2),updated_at_ms=?2 WHERE dispatch_id=?1",
            params![waiting, at],
        )?;
        return Ok(());
    }
    let dispatch = format!(
        "automation-script:{}",
        crate::document::sha256(trigger_id.as_bytes())
    );
    record_decision(
        connection,
        &nodex_core_contracts::Actor::Service {
            kind: nodex_core_contracts::ServiceKind::Automations,
        },
        automation,
        DecisionRecord {
            dispatch: &dispatch,
            due: at,
            now: at,
            trigger: AutomationTriggerKind::Script,
            status: match automation.mode {
                AutomationMode::DryRun => "completed",
                AutomationMode::AskFirst => "held",
                AutomationMode::Run => "admitted",
            },
        },
    )?;
    match automation.mode {
        AutomationMode::Run => {
            connection.execute(
                "UPDATE automation_decisions SET due_at_ms=?2,admitted_at_ms=?2,admission_prompt=?3 WHERE dispatch_id=?1",
                params![dispatch, at, automation.prompt],
            )?;
        }
        AutomationMode::AskFirst => {
            connection.execute(
                "UPDATE automation_decisions SET due_at_ms=?2 WHERE dispatch_id=?1",
                params![dispatch, at],
            )?;
        }
        AutomationMode::DryRun => {}
    }
    link(connection, &dispatch, trigger_id)
}

/// The decision an Ask first script Automation holds: in the Inbox, or still waiting for its
/// message.
fn waiting_decision(
    connection: &Connection,
    automation_id: &str,
) -> Result<Option<String>, StoreError> {
    if let Some(held) = super::firing::held(connection, automation_id)? {
        return Ok(Some(held.dispatch_id));
    }
    Ok(connection
        .query_row(
            "SELECT dispatch_id FROM automation_decisions WHERE automation_id=?1 AND status='held'
               AND page_id IS NULL AND trigger='script' ORDER BY created_at_ms,dispatch_id LIMIT 1",
            [automation_id],
            |row| row.get(0),
        )
        .optional()?)
}

fn link(connection: &Connection, dispatch: &str, trigger_id: &str) -> Result<(), StoreError> {
    connection.execute(
        "INSERT OR IGNORE INTO automation_decision_script_triggers(dispatch_id,trigger_id) VALUES(?1,?2)",
        params![dispatch, trigger_id],
    )?;
    Ok(())
}

/// Whether a decision began from a script record and has not yet been started from the Inbox.
pub(crate) fn is_script_decision(
    connection: &Connection,
    dispatch: &str,
) -> Result<bool, StoreError> {
    Ok(connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM automation_decisions WHERE dispatch_id=?1 AND trigger='script')",
        [dispatch],
        |row| row.get(0),
    )?)
}

pub(super) fn decision_trigger(
    connection: &Connection,
    dispatch: &str,
) -> Result<AutomationTriggerKind, StoreError> {
    let trigger: Option<String> = connection
        .query_row(
            "SELECT trigger FROM automation_decisions WHERE dispatch_id=?1",
            [dispatch],
            |row| row.get(0),
        )
        .optional()?;
    trigger.map_or(Ok(AutomationTriggerKind::Schedule), |trigger| {
        serde_json::from_value(serde_json::Value::String(trigger)).map_err(|_| {
            StoreError::new(
                StoreErrorCode::StoreCorrupt,
                "Invalid Automation trigger",
                false,
            )
        })
    })
}

/// The records a decision carries as evidence, in the order they arrived.
pub(super) fn decision_records(
    connection: &Connection,
    dispatch: &str,
) -> Result<Vec<AutomationScriptRecord>, StoreError> {
    Ok(connection
        .prepare(
            "SELECT record.record_id,record.title,record.url,record.body
             FROM automation_decision_script_triggers link
             JOIN automation_script_triggers record ON record.id=link.trigger_id
             WHERE link.dispatch_id=?1 ORDER BY record.received_at_ms,record.id LIMIT ?2",
        )?
        .query_map(params![dispatch, MAX_EVIDENCE_RECORDS], |row| {
            Ok(AutomationScriptRecord {
                id: row.get(0)?,
                title: row.get(1)?,
                url: row.get(2)?,
                body: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}

/// The record an occurrence began with.
pub(crate) fn first_record(
    connection: &Connection,
    dispatch: &str,
) -> Result<Option<AutomationOccurrenceRecord>, StoreError> {
    Ok(connection
        .query_row(
            "SELECT record.record_id,record.title,record.url
             FROM automation_decision_script_triggers link
             JOIN automation_script_triggers record ON record.id=link.trigger_id
             WHERE link.dispatch_id=?1 ORDER BY record.received_at_ms,record.id LIMIT 1",
            [dispatch],
            |row| {
                Ok(AutomationOccurrenceRecord {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    url: row.get(2)?,
                })
            },
        )
        .optional()?)
}

/// A record whose Inbox message found another decision already waiting joins that decision.
pub(crate) fn absorb_pending(
    connection: &Connection,
    pending: &str,
    held: &str,
    now: i64,
) -> Result<(), StoreError> {
    connection.execute(
        "INSERT OR IGNORE INTO automation_decision_script_triggers(dispatch_id,trigger_id)
         SELECT ?2,trigger_id FROM automation_decision_script_triggers WHERE dispatch_id=?1",
        params![pending, held],
    )?;
    connection.execute(
        "DELETE FROM automation_decision_script_triggers WHERE dispatch_id=?1",
        [pending],
    )?;
    connection.execute(
        "UPDATE automation_decisions SET
           missed_count=missed_count+1+(SELECT missed_count FROM automation_decisions WHERE dispatch_id=?1),
           last_scheduled_for_ms=MAX(last_scheduled_for_ms,(SELECT last_scheduled_for_ms FROM automation_decisions WHERE dispatch_id=?1)),
           updated_at_ms=?3
         WHERE dispatch_id=?2",
        params![pending, held, now],
    )?;
    connection.execute(
        "UPDATE automation_decisions SET status='withdrawn',due_at_ms=NULL,updated_at_ms=?2 WHERE dispatch_id=?1",
        params![pending, now],
    )?;
    Ok(())
}

/// A record that could not reach the Inbox tries again only after a brief outage; otherwise it
/// fails as its own occurrence.
pub(super) fn settle_hold(
    connection: &Connection,
    dispatch: &str,
    retry_at: Option<i64>,
    failure_json: Option<&str>,
    now: i64,
) -> Result<(), StoreError> {
    match retry_at {
        Some(retry) => connection.execute(
            "UPDATE automation_decisions SET due_at_ms=?2,updated_at_ms=?3 WHERE dispatch_id=?1 AND status='held'",
            params![dispatch, retry, now],
        )?,
        None => connection.execute(
            "UPDATE automation_decisions SET status='failed',due_at_ms=NULL,failure_json=?2,updated_at_ms=?3 WHERE dispatch_id=?1 AND status='held'",
            params![dispatch, failure_json, now],
        )?,
    };
    Ok(())
}

/// Pausing stops a script trigger's work that has not reached a chat or the Inbox.
pub(super) fn withdraw_unstarted(
    connection: &Connection,
    automation_id: &str,
    now: i64,
) -> Result<(), StoreError> {
    connection.execute(
        "UPDATE automation_decisions SET status='withdrawn',due_at_ms=NULL,updated_at_ms=?2
         WHERE automation_id=?1 AND trigger='script' AND page_id IS NULL
           AND (status='held' OR (status='admitted' AND NOT EXISTS(
             SELECT 1 FROM automation_execution_runs run WHERE run.dispatch_id=automation_decisions.dispatch_id)))",
        params![automation_id, now],
    )?;
    Ok(())
}

fn invalid(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::InvalidInput, message, false)
}
