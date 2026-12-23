use nodex_core_contracts::BoundModuleContext;
use nodex_core_contracts::automation::{
    Automation, AutomationAttention, AutomationDueWorkLane, AutomationExecutionEnvironment,
    AutomationExecutionKind, AutomationFailureStage, AutomationLease, AutomationLeasePurpose,
    AutomationLeaseStatus, AutomationMode, AutomationNotificationPolicy, AutomationOccurrence,
    AutomationOccurrenceOutcome, AutomationOccurrenceRun, AutomationProblemSummary, AutomationRead,
    AutomationReadValue, AutomationRunState, AutomationStatus, AutomationTrigger,
    AutomationTriggerKind,
};
use nodex_core_contracts::collection::{
    CollectionWindow, CollectionWindowAuthority, CollectionWindowRequest,
};
use rusqlite::{Connection, OptionalExtension, params};

use crate::domain::agent_backend::binding_from_storage;
use crate::infrastructure::collection_window::{WindowCandidate, assemble, normalize_request};
use crate::infrastructure::cursor::{
    self, CollectionCursorSubject, CursorDirection, KeysetCoordinate, KeysetValue,
};
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};

const MAX_ID_LENGTH: usize = 512;

pub(super) fn read(
    connection: &Connection,
    library_id: &str,
    commit_head: i64,
    context: &BoundModuleContext,
    request: AutomationRead,
) -> Result<AutomationReadValue, StoreError> {
    if matches!(context.adapter, nodex_core_contracts::AdapterKind::Agent)
        && !matches!(
            &request,
            AutomationRead::AgentAutomation { .. } | AutomationRead::AgentAutomations { .. }
        )
    {
        return Err(unauthorized(
            "Agent Automation reads require Turn provenance",
        ));
    }
    match request {
        AutomationRead::AutomationExecutionAdmission {
            run_id,
            lease_id,
            dispatch_id,
        } => {
            if !matches!(
                context.adapter,
                nodex_core_contracts::AdapterKind::ElectronHost
                    | nodex_core_contracts::AdapterKind::Test
            ) || context.agent_attribution.is_some()
            {
                return Err(unauthorized(
                    "Automation execution admission belongs to the Host",
                ));
            }
            validate_id("run_id", &run_id)?;
            validate_id("lease_id", &lease_id)?;
            validate_id("dispatch_id", &dispatch_id)?;
            let valid=connection.query_row("SELECT EXISTS(SELECT 1 FROM automation_execution_runs run JOIN automation_execution_leases lease ON lease.dispatch_id=run.dispatch_id AND lease.automation_id=run.automation_id JOIN automation_decisions decision ON decision.dispatch_id=lease.dispatch_id JOIN automations automation ON automation.automation_id=run.automation_id JOIN members owner ON owner.id=automation.owner_member_id AND owner.lifecycle='active' JOIN members grant_owner ON grant_owner.id=json_extract(decision.frozen_authority_json,'$.owner_member_id') AND grant_owner.lifecycle='active' WHERE run.run_id=?1 AND lease.lease_id=?2 AND lease.dispatch_id=?3 AND run.state IN ('starting','running') AND lease.status='claimed' AND lease.expires_at_ms>CAST(unixepoch('subsec')*1000 AS INTEGER) AND decision.status='admitted' AND decision.automation_id=run.automation_id AND lease.automation_revision=decision.automation_revision AND automation.status<>'DELETED' AND (decision.admitted_at_ms IS NOT NULL OR (decision.mode='run' AND automation.mode='run' AND automation.status='ACTIVE' AND automation.automation_revision=decision.automation_revision)) AND (run.page_id IS NULL OR EXISTS(SELECT 1 FROM blocks block WHERE block.id=run.page_id AND block.lifecycle='active')))",params![run_id,lease_id,dispatch_id],|r|r.get(0))?;
            Ok(AutomationReadValue::AutomationExecutionAdmission { valid })
        }
        AutomationRead::AutomationAttention => read_attention(connection, library_id),
        AutomationRead::AutomationHistory {
            include_archived,
            automation_id,
            window,
        } => Ok(AutomationReadValue::AutomationHistory {
            window: read_history(
                connection,
                library_id,
                commit_head,
                &automation_id,
                include_archived,
                &window,
            )?,
        }),
        AutomationRead::AutomationNotificationPolicy { message_id } => {
            validate_id("message_id", &message_id)?;
            let policy:Option<String>=connection.query_row("SELECT notification_policy FROM automation_execution_runs WHERE message_id=?1 ORDER BY created_at DESC,run_id LIMIT 1",[message_id],|r|r.get(0)).optional()?;
            Ok(AutomationReadValue::AutomationNotificationPolicy {
                policy: policy.as_deref().map(parse_policy).transpose()?,
            })
        }
        AutomationRead::AgentAutomations {
            provenance,
            search_query,
            window,
        } => {
            super::agent_command::admit_read(connection, library_id, context, &provenance)?;
            Ok(AutomationReadValue::Automations {
                window: read_definition_window(
                    connection,
                    library_id,
                    commit_head,
                    DefinitionWindowQuery {
                        include_deleted: false,
                        project_id: None,
                        search_query: search_query.as_deref(),
                    },
                    &window,
                )?,
            })
        }
        AutomationRead::AgentAutomation {
            provenance,
            automation_id,
        } => {
            super::agent_command::admit_read(connection, library_id, context, &provenance)?;
            validate_id("automation_id", &automation_id)?;
            let item = read_definition(connection, &automation_id)?;
            Ok(AutomationReadValue::Automation {
                item: item.map(Box::new),
            })
        }
        AutomationRead::ScriptTriggers => {
            if !matches!(
                context.adapter,
                nodex_core_contracts::AdapterKind::ElectronHost
                    | nodex_core_contracts::AdapterKind::Test
            ) || context.agent_attribution.is_some()
            {
                return Err(unauthorized("Script triggers run on the Host"));
            }
            Ok(AutomationReadValue::ScriptTriggers {
                items: super::script::work(connection)?,
            })
        }
        AutomationRead::DueWork { lane } => Ok(AutomationReadValue::DueWork {
            plan: match lane {
                AutomationDueWorkLane::Automations => {
                    super::mutation::plan_definition_due_work(connection)?
                }
                AutomationDueWorkLane::Reminders => {
                    super::reminder::plan_due_work(connection, library_id)?
                }
            },
        }),
        AutomationRead::Automations {
            include_deleted,
            search_query,
            window,
        } => Ok(AutomationReadValue::Automations {
            window: read_definition_window(
                connection,
                library_id,
                commit_head,
                DefinitionWindowQuery {
                    include_deleted: include_deleted.unwrap_or(false),
                    project_id: None,
                    search_query: search_query.as_deref(),
                },
                &window,
            )?,
        }),
        AutomationRead::Automation { automation_id } => {
            validate_id("automation_id", &automation_id)?;
            Ok(AutomationReadValue::Automation {
                item: read_definition(connection, &automation_id)?.map(Box::new),
            })
        }
        AutomationRead::AutomationForExecution { automation_id } => {
            validate_id("automation_id", &automation_id)?;
            let item = read_definition(connection, &automation_id)?;
            if let Some(automation) = &item {
                super::clock::require_owner_available(connection, automation)?;
            }
            if let Some(definition) = &item
                && definition.kind == AutomationExecutionKind::Cron
            {
                super::mutation::validate_cron_project_target(
                    connection,
                    definition.project_id.as_deref(),
                    &definition.cwds,
                    definition.execution_environment,
                    definition.local_environment_config_path.as_deref(),
                )?;
            }
            Ok(AutomationReadValue::Automation {
                item: item.map(Box::new),
            })
        }
        AutomationRead::Leases {
            automation_id,
            include_settled,
            window,
        } => {
            if let Some(automation_id) = automation_id.as_deref() {
                validate_id("automation_id", automation_id)?;
            }
            Ok(AutomationReadValue::Leases {
                window: read_lease_window(
                    connection,
                    library_id,
                    commit_head,
                    automation_id.as_deref(),
                    include_settled.unwrap_or(false),
                    &window,
                )?,
            })
        }
        AutomationRead::Run { run_id } => Ok(AutomationReadValue::Run {
            item: super::run::read_run(connection, &run_id)?.map(Box::new),
        }),
        AutomationRead::Runs {
            automation_id,
            include_archived,
            window,
        } => Ok(AutomationReadValue::Runs {
            window: super::run::read_runs_window(
                connection,
                library_id,
                commit_head,
                automation_id.as_deref(),
                include_archived.unwrap_or(false),
                &window,
            )?,
        }),
        AutomationRead::Occurrences {
            window_start_ms,
            window_end_ms,
            search_query,
            window,
        } => {
            let project_id = context
                .project_id
                .as_ref()
                .map(|value| value.0.as_str())
                .ok_or_else(|| {
                    unauthorized("Scheduled Page occurrences require a bound Project")
                })?;
            Ok(AutomationReadValue::Occurrences {
                window: super::occurrence::read_occurrence_window(
                    connection,
                    library_id,
                    commit_head,
                    super::occurrence::OccurrenceWindowQuery {
                        project_id,
                        window_start_ms,
                        window_end_ms,
                        search_query: search_query.as_deref(),
                    },
                    &window,
                )?,
            })
        }
        AutomationRead::ReminderLeases {
            include_settled,
            window,
        } => Ok(AutomationReadValue::ReminderLeases {
            window: super::reminder::read_lease_window(
                connection,
                library_id,
                commit_head,
                context.project_id.as_ref().map(|value| value.0.as_str()),
                include_settled.unwrap_or(false),
                &window,
            )?,
        }),
        AutomationRead::ReminderSnoozes {
            include_consumed,
            window,
        } => Ok(AutomationReadValue::ReminderSnoozes {
            window: super::reminder::read_snooze_window(
                connection,
                library_id,
                commit_head,
                context.project_id.as_ref().map(|value| value.0.as_str()),
                include_consumed.unwrap_or(false),
                &window,
            )?,
        }),
    }
}

