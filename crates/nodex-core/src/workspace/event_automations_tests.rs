use super::*;
use crate::automation::AutomationModule;
use nodex_core_contracts::{
    CoreErrorCode, ModuleApplyRequest, ModuleReadRequest, StoreEpoch, agent::AgentTurnProvenance,
    automation::*, automation_assessment::*,
};
use rusqlite::params;

fn automation(w: &TestWorkspace, id: &str, mode: AutomationMode) -> Automation {
    configured_automation(w, id, mode, None)
}
fn configured_automation(
    w: &TestWorkspace,
    id: &str,
    mode: AutomationMode,
    runbook: Option<&str>,
) -> Automation {
    create_automation(w, id, event_input(id, mode, runbook))
}

fn automation_with_comments(w: &TestWorkspace, mode: AutomationMode) {
    let mut input = event_input("automation", mode, None);
    let AutomationTriggerInput::Event { filter } = &mut input.trigger else {
        panic!("Expected an event trigger");
    };
    filter.events.push(AutomationSourceEventKind::Comment);
    create_automation(w, "automation", input);
}

fn create_automation(w: &TestWorkspace, id: &str, input: AutomationInput) -> Automation {
    apply(
        &w.module,
        &format!("root-{id}"),
        ProjectWorkspaceIntent::UpdateProject {
            project_id: "project:default".into(),
            expected_binding_revision: match read(
                &w.module,
                ProjectWorkspaceRead::Project {
                    project_id: "project:default".into(),
                },
            ) {
                ProjectWorkspaceReadValue::Project { project: p } => p.binding_revision,
                _ => panic!("Project"),
            },
            name: None,
            description: None,
            appearance: None,
            source_roots: Some(vec![
                nodex_platform::fixture_path!("/workspace/event-automations").into(),
            ]),
        },
    );
    AutomationModule::new("profile-1", "library-1", &w.kernel)
        .apply(
            &context(),
            ModuleApplyRequest {
                contract_version: AUTOMATION_CONTRACT_VERSION,
                operation_id: format!("automation-{id}"),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent: AutomationIntent::CreateAutomation {
                    automation_id: id.into(),
                    automation: input,
                },
            },
        )
        .unwrap()
        .committed
        .value
        .automations
        .remove(0)
}
fn event_input(id: &str, mode: AutomationMode, runbook: Option<&str>) -> AutomationInput {
    serde_json::from_value(json!({
        "kind": "cron",
        "name": id,
        "condition_text": "When CI fails, investigate this Project",
        "prompt": "Investigate the failure and propose a fix",
        "mode": mode,
        "runbook_page_id": runbook,
        "project_id": "project:default",
        "cwds": [nodex_platform::fixture_path!("/workspace/event-automations")],
        "execution_environment": "local",
        "model": "test-model",
        "trigger": {
            "kind": "event",
            "filter": {
                "source_id": "github",
                "repositories": ["alice/repo"],
                "events": ["check_failed"]
            }
        }
    }))
    .unwrap()
}