struct DefinitionWindowQuery<'a> {
    include_deleted: bool,
    project_id: Option<&'a str>,
    search_query: Option<&'a str>,
}

fn read_definition_window(
    connection: &Connection,
    library_id: &str,
    commit_head: i64,
    query: DefinitionWindowQuery<'_>,
    request: &CollectionWindowRequest,
) -> Result<CollectionWindow<Automation>, StoreError> {
    let normalized = normalize_request(request)?;
    let search_query = query
        .search_query
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if search_query.is_some_and(|value| value.len() > 512) {
        return Err(invalid("Automation search query is too long"));
    }
    let fingerprint = cursor::query_fingerprint(&(
        "automation_definitions_v2",
        query.include_deleted,
        query.project_id,
        search_query,
    ))?;
    let subject = CollectionCursorSubject {
        kind: "automation_definitions",
        library_id,
        query_fingerprint: &fingerprint,
    };
    let after = normalized
        .after
        .map(|encoded| cursor::decode(connection, encoded, subject))
        .transpose()?
        .map(|(direction, coordinate)| {
            if direction != CursorDirection::Forward || coordinate.values.len() != 1 {
                return Err(invalid("Automation definition cursor is incompatible"));
            }
            let [
                KeysetValue::Integer {
                    value: created_at_ms,
                },
            ] = coordinate.values.as_slice()
            else {
                return Err(invalid(
                    "Automation definition cursor coordinate is invalid",
                ));
            };
            Ok((*created_at_ms, coordinate.stable_id))
        })
        .transpose()?;
    let mut statement = connection.prepare(
        "SELECT automation_id, automation_revision, kind, status, target_session_id, name, \
                prompt, rrule, model, reasoning_effort, service_tier, cwds_json, \
                agent_backend_driver, \
                agent_backend_instance_id, execution_environment, \
                local_environment_config_path, next_run_at, last_run_at, created_at, updated_at, notification_policy, \
                project_id, mode, runbook_page_id, owner_member_id, condition_text, timezone, jitter_salt, scope_project_id, trigger_kind, event_filter_json, \
                script_command, script_interval_ms, script_working_directory, maintained_page_id \
         FROM automations \
         WHERE (?1 OR status <> 'DELETED') \
           AND (?2 IS NULL OR created_at > ?2 OR (created_at = ?2 AND automation_id > ?3)) \
           AND (?5 IS NULL OR (kind = 'cron' AND project_id = ?5) \
                OR (kind = 'heartbeat' AND EXISTS (SELECT 1 FROM project_sessions s \
                    WHERE s.id = target_session_id AND s.project_id = ?5))) \
           AND (?6 IS NULL OR instr(lower(name), lower(?6)) > 0 \
                OR instr(lower(prompt), lower(?6)) > 0 \
                OR instr(lower(automation_id), lower(?6)) > 0) \
         ORDER BY created_at, automation_id LIMIT ?4",
    )?;
    let rows = statement
        .query_map(
            params![
                query.include_deleted,
                after.as_ref().map(|value| value.0),
                after.as_ref().map(|value| value.1.as_str()),
                i64::try_from(normalized.first + 1)
                    .map_err(|_| invalid("Automation definition window size is invalid"))?,
                query.project_id,
                search_query,
            ],
            definition_from_row,
        )?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| corrupt("Automation definition column types are invalid"))?
        .into_iter()
        .map(|item| enrich_definition(connection, item, false))
        .collect::<Result<Vec<_>, _>>()?;
    let candidates = rows.into_iter().map(|item| WindowCandidate {
        coordinate: KeysetCoordinate {
            values: vec![KeysetValue::Integer {
                value: item.created_at_ms,
            }],
            stable_id: item.automation_id.clone(),
        },
        item,
    });
    assemble(
        candidates,
        normalized.first,
        CollectionWindowAuthority {
            projection_revision: commit_head,
        },
        |coordinate| {
            cursor::mint(
                connection,
                subject,
                CursorDirection::Forward,
                coordinate.clone(),
            )
        },
    )
}

pub(super) fn read_definition(
    connection: &Connection,
    automation_id: &str,
) -> Result<Option<Automation>, StoreError> {
    read_definition_with_binding(connection, automation_id, false)
}

pub(super) fn read_legacy_definition(
    connection: &Connection,
    automation_id: &str,
) -> Result<Option<Automation>, StoreError> {
    read_definition_with_binding(connection, automation_id, true)
}

fn read_definition_with_binding(
    connection: &Connection,
    automation_id: &str,
    legacy: bool,
) -> Result<Option<Automation>, StoreError> {
    let identity_columns = if legacy {
        "agent_backend_kind, agent_backend_instance_config_id"
    } else {
        "agent_backend_driver, agent_backend_instance_id"
    };
    let trigger_columns = if legacy {
        ", agent_backend_definition_id"
    } else {
        ", trigger_kind, event_filter_json, script_command, script_interval_ms, script_working_directory, maintained_page_id"
    };
    let definition = connection
        .query_row(
            &format!("SELECT automation_id, automation_revision, kind, status, target_session_id, name, \
                    prompt, rrule, model, reasoning_effort, service_tier, cwds_json, \
                    {identity_columns}, execution_environment, \
                    local_environment_config_path, next_run_at, last_run_at, created_at, updated_at, notification_policy, \
                project_id, mode, runbook_page_id, owner_member_id, condition_text, timezone, jitter_salt, scope_project_id {trigger_columns} \
             FROM automations WHERE automation_id = ?1"),
            [automation_id],
            |row| decode_definition(row, legacy),
        )
        .optional()
        .map_err(|_| corrupt("Automation definition column types are invalid"))?;
    definition
        .map(|item| enrich_definition(connection, item, legacy))
        .transpose()
}

fn definition_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Automation> {
    decode_definition(row, false)
}