#[test]
fn event_trigger_survives_status_changes_and_replacement_in_either_direction() {
    let w = setup();
    let item = automation(&w, "automation", AutomationMode::DryRun);
    let module = AutomationModule::new("profile-1", "library-1", &w.kernel);
    let apply = |op: &str, intent| {
        module.apply(
            &context(),
            ModuleApplyRequest {
                contract_version: AUTOMATION_CONTRACT_VERSION,
                operation_id: op.into(),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent,
            },
        )
    };
    let read = |read| {
        module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read,
                },
            )
            .unwrap()
            .value
    };
    let assert_event = |item: &Automation| {
        let value = serde_json::to_value(item).unwrap();
        assert_eq!(value["trigger"]["kind"], "event");
        assert_eq!(
            value["trigger"]["filter"]["events"],
            json!(["check_failed"])
        );
        let json = value.to_string();
        for field in ["rrule", "timezone", "jitter_salt", "next_run_at_ms"] {
            assert!(!json.contains(&format!("\"{field}\"")));
        }
    };
    assert_event(&item);
    let AutomationReadValue::Automation { item: Some(stored) } = read(AutomationRead::Automation {
        automation_id: "automation".into(),
    }) else {
        panic!("saved event Automation");
    };
    assert_event(&stored);
    assert_eq!(item, *stored);
    let AutomationReadValue::DueWork { plan } = read(AutomationRead::DueWork {
        lane: AutomationDueWorkLane::Automations,
    }) else {
        panic!("clock plan");
    };
    assert_eq!(plan.next_wake_at_ms, None);
    assert_eq!(plan.work_token, None);
    assert_eq!(
        apply(
            "run-event",
            AutomationIntent::DispatchNow {
                automation_id: "automation".into(),
            }
        )
        .unwrap_err()
        .code,
        CoreErrorCode::InvalidInput
    );
    assert_eq!(
        apply(
            "reschedule-event",
            AutomationIntent::RescheduleAutomation {
                automation_id: "automation".into(),
                expected_revision: 1,
                not_before_ms: Some(4_000_000_000_000),
                retry_within_ms: None,
            }
        )
        .unwrap_err()
        .code,
        CoreErrorCode::InvalidInput
    );

    let mut heartbeat = event_input("Heartbeat", AutomationMode::DryRun, None);
    heartbeat.kind = AutomationExecutionKind::Heartbeat;
    let error = apply(
        "create-event-heartbeat",
        AutomationIntent::CreateAutomation {
            automation_id: "event-heartbeat".into(),
            automation: heartbeat,
        },
    )
    .unwrap_err();
    assert_eq!(error.code, CoreErrorCode::InvalidInput);
    assert_eq!(
        error.message,
        "A heartbeat continues its Session on a clock trigger"
    );

    for (op, revision, status) in [
        ("pause-event", 1, AutomationStatus::Paused),
        ("resume-event", 2, AutomationStatus::Active),
    ] {
        let outcome = apply(
            op,
            AutomationIntent::SetAutomationStatus {
                automation_id: "automation".into(),
                expected_revision: revision,
                status,
            },
        )
        .unwrap();
        let item = &outcome.committed.value.automations[0];
        assert_eq!(item.status, status);
        assert_event(item);
    }

    let replace = |op: &str, revision, automation| {
        apply(
            op,
            AutomationIntent::UpdateAutomation {
                automation_id: "automation".into(),
                expected_revision: revision,
                status: AutomationStatus::Active,
                automation,
            },
        )
        .unwrap()
        .committed
        .value
        .automations
        .remove(0)
    };
    let event = event_input("automation", AutomationMode::DryRun, None);
    let mut clock = event.clone();
    clock.mode = Some(AutomationMode::AskFirst);
    clock.condition_text = None;
    clock.trigger = AutomationTriggerInput::Clock {
        rrule: " FREQ=DAILY ".into(),
        timezone: None,
    };
    w.kernel
        .writer()
        .call(|c| {
            c.execute(
                "UPDATE automation_clock_metadata SET jitter_salt='transition-salt'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    let scheduled = replace("make-clock", 3, clock);
    let AutomationTrigger::Clock {
        rrule,
        timezone,
        next_run_at_ms,
    } = scheduled.trigger
    else {
        panic!("clock replacement");
    };
    assert_eq!(rrule, "FREQ=DAILY");
    assert_eq!(scheduled.condition_text, item.condition_text);
    assert_eq!(timezone, iana_time_zone::get_timezone().unwrap());
    assert!(next_run_at_ms.is_some());
    let clock_parts: (i64, String) = w
        .kernel
        .readers()
        .read_default(|c| {
            Ok(c.query_row(
        "SELECT schedule_revision,jitter_salt FROM automations WHERE automation_id='automation'",
        [], |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
        })
        .unwrap();
    assert_eq!(clock_parts, (4, "transition-salt".into()));

    w.kernel
        .writer()
        .call(|c| {
            c.execute(
                "UPDATE automations SET next_run_at=0 WHERE automation_id='automation'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    let AutomationReadValue::DueWork { plan } = read(AutomationRead::DueWork {
        lane: AutomationDueWorkLane::Automations,
    }) else {
        panic!("clock plan");
    };
    let claim = apply(
        "claim-clock",
        AutomationIntent::ClaimDue {
            work_token: plan.work_token.unwrap(),
            limit: 1,
            lease_duration_ms: 60_000,
        },
    )
    .unwrap();
    let lease = &claim.committed.value.claimed_leases[0];
    assert_eq!(lease.purpose, AutomationLeasePurpose::Hold);

    let changed = apply(
        "make-event",
        AutomationIntent::UpdateAutomation {
            automation_id: "automation".into(),
            expected_revision: 4,
            status: AutomationStatus::Active,
            automation: event,
        },
    )
    .unwrap();
    assert_eq!(
        changed.committed.receipt.affected_lease_ids,
        std::slice::from_ref(&lease.lease_id)
    );
    assert_event(&changed.committed.value.automations[0]);
    w.kernel
        .writer()
        .call(|c| {
            let (revision, has_schedule): (i64, bool) = c.query_row(
                "SELECT schedule_revision, rrule IS NOT NULL OR timezone IS NOT NULL
                OR jitter_salt IS NOT NULL OR next_run_at IS NOT NULL
             FROM automations WHERE automation_id='automation'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            assert_eq!((revision, has_schedule), (5, false));
            for invalid in [
                "rrule='FREQ=DAILY'",
                "timezone='UTC'",
                "jitter_salt='salt'",
                "next_run_at=1",
                "kind='heartbeat'",
                "event_filter_json=NULL",
            ] {
                let error = c
                    .execute(
                        &format!(
                            "UPDATE automations SET {invalid} WHERE automation_id='automation'"
                        ),
                        [],
                    )
                    .unwrap_err();
                assert_eq!(
                    error.sqlite_error().unwrap().extended_code,
                    rusqlite::ffi::SQLITE_CONSTRAINT_CHECK,
                    "{invalid}"
                );
            }
            Ok(())
        })
        .unwrap();
}

fn event(w: &TestWorkspace, n: i64) {
    source_event(w, n, "check");
}

fn source_event(w: &TestWorkspace, n: i64, kind: &str) {
    let mut batch = ingest(w, n - 1, "lease");
    let SourceCommand::IngestSourceBatch { triggers, .. } = &mut batch else {
        panic!("Expected Source ingestion");
    };
    let event = &mut triggers[0];
    event.kind = kind.into();
    event.semantic_key = format!("github:github.com:10:{kind}:{n}");
    if kind != "comment" {
        event.actor_class = SourceActorClass::Ci;
        event.metadata = json!({"state":"failure"});
    }
    apply(&w.module, &format!("event-{n}"), command(batch));
}
fn pending(w: &TestWorkspace) -> Vec<AutomationAssessmentRequest> {
    let ProjectWorkspaceReadValue::AutomationAssessments {
        value: AutomationAssessmentReadValue::Pending { requests },
    } = read(
        &w.module,
        ProjectWorkspaceRead::AutomationAssessments {
            read: AutomationAssessmentRead::Pending { limit: 8 },
        },
    )
    else {
        panic!("requests")
    };
    requests
}
fn assessment_session(r: &AutomationAssessmentRequest) -> String {
    format!("assessment:{}:{}", r.request_id, r.generation)
}
fn launch_assessment(w: &TestWorkspace, r: &AutomationAssessmentRequest) {
    let session = assessment_session(r);
    apply(
        &w.module,
        &format!("launch:{session}"),
        ProjectWorkspaceIntent::CreateAgentRuntimeSession {
            pending_historical_run_id: None,
            agent_selection: None,
            decision_run: Some(NodexDecisionRunInput {
                kind: NodexDecisionRunKind::Assessment,
                request_id: r.request_id.clone(),
                generation: r.generation,
            }),
            session_id: session.clone(),
            project_id: None,
            title: "Nodex".into(),
            initial_page_ids: vec![],
            runtime_id: "runtime".into(),
            runtime_thread_id: format!("thread:{session}"),
            launch_request_id: format!("launch:{session}"),
            side_chat_source_session_id: None,
        },
    );
}
fn begin(w: &TestWorkspace, r: &AutomationAssessmentRequest) {
    launch_assessment(w, r);
    let session = assessment_session(r);
    apply(
        &w.module,
        &format!("begin-{}-{}", r.request_id, r.generation),
        ProjectWorkspaceIntent::AutomationAssessment {
            command: AutomationAssessmentCommand::Begin {
                request_id: r.request_id.clone(),
                generation: r.generation,
                decision_session_id: session.clone(),
            },
        },
    );
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    apply(
        &w.module,
        &format!("start-{}-{}", r.request_id, r.generation),
        ProjectWorkspaceIntent::AutomationAssessment {
            command: AutomationAssessmentCommand::StartRun {
                request_id: r.request_id.clone(),
                generation: r.generation,
                decision_session_id: session.clone(),
                started_at_ms: at,
            },
        },
    );
}
fn submit(r: &AutomationAssessmentRequest, matched: bool) -> ProjectWorkspaceIntent {
    let assessments = r
        .automations
        .iter()
        .map(|automation| AutomationAssessment {
            automation_id: automation.automation_id.clone(),
            revision: automation.automation_revision,
            matched,
            reason: if matched {
                "CI failed on this Project"
            } else {
                "The check does not establish the requested condition"
            }
            .into(),
            evidence_ids: r.trigger_ids.clone(),
        })
        .collect();
    let proposed = if matched {
        r.automations
            .iter()
            .map(|automation| AutomationProposedAction {
                automation_ids: vec![automation.automation_id.clone()],
                scope: AutomationActionScope::Project {
                    project_id: "project:default".into(),
                },
                title: "Investigate CI failure".into(),
                body: "Investigate the failing check and propose a fix".into(),
                execution_target: crate::automation::clock::agent_selection(automation).unwrap(),
                thread_id: r.thread_id.clone(),
            })
            .collect()
    } else {
        vec![]
    };
    let session = assessment_session(r);
    ProjectWorkspaceIntent::AgentCommand {
        provenance: Box::new(AgentTurnProvenance {
            profile_id: "profile-1".into(),
            authority: ProjectWorkspaceTurnAuthority {
                thread_id: format!("thread:{session}"),
                root_thread_id: format!("thread:{session}"),
                turn_id: "run:nodex".into(),
                actor_project_id: None,
                library_id: "library-1".into(),
                store_epoch: "epoch-1".into(),
                runtime: Some(ProjectWorkspaceAgentRuntimeAuthority {
                    session_id: session.clone(),
                    runtime_id: "runtime".into(),
                    turn_kind: ProjectWorkspaceAgentRuntimeTurnKind::Run,
                }),
            },
        }),
        intent: Box::new(ProjectWorkspaceIntent::AutomationAssessment {
            command: AutomationAssessmentCommand::Submit {
                request_id: r.request_id.clone(),
                generation: r.generation,
                policy_hash: r.policy_hash.clone(),
                automation_assessments: assessments,
                proposed_actions: proposed,
            },
        }),
    }
}
#[test]
fn filters_select_event_kind_repository_source_actor_and_labels() {
    let f = AutomationEventFilter {
        source_id: Some("github".into()),
        repositories: vec!["alice/repo".into()],
        events: vec![AutomationSourceEventKind::CheckFailed],
        labels: vec![],
        actor_class: AutomationActorFilter::Person,
    };
    let w = setup();
    let SourceCommand::IngestSourceBatch { mut triggers, .. } = ingest(&w, 0, "lease") else {
        panic!()
    };
    let e = &mut triggers[0];
    e.kind = "check".into();
    e.metadata = json!({"state":"failure"});
    assert!(crate::automation::event_filter::matches(
        &f,
        "github",
        &thread(),
        e
    ));
    e.actor_class = SourceActorClass::Ci;
    assert!(!crate::automation::event_filter::matches(
        &f,
        "github",
        &thread(),
        e
    ));
    let mut f = AutomationEventFilter {
        actor_class: AutomationActorFilter::Any,
        ..f
    };
    assert!(crate::automation::event_filter::matches(
        &f,
        "github",
        &thread(),
        e
    ));
    assert!(!crate::automation::event_filter::matches(
        &f,
        "other",
        &thread(),
        e
    ));
    f.repositories = vec!["other/repo".into()];
    assert!(!crate::automation::event_filter::matches(
        &f,
        "github",
        &thread(),
        e
    ));
    f.repositories.clear();
    f.events = vec![AutomationSourceEventKind::LabelAdded];
    f.labels = vec!["typo".into()];
    e.kind = "labeled".into();
    e.metadata = json!({"label":"feature","labels":["typo"]});
    assert!(!crate::automation::event_filter::matches(
        &f,
        "github",
        &thread(),
        e
    ));
    e.metadata = json!({"label":"typo"});
    assert!(crate::automation::event_filter::matches(
        &f,
        "github",
        &thread(),
        e
    ));
}
#[test]
fn one_unsettled_thread_request_coalesces_before_delivery_and_queues_later_evidence() {
    let w = setup();
    automation(&w, "observe", AutomationMode::DryRun);
    event(&w, 1);
    event(&w, 2);
    let r = pending(&w).remove(0);
    assert_eq!(r.trigger_ids.len(), 2);
    begin(&w, &r);
    event(&w, 3);
    assert_eq!(pending(&w).len(), 1);
    assert_eq!(pending(&w)[0].trigger_ids, r.trigger_ids);
    apply(&w.module, "submit", submit(&r, false));
    let next = pending(&w);
    assert_eq!(next.len(), 1);
    assert_ne!(next[0].request_id, r.request_id);
    assert_eq!(next[0].trigger_ids.len(), 1);
}
#[test]
fn observe_records_positive_and_negative_judgements_without_work() {
    for matched in [false, true] {
        let w = setup();
        automation(&w, "observe", AutomationMode::DryRun);
        event(&w, 1);
        let r = pending(&w).remove(0);
        begin(&w, &r);
        apply(&w.module, "submit", submit(&r, matched));
        assert!(pending(&w).is_empty());
        w.kernel.readers().read_default(move|c|{let (count,pages):(i64,i64)=c.query_row("SELECT count(*),count(page_id) FROM automation_decisions WHERE json_extract(assessment_json,'$.matched')=?1",[matched],|r|Ok((r.get(0)?,r.get(1)?)))?;assert_eq!((count,pages),(1,0));assert_eq!(c.query_row("SELECT count(*) FROM page_work_launches",[],|r|r.get::<_,i64>(0))?,0);assert_eq!(c.query_row("SELECT count(*) FROM change_log WHERE operation_id='submit' AND kind='automation.changed'",[],|r|r.get::<_,i64>(0))?,1);Ok(())}).unwrap();
    }
}
#[test]
fn full_automation_coverage_rejects_missing_duplicate_and_unknown_judgements() {
    let w = setup();
    automation(&w, "observe", AutomationMode::DryRun);
    event(&w, 1);
    let r = pending(&w).remove(0);
    begin(&w, &r);
    for (index, kind) in ["missing", "duplicate", "unknown"].iter().enumerate() {
        let mut intent = submit(&r, false);
        if let ProjectWorkspaceIntent::AgentCommand { intent, .. } = &mut intent
            && let ProjectWorkspaceIntent::AutomationAssessment {
                command:
                    AutomationAssessmentCommand::Submit {
                        automation_assessments,
                        ..
                    },
            } = intent.as_mut()
        {
            match *kind {
                "missing" => automation_assessments.clear(),
                "duplicate" => automation_assessments.push(automation_assessments[0].clone()),
                _ => automation_assessments[0].automation_id = "unknown".into(),
            }
        }
        let error = w
            .module
            .apply(&context(), request(&format!("bad-{index}"), intent))
            .unwrap_err();
        assert_eq!(error.code, CoreErrorCode::InvalidInput);
        assert_eq!(pending(&w).len(), 1);
    }
}
#[test]
fn ask_proposes_and_auto_starts_one_page_with_origin_and_owner_grant() {
    for mode in [AutomationMode::AskFirst, AutomationMode::Run] {
        let w = setup();
        automation(&w, "automation", mode);
        event(&w, 1);
        let r = pending(&w).remove(0);
        begin(&w, &r);
        apply(&w.module, "submit", submit(&r, true));
        let auto = mode == AutomationMode::Run;
        w.kernel
            .readers()
            .read_default(move |c| {
                assert_eq!(
                    c.query_row(
                        "SELECT count(*) FROM automation_decisions WHERE page_id IS NOT NULL",
                        [],
                        |r| r.get::<_, i64>(0)
                    )?,
                    1
                );
                assert_eq!(
                    c.query_row("SELECT count(*) FROM page_work_launches", [], |r| r
                        .get::<_, i64>(0))?,
                    i64::from(auto)
                );
                assert_eq!(
                    c.query_row(
                        "SELECT count(*) FROM page_thread_follows WHERE role='origin'",
                        [],
                        |r| r.get::<_, i64>(0)
                    )?,
                    i64::from(auto)
                );
                Ok(())
            })
            .unwrap();
    }
}
#[test]
fn external_bots_cannot_submit_an_automation_judgement() {
    let w = setup();
    automation(&w, "automation", AutomationMode::Run);
    event(&w, 1);
    let r = pending(&w).remove(0);
    begin(&w, &r);
    let ProjectWorkspaceIntent::AgentCommand { intent, .. } = submit(&r, true) else {
        panic!()
    };
    let error = w
        .module
        .apply(&context(), request("bot-submit", *intent))
        .unwrap_err();
    assert_eq!(error.code, CoreErrorCode::Unauthorized);
}

#[test]
fn a_changed_automation_requeues_the_same_trigger_with_a_new_generation_and_policy() {
    let w = setup();
    automation(&w, "automation", AutomationMode::DryRun);
    event(&w, 1);
    let old = pending(&w).remove(0);
    begin(&w, &old);
    let mut input = event_input("Automation", AutomationMode::AskFirst, None);
    input.condition_text = Some("Investigate failed checks".into());
    input.prompt = Some("Investigate the failure".into());
    AutomationModule::new("profile-1", "library-1", &w.kernel)
        .apply(
            &context(),
            ModuleApplyRequest {
                contract_version: AUTOMATION_CONTRACT_VERSION,
                operation_id: "edit-automation".into(),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent: AutomationIntent::UpdateAutomation {
                    automation_id: "automation".into(),
                    expected_revision: 1,
                    status: AutomationStatus::Active,
                    automation: input,
                },
            },
        )
        .unwrap();
    let current = pending(&w).remove(0);
    assert_eq!(current.request_id, old.request_id);
    assert_eq!(current.generation, old.generation + 1);
    assert_eq!(current.trigger_ids, old.trigger_ids);
    assert_ne!(current.policy_hash, old.policy_hash);
    assert!(current.decision_session_id.is_none());
    assert!(
        w.module
            .apply(&context(), request("stale-answer", submit(&old, true)))
            .is_err()
    );
}

fn latest_occurrence(module: &AutomationModule, id: &str) -> AutomationOccurrence {
    let history = module
        .read(
            &context(),
            ModuleReadRequest {
                contract_version: AUTOMATION_CONTRACT_VERSION,
                read: AutomationRead::AutomationHistory {
                    automation_id: id.into(),
                    include_archived: false,
                    window: Default::default(),
                },
            },
        )
        .unwrap();
    let AutomationReadValue::AutomationHistory { mut window } = history.value else {
        panic!("event history")
    };
    window.items.remove(0)
}

#[test]
fn a_shared_event_without_an_execution_record_keeps_its_match_but_is_not_live() {
    let w = setup();
    automation(&w, "one", AutomationMode::Run);
    automation(&w, "two", AutomationMode::Run);
    event(&w, 1);
    let request = pending(&w).remove(0);
    begin(&w, &request);
    apply(&w.module, "submit", submit(&request, true));

    let module = AutomationModule::new("profile-1", "library-1", &w.kernel);
    let assert_running = |running| {
        let AutomationReadValue::AutomationAttention { items, .. } = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::AutomationAttention,
                },
            )
            .unwrap()
            .value
        else {
            panic!("automation attention")
        };
        assert_eq!(items.len(), 2);
        assert!(items.iter().all(|item| item.running == running));
    };
    let starting = latest_occurrence(&module, "two");
    assert_eq!(starting.outcome, AutomationOccurrenceOutcome::Starting);
    assert_running(true);

    // Earlier event decisions started Page work without recording an Automation run.
    module
        .apply(
            &context(),
            ModuleApplyRequest {
                contract_version: AUTOMATION_CONTRACT_VERSION,
                operation_id: "remove-execution-record".into(),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent: AutomationIntent::DeleteRun {
                    run_id: starting.runs[0].run_id.clone(),
                    expected_revision: 1,
                },
            },
        )
        .unwrap();
    for id in ["one", "two"] {
        let item = latest_occurrence(&module, id);
        assert_eq!(item.outcome, AutomationOccurrenceOutcome::Matched);
        assert_eq!(item.reason.as_deref(), Some("CI failed on this Project"));
        assert_eq!(item.page_id, starting.page_id);
    }
    assert_running(false);
}

#[test]
fn equivalent_matched_actions_start_once_and_later_followed_events_are_never_assessed() {
    let w = setup();
    automation(&w, "one", AutomationMode::Run);
    automation(&w, "two", AutomationMode::Run);
    event(&w, 1);
    let r = pending(&w).remove(0);
    assert_eq!(r.automations.len(), 2);
    begin(&w, &r);
    apply(&w.module, "submit", submit(&r, true));
    w.kernel.readers().read_default(|c|{assert_eq!(c.query_row("SELECT count(*) FROM page_work_launches",[],|r|r.get::<_,i64>(0))?,1);assert_eq!(c.query_row("SELECT count(*) FROM automation_decisions WHERE json_array_length(json_extract(assessment_json,'$.contributing_automation_ids'))=2",[],|r|r.get::<_,i64>(0))?,2);Ok(())}).unwrap();
    event(&w, 2);
    assert!(pending(&w).is_empty());

    let ProjectWorkspaceReadValue::PageWorkOutbox { launches } = read(
        &w.module,
        ProjectWorkspaceRead::PageWorkOutbox { limit: 10 },
    ) else {
        panic!("Missing event launch")
    };
    let result = w
        .module
        .apply(
            &context(),
            request(
                "reject-shared",
                ProjectWorkspaceIntent::SettlePageWorkLaunch {
                    launch_id: launches[0].launch_id.clone(),
                    accepted_at: None,
                    rejection: Some("The work chat was archived".into()),
                    failure: Some(AutomationFailure {
                        code: AutomationFailureCode::ChatUnavailable,
                        stage: AutomationFailureStage::Admission,
                        params: Default::default(),
                        detail: None,
                    }),
                },
            ),
        )
        .unwrap()
        .committed
        .value;
    let mut notified = result
        .problem_opened
        .into_iter()
        .chain(result.additional_problems_opened)
        .map(|item| item.opened.automation_id)
        .collect::<Vec<_>>();
    notified.sort();
    assert_eq!(notified, ["one", "two"]);
}
#[test]
fn incompatible_actions_require_owner_confirmation_instead_of_auto() {
    let w = setup();
    automation(&w, "one", AutomationMode::Run);
    automation(&w, "two", AutomationMode::Run);
    event(&w, 1);
    let r = pending(&w).remove(0);
    begin(&w, &r);
    let mut answer = submit(&r, true);
    if let ProjectWorkspaceIntent::AgentCommand { intent, .. } = &mut answer
        && let ProjectWorkspaceIntent::AutomationAssessment {
            command:
                AutomationAssessmentCommand::Submit {
                    proposed_actions, ..
                },
        } = intent.as_mut()
    {
        proposed_actions[1].body = "Repair the unrelated release job instead".into();
    }
    apply(&w.module, "submit", answer);
    w.kernel
        .readers()
        .read_default(|c| {
            assert_eq!(
                c.query_row("SELECT count(*) FROM page_work_launches", [], |r| r
                    .get::<_, i64>(0))?,
                0
            );
            assert_eq!(
                c.query_row(
                    "SELECT count(*) FROM automation_decisions WHERE status='held' AND mode='ask_first'",
                    [],
                    |r| r.get::<_, i64>(0)
                )?,
                2
            );
            Ok(())
        })
        .unwrap();
}
#[test]
fn confirming_ask_starts_its_reviewed_page_and_follows_the_thread() {
    use nodex_core_contracts::{collection::CollectionWindowRequest, inbox::*};
    let w = setup();
    automation_with_comments(&w, AutomationMode::AskFirst);
    event(&w, 1);
    let r = pending(&w).remove(0);
    begin(&w, &r);
    apply(&w.module, "submit", submit(&r, true));
    let ProjectWorkspaceReadValue::InboxWindow { items: window } = read(
        &w.module,
        ProjectWorkspaceRead::InboxWindow {
            scope: ProjectWorkspaceInboxScope::All,
            filter: ProjectWorkspaceInboxWindowFilter::Inbox,
            window: CollectionWindowRequest {
                first: Some(10),
                after: None,
            },
        },
    ) else {
        panic!("Inbox")
    };
    let proposal = window.items[0].proposal.clone().unwrap();
    source_event(&w, 2, "comment");
    assert_eq!(pending(&w).len(), 1);
    apply(
        &w.module,
        "confirm",
        ProjectWorkspaceIntent::ConfirmInboxDispatch {
            skill_invocations: vec![],
            confirmed_by: InboxConfirmedBy::User,
            expected_store_epoch: "epoch-1".into(),
            basis: proposal.basis,
            execution_selection: None,
            proposal_id: proposal.proposal_id,
            expected_revision: proposal.revision,
            action: None,
            session_id: None,
        },
    );
    assert!(pending(&w).is_empty());
    w.kernel
        .readers()
        .read_default(|c| {
            assert_eq!(
                c.query_row("SELECT count(*) FROM page_work_launches", [], |r| r
                    .get::<_, i64>(0))?,
                1
            );
            assert_eq!(
                c.query_row(
                    "SELECT count(*) FROM page_thread_follows WHERE role='origin'",
                    [],
                    |r| r.get::<_, i64>(0)
                )?,
                1
            );
            assert_eq!(
                c.query_row("SELECT count(*) FROM thread_deliveries", [], |r| r
                    .get::<_, i64>(0))?,
                1
            );
            Ok(())
        })
        .unwrap();
}

#[test]
fn auto_launch_requires_its_current_standing_grant() {
    let w = setup();
    automation(&w, "automation", AutomationMode::Run);
    event(&w, 1);
    let r = pending(&w).remove(0);
    begin(&w, &r);
    apply(&w.module, "submit", submit(&r, true));
    let decision = crate::domain::identity::stable_uuid_v7(
        "automation-assessment-decision",
        &r.request_id,
        &format!("{}:automation", r.generation),
    );
    let valid = || match read(
        &w.module,
        ProjectWorkspaceRead::AutomationAssessments {
            read: AutomationAssessmentRead::LaunchAuthority {
                decision_id: decision.clone(),
            },
        },
    ) {
        ProjectWorkspaceReadValue::AutomationAssessments {
            value: AutomationAssessmentReadValue::LaunchAuthority { valid, .. },
        } => valid,
        _ => panic!("authority"),
    };
    assert!(valid());
    AutomationModule::new("profile-1", "library-1", &w.kernel)
        .apply(
            &context(),
            ModuleApplyRequest {
                contract_version: AUTOMATION_CONTRACT_VERSION,
                operation_id: "pause-automation".into(),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent: AutomationIntent::SetAutomationStatus {
                    automation_id: "automation".into(),
                    expected_revision: 1,
                    status: AutomationStatus::Paused,
                },
            },
        )
        .unwrap();
    assert!(!valid());
}

#[test]
fn updates_queued_during_auto_assessment_reach_the_new_origin_follow() {
    let w = setup();
    automation_with_comments(&w, AutomationMode::Run);
    event(&w, 1);
    let r = pending(&w).remove(0);
    begin(&w, &r);
    source_event(&w, 2, "comment");
    apply(&w.module, "submit", submit(&r, true));
    assert!(pending(&w).is_empty());
    w.kernel
        .readers()
        .read_default(|c| {
            assert_eq!(
                c.query_row("SELECT count(*) FROM thread_deliveries", [], |r| r
                    .get::<_, i64>(0))?,
                1
            );
            assert_eq!(
                c.query_row(
                    "SELECT count(*) FROM automation_assessment_triggers WHERE request_id IS NULL",
                    [],
                    |r| r.get::<_, i64>(0)
                )?,
                0
            );
            Ok(())
        })
        .unwrap();
}

#[test]
fn assessment_reads_bounded_evidence_with_original_lengths_and_exact_automation_policy() {
    let w = setup();
    automation(&w, "automation", AutomationMode::DryRun);
    let mut batch = ingest(&w, 0, "lease");
    if let SourceCommand::IngestSourceBatch {
        triggers, threads, ..
    } = &mut batch
    {
        threads[0].title = "t".repeat(9000);
        threads[0].observations.insert(
            "internal-checkpoint".into(),
            SourceObservation {
                fingerprint: "internal polling data".into(),
                revision: 1,
            },
        );
        triggers[0].kind = "check".into();
        triggers[0].text = Some("x".repeat(9000));
        triggers[0].metadata = json!({"state":"failure", "thread_root":{"text":"y".repeat(10000)}});
    }
    apply(&w.module, "long-evidence", command(batch));
    let r = pending(&w).remove(0);
    begin(&w, &r);
    let ProjectWorkspaceIntent::AgentCommand { provenance, .. } = submit(&r, false) else {
        panic!()
    };
    let resource = |kind| {
        let ProjectWorkspaceReadValue::AutomationAssessments {
            value: AutomationAssessmentReadValue::Resource { value, next_cursor },
        } = read(
            &w.module,
            ProjectWorkspaceRead::AutomationAssessments {
                read: AutomationAssessmentRead::Resource {
                    request_id: r.request_id.clone(),
                    generation: r.generation,
                    resource: kind,
                    cursor: None,
                    provenance: provenance.clone(),
                },
            },
        )
        else {
            panic!("Resource")
        };
        assert!(next_cursor.is_none());
        value
    };
    let evidence = resource(AutomationAssessmentResource::Triggers);
    assert!(evidence["thread"].get("observations").is_none());
    assert_eq!(evidence["thread"]["title"]["chars"], 9000);
    assert_eq!(evidence["thread"]["title"]["truncated"], true);
    assert_eq!(evidence["items"][0]["content"]["chars"], 9000);
    assert_eq!(evidence["items"][0]["content"]["truncated"], true);
    assert_eq!(
        evidence["items"][0]["content"]["text"]
            .as_str()
            .unwrap()
            .len(),
        4000
    );
    assert_eq!(
        evidence["items"][0]["metadata"]["thread_root"]["text"]["chars"],
        10000
    );
    let policy = resource(AutomationAssessmentResource::Automations);
    assert_eq!(
        policy["items"][0]["revision"],
        r.automations[0].automation_revision
    );
    assert_eq!(
        policy["items"][0]["condition"],
        r.automations[0].condition_text
    );
    assert_eq!(policy["items"][0]["action"], r.automations[0].prompt);
    assert_eq!(policy["policy_hash"], r.policy_hash);
}

#[test]
fn event_work_keeps_its_frozen_target_and_runbook_without_binding_later_person_starts() {
    let w = setup();
    let page = "019d0000-0000-7000-8000-000000000091";
    apply(
        &w.module,
        "runbook",
        ProjectWorkspaceIntent::CreatePageFor {
            target: ProjectWorkspacePageCreationTarget::Project {
                project_id: "project:default".into(),
            },
            page_id: page.into(),
            document_id: "019d0000-0000-7000-8000-000000000092".into(),
            title: "Runbook".into(),
        },
    );
    configured_automation(&w, "automation", AutomationMode::Run, Some(page));
    event(&w, 1);
    let r = pending(&w).remove(0);
    begin(&w, &r);
    apply(&w.module, "submit", submit(&r, true));
    let ProjectWorkspaceReadValue::PageWorkOutbox { launches } = read(
        &w.module,
        ProjectWorkspaceRead::PageWorkOutbox { limit: 10 },
    ) else {
        panic!("Launch")
    };
    let launch = &launches[0];
    assert!(launch.automation_decision_id.is_some());
    assert!(launch.brief.contains(page));
    w.kernel
        .readers()
        .read_default(|c| {
            assert_eq!(
                c.query_row(
                    "SELECT count(*) FROM project_session_pages WHERE session_id=?1 AND page_id=?2",
                    params![launch.session_id, page],
                    |r| r.get::<_, i64>(0)
                )?,
                1
            );
            Ok(())
        })
        .unwrap();
    apply(
        &w.module,
        "person-start",
        ProjectWorkspaceIntent::StartPageWork {
            page_id: launch.page_id.clone(),
            selection: Some(launch.selection.clone()),
            session_id: "person-session".into(),
            launch_id: "person-launch".into(),
            message_id: "person-message".into(),
            brief: "Start a reviewed attempt".into(),
            again: true,
            expected_readiness_epoch: None,
            expected_turn_episode: None,
        },
    );
    let ProjectWorkspaceReadValue::PageWorkLaunch {
        launch: Some(person),
    } = read(
        &w.module,
        ProjectWorkspaceRead::PageWorkLaunch {
            launch_id: "person-launch".into(),
        },
    )
    else {
        panic!("Person launch")
    };
    assert!(person.automation_decision_id.is_none());
}

#[test]
fn a_concurrent_context_follow_retires_the_assessment_and_delivers_its_retained_batch() {
    let w = setup();
    automation_with_comments(&w, AutomationMode::DryRun);
    event(&w, 1);
    let r = pending(&w).remove(0);
    begin(&w, &r);
    source_event(&w, 2, "comment");
    create_project(&w.module, "work-project", "project:work");
    super::follows::card(&w, "019d0000-0000-7000-8000-000000000093", "worker", true);
    super::follows::context_follow(&w, "worker", "follow");
    assert!(pending(&w).is_empty());
    assert!(
        w.module
            .apply(&context(), request("stale", submit(&r, true)))
            .is_err()
    );
    w.kernel
        .readers()
        .read_default(|c| {
            assert_eq!(
                c.query_row("SELECT count(*) FROM thread_deliveries", [], |r| r
                    .get::<_, i64>(0))?,
                1
            );
            assert_eq!(
                c.query_row("SELECT count(*) FROM automation_decisions", [], |r| r
                    .get::<_, i64>(0))?,
                0
            );
            Ok(())
        })
        .unwrap();
}

#[test]
fn follow_updates_wait_for_automation_launch_admission_and_cannot_wake_a_rejected_start() {
    for accepted in [false, true] {
        let w = setup();
        automation(&w, "automation", AutomationMode::Run);
        event(&w, 1);
        let r = pending(&w).remove(0);
        begin(&w, &r);
        apply(&w.module, "submit", submit(&r, true));
        let ProjectWorkspaceReadValue::PageWorkOutbox { launches } = read(
            &w.module,
            ProjectWorkspaceRead::PageWorkOutbox { limit: 10 },
        ) else {
            panic!()
        };
        let launch = &launches[0];
        apply(
            &w.module,
            "prepare-runtime",
            ProjectWorkspaceIntent::CreateAgentRuntimeSession {
                pending_historical_run_id: None,
                agent_selection: None,
                decision_run: None,
                session_id: launch.session_id.clone(),
                project_id: Some(launch.project_id.clone()),
                title: "Investigate CI failure".into(),
                initial_page_ids: vec![],
                runtime_id: "runtime".into(),
                runtime_thread_id: "thread:work".into(),
                launch_request_id: launch.launch_id.clone(),
                side_chat_source_session_id: None,
            },
        );
        source_event(&w, 2, "comment");
        let SourceReadValue::Deliveries { deliveries } = query(
            &w,
            SourceRead::Deliveries {
                page_id: Some(launch.page_id.clone()),
                state: Some("pending".into()),
                after_id: None,
                limit: 10,
            },
        ) else {
            panic!()
        };
        assert_eq!(deliveries.len(), 1);
        apply(
            &w.module,
            "prepare-update",
            command(SourceCommand::PrepareThreadDeliveryBatch {
                message_id: "source-update".into(),
                delivery_ids: vec![deliveries[0].id.clone()],
                body: "A reviewer asked for changes".into(),
            }),
        );
        let held = || {
            let SourceReadValue::DeliveryBatches { batches } = query(
                &w,
                SourceRead::DeliveryBatches {
                    after_message_id: None,
                    limit: 10,
                },
            ) else {
                panic!()
            };
            batches[0].held
        };
        assert!(held());
        assert!(
            w.module
                .apply(
                    &context(),
                    request(
                        "premature-update",
                        command(SourceCommand::BeginThreadDeliveryBatch {
                            message_id: "source-update".into()
                        })
                    )
                )
                .is_err()
        );
        let settlement = ProjectWorkspaceIntent::SettlePageWorkLaunch {
            failure: (!accepted).then(|| AutomationFailure {
                stage: AutomationFailureStage::Admission,
                code: AutomationFailureCode::AutomationChanged,
                params: Default::default(),
                detail: None,
            }),
            launch_id: launch.launch_id.clone(),
            accepted_at: accepted.then(|| "2026-11-06T00:00:00Z".into()),
            rejection: (!accepted).then(|| "The standing grant changed".into()),
        };
        let settle = |id| {
            w.module
                .apply(&context(), request(id, settlement.clone()))
                .unwrap()
                .committed
                .value
        };
        let first = settle("settle-start");
        if accepted {
            assert!(first.problem_opened.is_none());
        } else {
            let opened = first.problem_opened.unwrap();
            assert_eq!(opened.opened.automation_id, "automation");
            assert_eq!(
                opened.failure.code,
                AutomationFailureCode::AutomationChanged
            );
        }
        assert!(settle("settle-start").problem_opened.is_none());
        assert!(settle("repeat-settlement").problem_opened.is_none());
        let module = AutomationModule::new("profile-1", "library-1", &w.kernel);
        let item = latest_occurrence(&module, "automation");
        assert_eq!(item.trigger, AutomationTriggerKind::Event);
        assert_eq!(item.matched, Some(true));
        assert_eq!(item.runs[0].session_id.as_ref(), Some(&launch.session_id));
        if accepted {
            assert_eq!(item.outcome, AutomationOccurrenceOutcome::Running);
        } else {
            assert_eq!(item.outcome, AutomationOccurrenceOutcome::DidNotStart);
            assert_eq!(
                item.failure.as_ref().unwrap().code,
                AutomationFailureCode::AutomationChanged
            );
            assert_eq!(item.runs[0].state, AutomationRunState::Failed);
        }
        assert_eq!(held(), !accepted);
        let result = w.module.apply(
            &context(),
            request(
                "update-after-settlement",
                command(SourceCommand::BeginThreadDeliveryBatch {
                    message_id: "source-update".into(),
                }),
            ),
        );
        assert_eq!(result.is_ok(), accepted);
        if accepted {
            apply(&w.module,"event-turn-failed",ProjectWorkspaceIntent::RecordSessionExecution {
                session_id:launch.session_id.clone(),expected_revision:0,scoped_observations:vec![],
                observation:serde_json::from_value(serde_json::json!({
                    "state":"failed","runId":"event-run","runStartedAt":0,"pendingRequestIds":[],
                    "pendingRequests":[],"queue":null,"terminalStatus":"failed","failureReason":"Service unavailable",
                    "personStopped":false,"stalled":false,"progressFingerprint":null,"progressSince":0
                })).unwrap(),
            });
            let item = latest_occurrence(&module, "automation");
            assert_eq!(item.outcome, AutomationOccurrenceOutcome::Failed);
            assert_eq!(
                item.failure.as_ref().unwrap().code,
                AutomationFailureCode::TurnFailed
            );
        }
        w.kernel.readers().read_default(move |c| {
            let problem:String=c.query_row("SELECT json_extract(evidence_json,'$.failure.stage') FROM problems WHERE kind='automation_failing' AND resolved_at_ms IS NULL",[],|r|r.get(0))?;
            assert_eq!(problem,if accepted {"running"}else{"admission"});
            assert_eq!(c.query_row("SELECT count(*) FROM inbox_rows WHERE row_kind='turn'",[],|r|r.get::<_,i64>(0))?,0);
            Ok(())
        }).unwrap();
    }
}

#[test]
fn ask_confirmation_uses_the_page_start_pause_guard() {
    use nodex_core_contracts::{collection::CollectionWindowRequest, inbox::*};
    let w = setup();
    automation(&w, "automation", AutomationMode::AskFirst);
    event(&w, 1);
    let r = pending(&w).remove(0);
    begin(&w, &r);
    apply(&w.module, "submit", submit(&r, true));
    let ProjectWorkspaceReadValue::InboxWindow { items } = read(
        &w.module,
        ProjectWorkspaceRead::InboxWindow {
            scope: ProjectWorkspaceInboxScope::All,
            filter: ProjectWorkspaceInboxWindowFilter::Inbox,
            window: CollectionWindowRequest {
                first: Some(10),
                after: None,
            },
        },
    ) else {
        panic!()
    };
    let proposal = items.items[0].proposal.clone().unwrap();
    apply(
        &w.module,
        "pause",
        ProjectWorkspaceIntent::PauseWork {
            scope: ExecutionHoldScope::Space,
        },
    );
    let result = w.module.apply(
        &context(),
        request(
            "confirm-paused",
            ProjectWorkspaceIntent::ConfirmInboxDispatch {
                skill_invocations: vec![],
                confirmed_by: InboxConfirmedBy::User,
                expected_store_epoch: "epoch-1".into(),
                basis: proposal.basis,
                execution_selection: None,
                proposal_id: proposal.proposal_id,
                expected_revision: proposal.revision,
                action: None,
                session_id: None,
            },
        ),
    );
    assert!(result.is_err());
    w.kernel
        .readers()
        .read_default(|c| {
            assert_eq!(
                c.query_row("SELECT count(*) FROM page_work_launches", [], |r| r
                    .get::<_, i64>(0))?,
                0
            );
            assert_eq!(
                c.query_row(
                    "SELECT count(*) FROM automation_decisions WHERE status='held'",
                    [],
                    |r| r.get::<_, i64>(0)
                )?,
                1
            );
            Ok(())
        })
        .unwrap();
}

#[test]
fn equivalent_text_with_different_runbooks_requires_separate_owner_review() {
    let w = setup();
    let page = "019d0000-0000-7000-8000-000000000094";
    apply(
        &w.module,
        "runbook",
        ProjectWorkspaceIntent::CreatePageFor {
            target: ProjectWorkspacePageCreationTarget::Project {
                project_id: "project:default".into(),
            },
            page_id: page.into(),
            document_id: "019d0000-0000-7000-8000-000000000095".into(),
            title: "Runbook".into(),
        },
    );
    automation(&w, "one", AutomationMode::Run);
    configured_automation(&w, "two", AutomationMode::Run, Some(page));
    event(&w, 1);
    let r = pending(&w).remove(0);
    begin(&w, &r);
    let mut intent = submit(&r, true);
    if let ProjectWorkspaceIntent::AgentCommand { intent, .. } = &mut intent
        && let ProjectWorkspaceIntent::AutomationAssessment {
            command:
                AutomationAssessmentCommand::Submit {
                    proposed_actions, ..
                },
        } = intent.as_mut()
    {
        proposed_actions[0].automation_ids.push("two".into());
        proposed_actions.truncate(1);
    }
    apply(&w.module, "submit", intent);
    w.kernel.readers().read_default(|c| {
        assert_eq!(c.query_row("SELECT count(*) FROM page_work_launches",[],|r|r.get::<_,i64>(0))?,0);
        assert_eq!(c.query_row("SELECT count(DISTINCT page_id) FROM automation_decisions WHERE mode='ask_first' AND status='held'",[],|r|r.get::<_,i64>(0))?,2);
        Ok(())
    }).unwrap();
}

#[test]
fn an_assessment_run_can_only_read_and_submit_its_own_request() {
    let w = setup();
    automation(&w, "automation", AutomationMode::DryRun);
    event(&w, 1);
    let r = pending(&w).remove(0);
    begin(&w, &r);
    let mut elsewhere = r.clone();
    elsewhere.request_id = "unassigned-request".into();
    launch_assessment(&w, &elsewhere);
    let ProjectWorkspaceIntent::AgentCommand {
        provenance: wrong, ..
    } = submit(&elsewhere, false)
    else {
        unreachable!()
    };
    let valid = submit(&r, false);
    let ProjectWorkspaceIntent::AgentCommand {
        provenance: right,
        intent,
    } = &valid
    else {
        unreachable!()
    };
    let evidence = |provenance| ProjectWorkspaceRead::AutomationAssessments {
        read: AutomationAssessmentRead::Resource {
            request_id: r.request_id.clone(),
            generation: r.generation,
            resource: AutomationAssessmentResource::Triggers,
            cursor: None,
            provenance,
        },
    };
    let read = |provenance| {
        w.module.read(
            &context(),
            ModuleReadRequest {
                contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                read: evidence(provenance),
            },
        )
    };
    assert_eq!(
        read(wrong.clone()).unwrap_err().code,
        CoreErrorCode::Unauthorized
    );
    read(right.clone()).unwrap();
    let error = w
        .module
        .apply(
            &context(),
            request(
                "submit-elsewhere",
                ProjectWorkspaceIntent::AgentCommand {
                    provenance: wrong,
                    intent: intent.clone(),
                },
            ),
        )
        .unwrap_err();
    assert_eq!(error.code, CoreErrorCode::Unauthorized);
    apply(&w.module, "submit-own", valid);
    let recorded = crate::workspace::test_support::activity_rows(&w.module);
    let assessment = recorded
        .iter()
        .find(|row| row.evidence["fact_kind"] == "assessment")
        .unwrap();
    assert_eq!(
        assessment.evidence["decision_session_id"],
        assessment_session(&r)
    );
}