fn decode_definition(row: &rusqlite::Row<'_>, legacy: bool) -> rusqlite::Result<Automation> {
    let kind = parse_kind(row.get::<_, String>(2)?).map_err(rusqlite_conversion)?;
    let status = parse_status(row.get::<_, String>(3)?).map_err(rusqlite_conversion)?;
    let environment = parse_environment(row.get::<_, String>(14)?).map_err(rusqlite_conversion)?;
    let cwds_json = row.get::<_, String>(11)?;
    let cwds = serde_json::from_str::<Vec<String>>(&cwds_json)
        .map_err(|_| rusqlite_conversion("Automation cwd JSON is invalid".to_owned()))?;
    let driver: String = row.get(12)?;
    let backend_binding = if legacy {
        crate::infrastructure::agent_identity_migration::legacy_binding(
            &driver,
            row.get::<_, Option<String>>(29)?.as_deref(),
            row.get::<_, Option<String>>(13)?.as_deref(),
        )
        .map_err(|error| rusqlite_conversion(error.to_string()))?
    } else {
        binding_from_storage(driver, row.get(13)?)
            .map_err(|message| rusqlite_conversion(message.to_owned()))?
    };
    // The clock backfill predates event Automations and freezes clock snapshots only.
    let trigger_kind = if legacy {
        "clock".to_owned()
    } else {
        row.get(29)?
    };
    let trigger = match trigger_kind.as_str() {
        "clock" => {
            let salt: String = row.get(27)?;
            if salt.is_empty() || salt.len() > 512 {
                return Err(rusqlite_conversion(
                    "Stored clock trigger jitter salt is invalid".into(),
                ));
            }
            let rrule = if legacy {
                use crate::infrastructure::automation_trigger_migration::LEGACY_DEFAULT_RRULE;

                row.get::<_, Option<String>>(7)?
                    .filter(|rule| !rule.trim().is_empty())
                    .unwrap_or_else(|| LEGACY_DEFAULT_RRULE.to_owned())
            } else {
                row.get(7)?
            };
            AutomationTrigger::Clock {
                rrule,
                timezone: row.get(26)?,
                next_run_at_ms: row.get(16)?,
            }
        }
        "event" => AutomationTrigger::Event {
            filter: serde_json::from_str(&row.get::<_, String>(30)?).map_err(|_| {
                rusqlite_conversion("Stored event trigger filter is invalid".into())
            })?,
        },
        "script" => AutomationTrigger::Script {
            command: row.get(31)?,
            interval_ms: u64::try_from(row.get::<_, i64>(32)?).map_err(|_| {
                rusqlite_conversion("Stored script trigger interval is invalid".into())
            })?,
            working_directory: row.get(33)?,
            next_check_at_ms: row.get(16)?,
        },
        _ => {
            return Err(rusqlite_conversion(
                "Stored Automation trigger kind is invalid".into(),
            ));
        }
    };
    Ok(Automation {
        import_origin: None,
        scope: row.get::<_, Option<String>>(28)?.map_or(
            nodex_core_contracts::automation::AutomationScope::Space,
            |project_id| nodex_core_contracts::automation::AutomationScope::Project { project_id },
        ),
        owner_member_id: row.get(24)?,
        condition_text: row.get(25)?,
        trigger,
        automation_id: row.get(0)?,
        automation_revision: row.get(1)?,
        kind,
        status,
        project_id: row.get(21)?,
        target_session_id: row.get(4)?,
        notification_policy: if legacy {
            match row.get::<_, Option<String>>(20)? {
                None => AutomationNotificationPolicy::EveryRun,
                Some(_) => AutomationNotificationPolicy::WhenReported,
            }
        } else {
            parse_policy(&row.get::<_, String>(20)?)?
        },
        mode: match row.get::<_, String>(22)?.as_str() {
            "ask_first" => AutomationMode::AskFirst,
            "dry_run" => AutomationMode::DryRun,
            "run" => AutomationMode::Run,
            _ => {
                return Err(rusqlite_conversion("Invalid scheduled mode choice".into()));
            }
        },
        runbook_page_id: row.get(23)?,
        runbook_title: None,
        maintained_page_id: if legacy { None } else { row.get(34)? },
        maintained_page_title: None,
        held_decision: None,
        name: row.get(5)?,
        prompt: row.get(6)?,
        model: row.get(8)?,
        reasoning_effort: row.get(9)?,
        service_tier: row.get(10)?,
        backend_binding,
        cwds,
        execution_environment: environment,
        local_environment_config_path: row.get(15)?,
        last_run_at_ms: row.get(17)?,
        created_at_ms: row.get(18)?,
        updated_at_ms: row.get(19)?,
    })
}

fn enrich_definition(
    connection: &Connection,
    mut item: Automation,
    legacy: bool,
) -> Result<Automation, StoreError> {
    item.held_decision = if legacy {
        super::firing::held_legacy_clock(connection, &item.automation_id)?
    } else {
        super::firing::held(connection, &item.automation_id)?
    };
    if !legacy {
        item.import_origin = connection
            .query_row(
                "SELECT agent, source_home, source_automation_id FROM automation_import_origins
             WHERE automation_id=?1",
                [&item.automation_id],
                |row| {
                    use nodex_core_contracts::automation::{
                        AutomationImportAgent, AutomationImportOrigin,
                    };
                    let agent = match row.get::<_, String>(0)?.as_str() {
                        "codex" => AutomationImportAgent::Codex,
                        "claude" => AutomationImportAgent::Claude,
                        _ => {
                            return Err(rusqlite_conversion(
                                "Stored Automation import Agent is invalid".into(),
                            ));
                        }
                    };
                    Ok(AutomationImportOrigin {
                        agent,
                        source_home: row.get(1)?,
                        source_automation_id: row.get(2)?,
                    })
                },
            )
            .optional()?;
    }
    item.runbook_title = active_page_title(connection, item.runbook_page_id.as_deref())?;
    item.maintained_page_title = active_page_title(connection, item.maintained_page_id.as_deref())?;
    validate_definition(item)
}

fn active_page_title(
    connection: &Connection,
    page_id: Option<&str>,
) -> Result<Option<String>, StoreError> {
    Ok(connection.query_row(
        "SELECT COALESCE(materialization.title,'') FROM pages page \
         JOIN blocks block ON block.id=page.block_id AND block.lifecycle='active' \
         LEFT JOIN document_materializations materialization ON materialization.document_id=page.document_id \
         WHERE page.block_id=?1", [page_id], |row| row.get(0),
    ).optional()?)
}

pub(super) fn import_agent_literal(
    agent: nodex_core_contracts::automation::AutomationImportAgent,
) -> &'static str {
    use nodex_core_contracts::automation::AutomationImportAgent;
    match agent {
        AutomationImportAgent::Codex => "codex",
        AutomationImportAgent::Claude => "claude",
    }
}

fn validate_definition(definition: Automation) -> Result<Automation, StoreError> {
    validate_id("stored automation_id", &definition.automation_id)
        .map_err(|_| corrupt("Stored Automation id is invalid"))?;
    if definition.automation_revision < 1
        || definition.name.trim().is_empty()
        || definition.created_at_ms < 0
        || definition.updated_at_ms < definition.created_at_ms
        || definition.last_run_at_ms.is_some_and(|value| value < 0)
    {
        return Err(corrupt("Stored Automation definition is invalid"));
    }
    match &definition.trigger {
        AutomationTrigger::Clock {
            rrule,
            timezone,
            next_run_at_ms,
        } => {
            if rrule.trim().is_empty() || rrule.len() > 16 * 1024 {
                return Err(corrupt("Stored clock trigger rrule is invalid"));
            }
            if timezone.parse::<chrono_tz::Tz>().is_err() {
                return Err(corrupt("Stored clock trigger timezone is invalid"));
            }
            if next_run_at_ms.is_some_and(|instant| instant < 0) {
                return Err(corrupt("Stored clock trigger next_run_at_ms is invalid"));
            }
        }
        AutomationTrigger::Event { filter } => {
            if definition.kind != AutomationExecutionKind::Cron {
                return Err(corrupt(
                    "A heartbeat continues its Session on a clock or script trigger",
                ));
            }
            super::event_filter::validate_filter(filter).map_err(corrupt)?;
        }
        AutomationTrigger::Script {
            command,
            interval_ms,
            working_directory,
            next_check_at_ms,
        } => {
            if command.trim().is_empty()
                || !super::script::INTERVAL_MS.contains(interval_ms)
                || working_directory.is_empty()
                || next_check_at_ms.is_some_and(|instant| instant < 0)
            {
                return Err(corrupt("Stored script trigger is invalid"));
            }
        }
    }
    for (label, value, max_bytes) in [
        ("model", definition.model.as_deref(), 512),
        (
            "reasoning_effort",
            definition.reasoning_effort.as_deref(),
            64,
        ),
        ("service_tier", definition.service_tier.as_deref(), 64),
    ] {
        if value.is_some_and(|value| {
            value.trim().is_empty()
                || value.trim() != value
                || value.len() > max_bytes
                || value.chars().any(char::is_control)
        }) {
            let message = format!("Stored Automation {label} is invalid");
            return Err(corrupt(&message));
        }
    }
    Ok(definition)
}

fn read_lease_window(
    connection: &Connection,
    library_id: &str,
    commit_head: i64,
    automation_id: Option<&str>,
    include_settled: bool,
    request: &CollectionWindowRequest,
) -> Result<CollectionWindow<AutomationLease>, StoreError> {
    let normalized = normalize_request(request)?;
    let fingerprint =
        cursor::query_fingerprint(&("automation_leases_v1", automation_id, include_settled))?;
    let subject = CollectionCursorSubject {
        kind: "automation_leases",
        library_id,
        query_fingerprint: &fingerprint,
    };
    let after = normalized
        .after
        .map(|encoded| cursor::decode(connection, encoded, subject))
        .transpose()?
        .map(|(direction, coordinate)| {
            if direction != CursorDirection::Forward || coordinate.values.len() != 2 {
                return Err(invalid("Automation lease cursor is incompatible"));
            }
            let [
                KeysetValue::Integer {
                    value: scheduled_for_ms,
                },
                KeysetValue::Integer { value: attempt },
            ] = coordinate.values.as_slice()
            else {
                return Err(invalid("Automation lease cursor coordinate is invalid"));
            };
            Ok((*scheduled_for_ms, *attempt, coordinate.stable_id))
        })
        .transpose()?;
    let mut statement = connection.prepare(
        "SELECT lease_id, automation_id, scheduled_for_ms, attempt, status, claimed_at_ms, \
                expires_at_ms, settled_at_ms, retry_at_ms, reason_code, dispatch_id, automation_revision, purpose \
         FROM automation_execution_leases \
         WHERE (?1 IS NULL OR automation_id = ?1) AND (?2 OR status = 'claimed') \
           AND (?3 IS NULL OR scheduled_for_ms < ?3 \
             OR (scheduled_for_ms = ?3 AND attempt < ?4) \
             OR (scheduled_for_ms = ?3 AND attempt = ?4 AND lease_id < ?5)) \
         ORDER BY scheduled_for_ms DESC, attempt DESC, lease_id DESC LIMIT ?6",
    )?;
    let rows = statement
        .query_map(
            params![
                automation_id,
                include_settled,
                after.as_ref().map(|value| value.0),
                after.as_ref().map(|value| value.1),
                after.as_ref().map(|value| value.2.as_str()),
                i64::try_from(normalized.first + 1)
                    .map_err(|_| invalid("Automation lease window size is invalid"))?,
            ],
            lease_from_row,
        )?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| corrupt("Automation lease column types are invalid"))?
        .into_iter()
        .map(|item| enrich_lease(connection, item))
        .collect::<Result<Vec<_>, _>>()?;
    let candidates = rows.into_iter().map(|item| WindowCandidate {
        coordinate: KeysetCoordinate {
            values: vec![
                KeysetValue::Integer {
                    value: item.scheduled_for_ms,
                },
                KeysetValue::Integer {
                    value: i64::from(item.attempt),
                },
            ],
            stable_id: item.lease_id.clone(),
        },
        item,
    });
    assemble(
        candidates,
        normalized.first,
        CollectionWindowAuthority {
            projection_revision: commit_head,
        },
        |coordinate| {
            cursor::mint(
                connection,
                subject,
                CursorDirection::Forward,
                coordinate.clone(),
            )
        },
    )
}

pub(super) fn read_lease(
    connection: &Connection,
    lease_id: &str,
) -> Result<Option<AutomationLease>, StoreError> {
    connection
        .query_row(
            "SELECT lease_id, automation_id, scheduled_for_ms, attempt, status, claimed_at_ms, \
                    expires_at_ms, settled_at_ms, retry_at_ms, reason_code, dispatch_id, automation_revision, purpose \
             FROM automation_execution_leases WHERE lease_id = ?1",
            [lease_id],
            lease_from_row,
        )
        .optional()
        .map_err(|_| corrupt("Automation lease column types are invalid"))?
        .map(|item| enrich_lease(connection, item))
        .transpose()
}

fn lease_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AutomationLease> {
    let attempt = row.get::<_, i64>(3)?;
    let attempt = u32::try_from(attempt)
        .map_err(|_| rusqlite_conversion("Automation lease attempt is invalid".to_owned()))?;
    Ok(AutomationLease {
        execution_automation: None,
        lease_id: row.get(0)?,
        dispatch_id: row.get(10)?,
        automation_revision: row.get(11)?,
        automation_id: row.get(1)?,
        scheduled_for_ms: row.get(2)?,
        attempt,
        status: parse_lease_status(row.get::<_, String>(4)?).map_err(rusqlite_conversion)?,
        claimed_at_ms: row.get(5)?,
        expires_at_ms: row.get(6)?,
        settled_at_ms: row.get(7)?,
        retry_at_ms: row.get(8)?,
        reason_code: row.get(9)?,
        purpose: match row.get::<_, String>(12)?.as_str() {
            "hold" => AutomationLeasePurpose::Hold,
            "run" => AutomationLeasePurpose::Run,
            _ => {
                return Err(rusqlite_conversion(
                    "Invalid scheduled lease purpose".into(),
                ));
            }
        },
        admission: None,
        trigger: AutomationTriggerKind::Schedule,
        script_records: Vec::new(),
    })
}

fn enrich_lease(
    connection: &Connection,
    mut lease: AutomationLease,
) -> Result<AutomationLease, StoreError> {
    if lease.purpose == AutomationLeasePurpose::Run {
        lease.admission = super::firing::admission(connection, &lease.dispatch_id)?;
    }
    lease.trigger = super::script::decision_trigger(connection, &lease.dispatch_id)?;
    lease.script_records = super::script::decision_records(connection, &lease.dispatch_id)?;
    lease.execution_automation =
        super::clock::execution_automation(connection, &lease.dispatch_id)?;
    validate_lease(lease)
}

fn validate_lease(lease: AutomationLease) -> Result<AutomationLease, StoreError> {
    validate_id("stored Automation dispatch id", &lease.dispatch_id)
        .map_err(|_| corrupt("Stored Automation dispatch id is invalid"))?;
    if lease.lease_id.is_empty()
        || lease.lease_id.len() > MAX_ID_LENGTH
        || lease.automation_id.is_empty()
        || lease.automation_id.len() > MAX_ID_LENGTH
        || lease.scheduled_for_ms < 0
        || lease.attempt == 0
        || lease.automation_revision < 1
        || lease.claimed_at_ms < 0
        || lease.expires_at_ms <= lease.claimed_at_ms
    {
        return Err(corrupt("Stored Automation lease is invalid"));
    }
    Ok(lease)
}

pub(super) fn kind_string(value: AutomationExecutionKind) -> &'static str {
    match value {
        AutomationExecutionKind::Cron => "cron",
        AutomationExecutionKind::Heartbeat => "heartbeat",
    }
}

pub(super) fn status_string(value: AutomationStatus) -> &'static str {
    match value {
        AutomationStatus::Active => "ACTIVE",
        AutomationStatus::Paused => "PAUSED",
        AutomationStatus::Deleted => "DELETED",
    }
}

pub(super) fn environment_string(value: AutomationExecutionEnvironment) -> &'static str {
    match value {
        AutomationExecutionEnvironment::Local => "local",
        AutomationExecutionEnvironment::Worktree => "worktree",
    }
}

fn parse_kind(value: String) -> Result<AutomationExecutionKind, String> {
    match value.as_str() {
        "cron" => Ok(AutomationExecutionKind::Cron),
        "heartbeat" => Ok(AutomationExecutionKind::Heartbeat),
        _ => Err("Automation kind is invalid".to_owned()),
    }
}

fn parse_status(value: String) -> Result<AutomationStatus, String> {
    match value.as_str() {
        "ACTIVE" => Ok(AutomationStatus::Active),
        "PAUSED" => Ok(AutomationStatus::Paused),
        "DELETED" => Ok(AutomationStatus::Deleted),
        _ => Err("Automation status is invalid".to_owned()),
    }
}

fn parse_environment(value: String) -> Result<AutomationExecutionEnvironment, String> {
    match value.as_str() {
        "local" => Ok(AutomationExecutionEnvironment::Local),
        "worktree" => Ok(AutomationExecutionEnvironment::Worktree),
        _ => Err("Automation execution environment is invalid".to_owned()),
    }
}

fn parse_lease_status(value: String) -> Result<AutomationLeaseStatus, String> {
    match value.as_str() {
        "claimed" => Ok(AutomationLeaseStatus::Claimed),
        "completed" => Ok(AutomationLeaseStatus::Completed),
        "failed" => Ok(AutomationLeaseStatus::Failed),
        "cancelled" => Ok(AutomationLeaseStatus::Cancelled),
        _ => Err("Automation lease status is invalid".to_owned()),
    }
}

fn validate_id(label: &str, value: &str) -> Result<(), StoreError> {
    if !value.trim().is_empty()
        && value.trim() == value
        && value.len() <= MAX_ID_LENGTH
        && value != "."
        && value != ".."
        && !value.contains(['/', '\\'])
    {
        return Ok(());
    }
    Err(invalid(&format!("{label} is invalid")))
}

fn rusqlite_conversion(message: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(
        0,
        rusqlite::types::Type::Text,
        Box::new(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            message,
        )),
    )
}

fn invalid(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::InvalidInput, message, false)
}

fn corrupt(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::StoreCorrupt, message, false)
}

fn unauthorized(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::Unauthorized, message, false)
}

fn read_history(
    connection: &Connection,
    library: &str,
    head: i64,
    automation: &str,
    include_archived: bool,
    request: &CollectionWindowRequest,
) -> Result<CollectionWindow<AutomationOccurrence>, StoreError> {
    validate_id("automation_id", automation)?;
    let normalized = normalize_request(request)?;
    let fingerprint =
        cursor::query_fingerprint(&("automation_history", automation, include_archived))?;
    let subject = CollectionCursorSubject {
        kind: "automation_decisions",
        library_id: library,
        query_fingerprint: &fingerprint,
    };
    let after = normalized
        .after
        .map(|encoded| cursor::decode(connection, encoded, subject))
        .transpose()?
        .map(|(direction, coordinate)| {
            if direction != CursorDirection::Forward {
                return Err(invalid("Automation decision cursor direction is invalid"));
            }
            let [KeysetValue::Integer { value }] = coordinate.values.as_slice() else {
                return Err(invalid("Automation decision cursor is invalid"));
            };
            Ok((*value, coordinate.stable_id))
        })
        .transpose()?;
    let mut stmt=connection.prepare(
    "SELECT d.dispatch_id,d.trigger,d.mode,
       CASE WHEN d.trigger IN ('inbox','manual') THEN COALESCE(d.admitted_at_ms,d.created_at_ms) ELSE d.first_scheduled_for_ms END AS occurred,
       d.first_scheduled_for_ms,d.last_scheduled_for_ms,d.missed_count,d.reason,json_extract(d.assessment_json,'$.matched'),
       d.archived_at_ms,d.created_at_ms,action.status,action.failure_json,action.page_id,action.settled_at_ms,action.dispatch_id,
       (SELECT count(*) FROM automation_execution_leases l WHERE l.dispatch_id=action.dispatch_id)
     FROM automation_decisions d
     JOIN automation_decisions action ON action.dispatch_id=CASE WHEN d.mode='dry_run' THEN d.dispatch_id ELSE COALESCE(json_extract(d.assessment_json,'$.action_decision_id'),d.dispatch_id) END
     WHERE d.automation_id=?1 AND (?2 OR d.archived_at_ms IS NULL)
      AND (?3 IS NULL OR occurred<?3 OR (occurred=?3 AND d.dispatch_id>?4))
     ORDER BY occurred DESC,d.dispatch_id LIMIT ?5")?;
    let mut run_stmt=connection.prepare("SELECT run_id,session_id,page_id,source_cwd,state,summary,read_at,created_at,settled_at_ms FROM automation_execution_runs WHERE dispatch_id=?1 ORDER BY created_at,run_id")?;
    let mut rows = stmt.query(params![
        automation,
        include_archived,
        after.as_ref().map(|a| a.0),
        after.as_ref().map(|a| a.1.as_str()),
        i64::try_from(normalized.first + 1)
            .map_err(|_| invalid("Invalid Automation history limit"))?
    ])?;
    let mut candidates = Vec::new();
    while let Some(r) = rows.next()? {
        let runs = run_stmt
            .query_map([r.get::<_, String>(15)?], |run| {
                Ok(AutomationOccurrenceRun {
                    run_id: run.get(0)?,
                    session_id: run.get(1)?,
                    page_id: run.get(2)?,
                    source_cwd: run.get(3)?,
                    state: serde_json::from_value(serde_json::Value::String(run.get(4)?))
                        .map_err(|_| rusqlite::Error::InvalidQuery)?,
                    summary: run.get(5)?,
                    read_at_ms: run.get(6)?,
                    created_at_ms: run.get(7)?,
                    settled_at_ms: run.get(8)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let trigger = serde_json::from_value(serde_json::Value::String(r.get(1)?))
            .map_err(|_| corrupt("Invalid Automation trigger"))?;
        let clock = matches!(
            trigger,
            AutomationTriggerKind::Schedule | AutomationTriggerKind::Inbox
        );
        let mut item = AutomationOccurrence {
            dispatch_id: r.get(0)?,
            automation_id: automation.to_owned(),
            trigger,
            mode: serde_json::from_value(serde_json::Value::String(r.get(2)?))
                .map_err(|_| corrupt("Invalid Automation mode"))?,
            occurred_at_ms: r.get(3)?,
            first_due_at_ms: if clock { r.get(4)? } else { None },
            last_due_at_ms: if clock { r.get(5)? } else { None },
            missed_count: r.get(6)?,
            reason: r.get(7)?,
            matched: r.get(8)?,
            record: super::script::first_record(connection, &r.get::<_, String>(0)?)?,
            archived_at_ms: r.get(9)?,
            created_at_ms: r.get(10)?,
            failure: r
                .get::<_, Option<String>>(12)?
                .as_deref()
                .map(serde_json::from_str)
                .transpose()
                .map_err(|_| corrupt("Invalid Automation failure"))?,
            page_id: r
                .get::<_, Option<String>>(13)?
                .or_else(|| runs.iter().find_map(|run| run.page_id.clone())),
            settled_at_ms: r.get(14)?,
            attempts: r.get(16)?,
            runs,
            outcome: AutomationOccurrenceOutcome::Starting,
        };
        item.outcome = occurrence_outcome(&r.get::<_, String>(11)?, &item)?;
        candidates.push(WindowCandidate {
            coordinate: KeysetCoordinate {
                values: vec![KeysetValue::Integer {
                    value: item.occurred_at_ms,
                }],
                stable_id: item.dispatch_id.clone(),
            },
            item,
        });
    }
    assemble(
        candidates,
        normalized.first,
        CollectionWindowAuthority {
            projection_revision: head,
        },
        |coordinate| {
            cursor::mint(
                connection,
                subject,
                CursorDirection::Forward,
                coordinate.clone(),
            )
        },
    )
}

pub(super) fn parse_policy(value: &str) -> rusqlite::Result<AutomationNotificationPolicy> {
    match value {
        "when_reported" => Ok(AutomationNotificationPolicy::WhenReported),
        "every_run" => Ok(AutomationNotificationPolicy::EveryRun),
        _ => Err(rusqlite_conversion(
            "Invalid Automation notification policy".into(),
        )),
    }
}

fn occurrence_outcome(
    status: &str,
    item: &AutomationOccurrence,
) -> Result<AutomationOccurrenceOutcome, StoreError> {
    use AutomationOccurrenceOutcome::*;
    let has = |state| item.runs.iter().any(|r| r.state == state);
    Ok(match status {
        "held" => Waiting,
        "withdrawn" => Withdrawn,
        "skipped" => Skipped,
        // Event admission creates its run atomically. Older Page launches recorded
        // only the match, whereas a clock dispatch can still be awaiting its lease.
        "admitted" if item.trigger == AutomationTriggerKind::Event && item.runs.is_empty() => {
            Matched
        }
        "admitted" if has(AutomationRunState::Running) => Running,
        "admitted" if has(AutomationRunState::Starting) => Starting,
        "admitted" if has(AutomationRunState::Stopped) => Stopped,
        "admitted" if item.runs.iter().any(|run| run.session_id.is_some()) => Running,
        "admitted" => Starting,
        "failed" | "completed"
            if has(AutomationRunState::Stopped) && !has(AutomationRunState::Failed) =>
        {
            Stopped
        }
        "failed"
            if item
                .failure
                .as_ref()
                .is_some_and(|f| f.stage != AutomationFailureStage::Running) =>
        {
            DidNotStart
        }
        "failed" => Failed,
        "completed" if item.matched == Some(false) => NotMatched,
        "completed" if item.mode == AutomationMode::DryRun => DryRun,
        "completed" if has(AutomationRunState::Failed) => Failed,
        "completed" if has(AutomationRunState::Reported) => Reported,
        "completed" => Quiet,
        _ => return Err(corrupt("Invalid Automation decision state")),
    })
}

fn read_attention(
    connection: &Connection,
    library: &str,
) -> Result<AutomationReadValue, StoreError> {
    let mut stmt=connection.prepare(
 "WITH unread AS (
    SELECT r.automation_id,json_group_array(json_object('run_id',r.run_id,'session_id',r.session_id) ORDER BY r.created_at DESC,r.run_id) AS runs
    FROM automation_execution_runs r LEFT JOIN automation_decisions d ON d.dispatch_id=r.dispatch_id
    WHERE r.state='reported' AND r.read_at IS NULL AND d.archived_at_ms IS NULL GROUP BY r.automation_id)
  SELECT a.automation_id,COALESCE(u.runs,'[]'),
   EXISTS(SELECT 1 FROM automation_decisions d JOIN automation_decisions action
      ON action.dispatch_id=CASE WHEN d.mode='dry_run' THEN d.dispatch_id ELSE COALESCE(json_extract(d.assessment_json,'$.action_decision_id'),d.dispatch_id) END
      WHERE d.automation_id=a.automation_id AND action.status='admitted'
        AND (action.trigger<>'event' OR EXISTS(
          SELECT 1 FROM automation_execution_runs r WHERE r.dispatch_id=action.dispatch_id
            AND r.state IN ('starting','running'))))
    OR EXISTS(SELECT 1 FROM automation_execution_runs r WHERE r.automation_id=a.automation_id AND r.state IN ('starting','running')),
   p.id,json_extract(p.evidence_json,'$.failure'),p.consecutive_failures,p.last_failure_at_ms,
   sum(COALESCE(json_array_length(u.runs),0)) OVER ()
  FROM automations a LEFT JOIN unread u USING(automation_id)
  LEFT JOIN problems p ON p.library_id=?1 AND p.kind='automation_failing' AND p.scope=a.automation_id AND p.resolved_at_ms IS NULL AND p.opened_at_ms IS NOT NULL
  WHERE a.status<>'DELETED' ORDER BY a.automation_id")?;
    let mut rows = stmt.query([library])?;
    let mut items = Vec::new();
    let mut unread_total = 0;
    while let Some(row) = rows.next()? {
        let problem = match row.get::<_, Option<String>>(3)? {
            None => None,
            Some(problem_id) => Some(AutomationProblemSummary {
                problem_id,
                failure: serde_json::from_str(&row.get::<_, String>(4)?)
                    .map_err(|_| corrupt("Invalid Automation Problem"))?,
                consecutive_failures: row.get(5)?,
                last_failure_at_ms: row.get(6)?,
            }),
        };
        let item = AutomationAttention {
            automation_id: row.get(0)?,
            unread_runs: serde_json::from_str(&row.get::<_, String>(1)?)
                .map_err(|_| corrupt("Invalid Automation unread runs"))?,
            running: row.get(2)?,
            problem,
        };
        unread_total = row.get(7)?;
        items.push(item);
    }
    Ok(AutomationReadValue::AutomationAttention {
        items,
        unread_total,
    })
}
