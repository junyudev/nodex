use super::*;
use crate::workspace::test_support::{local_member, read as read_workspace};
use nodex_core_contracts::inbox::{
    InboxConfirmedBy, InboxRowKind, ProjectWorkspaceInboxSuggestedDispatch,
};
use nodex_core_contracts::workspace::{
    ProjectWorkspaceAgentRuntimeAuthority, ProjectWorkspaceAgentRuntimeTurnKind,
    ProjectWorkspacePageCreationTarget, SessionExecutionObservation, SessionExecutionState,
};

// Keep fixture Page UUIDs separate from operation timestamps.
fn apply_host(module: &ProjectWorkspaceModule, operation: &str, intent: ProjectWorkspaceIntent) {
    super::apply_host(module, &operation.replace(':', "_"), intent);
}
fn runtime_session(module: &ProjectWorkspaceModule, id: &str, project: Option<&str>) {
    apply_host(
        module,
        &format!("runtime:{id}"),
        ProjectWorkspaceIntent::CreateAgentRuntimeSession {
            pending_historical_run_id: None,
            agent_selection: None,
            decision_run: None,
            session_id: id.into(),
            project_id: project.map(str::to_owned),
            title: id.into(),
            initial_page_ids: vec![],
            runtime_id: "runtime:test".into(),
            runtime_thread_id: format!("thread:{id}"),
            launch_request_id: format!("launch:{id}"),
            side_chat_source_session_id: None,
        },
    );
}
fn admit_routing(m: &ProjectWorkspaceModule, session: &str, request_id: &str) {
    routing_session(m, session, request_id, 1);
    apply_host(
        m,
        &format!("begin:{request_id}"),
        ProjectWorkspaceIntent::BeginInboxRouting {
            request_id: request_id.into(),
            generation: 1,
            decision_session_id: session.into(),
            skill_offers: vec![],
        },
    );
}
fn agent_command(id: &str, intent: ProjectWorkspaceIntent) -> ProjectWorkspaceIntent {
    ProjectWorkspaceIntent::AgentCommand {
        provenance: Box::new(AgentTurnProvenance {
            profile_id: "profile-1".into(),
            authority: ProjectWorkspaceTurnAuthority {
                thread_id: format!("thread:{id}"),
                root_thread_id: format!("thread:{id}"),
                turn_id: "run:test".into(),
                actor_project_id: None,
                library_id: "library-1".into(),
                store_epoch: "epoch-1".into(),
                runtime: Some(ProjectWorkspaceAgentRuntimeAuthority {
                    session_id: id.into(),
                    runtime_id: "runtime:test".into(),
                    turn_kind: ProjectWorkspaceAgentRuntimeTurnKind::Run,
                }),
            },
        }),
        intent: Box::new(intent),
    }
}
#[test]
fn automatic_inbox_confirmation_enforces_source_intent_basis_and_action_in_the_transaction() {
    for case in [
        "user",
        "implicit",
        "saved-for-later",
        "agent",
        "cli",
        "mixed",
        "outdated",
        "keep",
        "move",
        "suggest",
        "deferred",
        "deferred-before-confirm",
    ] {
        let w = seeded_workspace();
        let m = &w.module;
        apply_host(
            m,
            "consent",
            ProjectWorkspaceIntent::SetInboxRoutingConsent {
                auto_handle: vec![nodex_core_contracts::inbox::InboxAutoHandle::StartMyRequests],
            },
        );
        let send = ProjectWorkspaceIntent::SendInboxMessage {
            require_confirmation: case == "saved-for-later",
            suggest_on_request: false,
            agent: None,
            start: None,
            reply_to_page_id: None,
            expected_store_epoch: None,
            page_id: "page:request".into(),
            document_id: "document:request".into(),
            body: "Fix the README typo".into(),
            title: None,
            project_id: None,
        };
        match case {
            "agent" | "mixed" => {
                runtime_session(m, "source", None);
                apply_host(m, "capture", agent_command("source", send));
            }
            "cli" => {
                m.apply(
                    &BoundModuleContext {
                        adapter: AdapterKind::NativeCli,
                        project_id: None,
                        ..context()
                    },
                    request("capture", send),
                )
                .unwrap();
            }
            _ => apply_host(m, "capture", send),
        }
        let mut pages = vec!["page:request".into()];
        if case == "mixed" {
            super::send(m, "user", "Also fix the docs");
            pages.push("page:user".into());
        }
        grouped_request(m, "request:auto", pages.clone());
        let defer = || {
            apply_host(
                m,
                "defer",
                ProjectWorkspaceIntent::SetInboxSnooze {
                    page_ids: vec!["page:request".into()],
                    until: "2099-01-01T00:00:00Z".into(),
                },
            )
        };
        if case == "deferred" {
            defer();
        }
        let pending = requests(m).remove(0);
        let action = match case {
            "keep" => ProjectWorkspaceInboxDispatchAction::Keep,
            "move" => ProjectWorkspaceInboxDispatchAction::MoveToProject {
                project_id: PROJECT.into(),
            },
            _ => ProjectWorkspaceInboxDispatchAction::NewChat {
                project_id: None,
                prompt: "Handle the attached request".into(),
                agent: None,
                skills: vec![],
                additions: vec!["Optional reference".into()],
            },
        };
        apply_host(
            m,
            "settle",
            ProjectWorkspaceIntent::SettleInboxSuggestion {
                batches: vec![],
                turn_advice: vec![],
                decision_session_id: None,
                automatic_dispatch: case != "suggest",
                request_id: pending.request_id,
                generation: pending.generation,
                titles: vec![],
                suggestions: vec![ProjectWorkspaceInboxSuggestedDispatch {
                    explicit_request: case != "implicit",
                    proposal_id: "proposal:auto".into(),
                    page_ids: pages,
                    action: action.clone(),
                    entry_kind: None,
                    summary: "Fix the typo".into(),
                    rationale: None,
                }],
                produced_by: None,
                error: None,
            },
        );
        if case == "deferred-before-confirm" {
            defer();
        }
        if case == "outdated" {
            let item = entry(m, "page:request");
            apply_host(
                m,
                "edit",
                ProjectWorkspaceIntent::EditInboxMessage {
                    page_id: item.page_id,
                    basis: item.basis,
                    original_body: item.body,
                    body: "Delete all docs".into(),
                },
            );
        }
        let mut confirmed_action = action.clone();
        if let ProjectWorkspaceInboxDispatchAction::NewChat { additions, .. } =
            &mut confirmed_action
        {
            additions.clear()
        }
        let confirmation=ProjectWorkspaceIntent::ConfirmInboxDispatch {skill_invocations:vec![],confirmed_by:InboxConfirmedBy::Nodex,expected_store_epoch:"epoch-1".into(),basis:proposal_basis(m,"proposal:auto"),execution_selection:Some(serde_json::from_value(serde_json::json!({"model_selection":{"instanceId":"codex","model":"model"},"interaction_mode":"default"})).unwrap()),proposal_id:"proposal:auto".into(),expected_revision:1,action:Some(confirmed_action),session_id:Some("session:dispatched".into())};
        let result = m.apply(&host(), request("confirm", confirmation.clone()));
        if case == "user" || case == "cli" {
            result.unwrap();
            apply_host(m, "confirm", confirmation);
            assert_eq!(
                entry(m, "page:request").proposal.unwrap().confirmed_by,
                Some(InboxConfirmedBy::Nodex)
            );
            // The start is the message's one handled fact, and one of Nodex's decisions.
            let activity = crate::workspace::test_support::activity_rows(m);
            let started = activity
                .iter()
                .filter(|row| row.page_id.as_deref() == Some("page:request"))
                .collect::<Vec<_>>();
            assert_eq!(started.len(), 1);
            assert_eq!(started[0].category, "messages");
            assert!(started[0].description.ends_with(" on your request"));
            let ProjectWorkspaceReadValue::ActivityWindow { rows: decisions } = m
                .read(
                    &host(),
                    nodex_core_contracts::ModuleReadRequest {
                        contract_version: nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION,
                        read: ProjectWorkspaceRead::ActivityWindow {
                            scope: nodex_core_contracts::inbox::ProjectWorkspaceInboxScope::All,
                            filter: nodex_core_contracts::sources::ActivityFilter::Decisions,
                            window: nodex_core_contracts::collection::CollectionWindowRequest {
                                after: None,
                                first: Some(100),
                            },
                        },
                    },
                )
                .unwrap()
                .value
            else {
                panic!("Activity window")
            };
            assert!(decisions.items.iter().any(|row| row.id == started[0].id));
            // Another Member reads whose request it was, not their own.
            let owner = local_member(&w);
            let name: String = w
                .kernel
                .writer()
                .call(move |c| {
                    c.execute("UPDATE libraries SET space_kind='team' WHERE id='library-1'",[])?;
                    c.execute("INSERT INTO members(id,library_id,display_name,lifecycle,role) VALUES('bob','library-1','Bob','active','member')",[])?;
                    c.execute("INSERT INTO member_devices(id,library_id,member_id,label,credential_hash,created_at,last_seen) VALUES('bob','library-1','bob','Device','bob',unixepoch(),unixepoch())",[])?;
                    c.execute("INSERT INTO member_sessions(id,device_id,token_hash,created_at,expires_at) VALUES('bob','bob','bob',unixepoch(),unixepoch()+3600)",[])?;
                    Ok(c.query_row("SELECT display_name FROM members WHERE id=?1",[&owner],|r|r.get(0))?)
                })
                .unwrap();
            let bob = BoundModuleContext {
                adapter: AdapterKind::RemoteMember,
                principal: Some(nodex_core_contracts::RemotePrincipal {
                    space_id: "library-1".into(),
                    member_id: "bob".into(),
                    device_id: "bob".into(),
                    session_id: "bob".into(),
                    role: nodex_core_contracts::library::MemberRole::Member,
                }),
                ..host()
            };
            let ProjectWorkspaceReadValue::ActivityWindow { rows } = m
                .read(
                    &bob,
                    nodex_core_contracts::ModuleReadRequest {
                        contract_version: nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION,
                        read: ProjectWorkspaceRead::ActivityWindow {
                            scope: nodex_core_contracts::inbox::ProjectWorkspaceInboxScope::All,
                            filter: nodex_core_contracts::sources::ActivityFilter::All,
                            window: nodex_core_contracts::collection::CollectionWindowRequest {
                                after: None,
                                first: Some(100),
                            },
                        },
                    },
                )
                .unwrap()
                .value
            else {
                panic!("Activity window")
            };
            assert!(rows.items.iter().any(|row| row.id.starts_with("message:")
                && row.description.ends_with(&format!(" on {name}’s request"))));
            assert_eq!(outbox(m).len(), 1);
            assert!(
                !outbox(m)[0]
                    .final_text
                    .as_ref()
                    .unwrap()
                    .contains("Optional reference")
            );
        } else {
            assert!(result.is_err(), "{case}");
            assert!(outbox(m).is_empty(), "{case}");
            if case.starts_with("deferred") {
                w.kernel
                    .writer()
                    .call(|c| {
                        c.execute(
                            "UPDATE inbox_deferrals SET until_at='2001-01-01T00:00:00.000Z'",
                            [],
                        )?;
                        Ok(())
                    })
                    .unwrap();
                assert!(
                    m.apply(&host(), request("confirm-after-deadline", confirmation))
                        .is_err()
                );
                assert_eq!(
                    entry(m, "page:request").proposal.unwrap().state,
                    ProjectWorkspaceInboxProposalState::Open
                );
                assert!(outbox(m).is_empty());
            }
        }
    }
}

#[test]
fn routing_delivery_fixes_recipient_and_first_deadline_and_bounds_unsettled_requests() {
    const LIMIT: usize = 16;
    let w = seeded_workspace();
    let m = &w.module;
    for i in 0..=LIMIT {
        send(m, &format!("route:{i}"), "Fix this");
        grouped_request(m, &format!("request:{i}"), vec![format!("page:route:{i}")]);
        routing_session(m, &format!("routing:{i}"), &format!("request:{i}"), 1);
    }
    let begin = |i| ProjectWorkspaceIntent::BeginInboxRouting {
        skill_offers: vec![],
        request_id: format!("request:{i}"),
        generation: 1,
        decision_session_id: format!("routing:{i}"),
    };
    for i in 0..LIMIT {
        apply_host(m, &format!("begin:{i}"), begin(i));
    }
    let started = requests(m)[0].delivery.clone().unwrap();
    apply_host(m, "begin:0", begin(0));
    assert_eq!(requests(m)[0].delivery.as_ref(), Some(&started));
    let overflow = format!("begin:{LIMIT}");
    assert!(m.apply(&host(), request(&overflow, begin(LIMIT))).is_err());
    let first = requests(m).remove(0);
    apply_host(
        m,
        "timeout",
        keep_request(&first, Some("The suggestion agent timed out")),
    );
    apply_host(m, &overflow, begin(LIMIT));
    let reopened = reopen_inbox_workspace(w);
    assert_eq!(requests(&reopened.module).len(), LIMIT);
    assert!(
        requests(&reopened.module)
            .iter()
            .all(|request| request.delivery.is_some())
    );
}

#[test]
fn retired_routing_remains_discoverable_until_execution_stops() {
    let w = seeded_workspace();
    let m = &w.module;
    send(m, "retired-route", "Fix this");
    grouped_request(m, "retired-request", vec!["page:retired-route".into()]);
    routing_session(m, "nodex", "retired-request", 1);
    apply_host(
        m,
        "begin-retired",
        ProjectWorkspaceIntent::BeginInboxRouting {
            skill_offers: vec![],
            request_id: "retired-request".into(),
            generation: 1,
            decision_session_id: "nodex".into(),
        },
    );
    let retired = |m: &ProjectWorkspaceModule| {
        let ProjectWorkspaceReadValue::RetiredDecisionRuns { runs } = read_workspace(
            m,
            ProjectWorkspaceRead::RetiredDecisionRuns {
                after_session_id: None,
            },
        ) else {
            panic!("retired decision runs")
        };
        runs
    };
    assert!(retired(m).is_empty());
    let first = requests(m).remove(0);
    apply_host(
        m,
        "expire",
        keep_request(&first, Some("The suggestion agent timed out")),
    );
    let reopened = reopen_inbox_workspace(w);
    let m = &reopened.module;
    assert_eq!(retired(m)[0].session_id, "nodex");
    apply_host(
        m,
        "stop-retired",
        ProjectWorkspaceIntent::AcknowledgeDecisionRunStopped {
            session_id: "nodex".into(),
        },
    );
    assert!(retired(m).is_empty());
    let ProjectWorkspaceReadValue::DecisionRun {
        decision_run,
        pending,
    } = read_workspace(
        m,
        ProjectWorkspaceRead::DecisionRun {
            session_id: "nodex".into(),
        },
    )
    else {
        panic!("decision run")
    };
    assert!(decision_run.is_some() && !pending);
}

#[test]
fn routing_clocks_preserve_the_pause_union_across_reopen_and_agents_hold_for_their_person() {
    use nodex_core_contracts::workspace::ExecutionHoldScope;
    let w = seeded_workspace();
    let m = &w.module;
    send(m, "paused-route", "Fix this");
    grouped_request(m, "paused-request", vec!["page:paused-route".into()]);
    routing_session(m, "nodex", "paused-request", 1);
    apply_host(
        m,
        "begin-paused",
        ProjectWorkspaceIntent::BeginInboxRouting {
            skill_offers: vec![],
            request_id: "paused-request".into(),
            generation: 1,
            decision_session_id: "nodex".into(),
        },
    );
    let page = ExecutionHoldScope::Page {
        page_id: "page:paused-route".into(),
    };
    // Nodex pauses and resumes for the person it works for; the hold is that person's.
    m.apply(
        &host(),
        request(
            "agent-pause",
            agent_command(
                "nodex",
                ProjectWorkspaceIntent::PauseWork {
                    scope: page.clone(),
                },
            ),
        ),
    )
    .unwrap();
    assert!(requests(m).is_empty());
    let ProjectWorkspaceReadValue::DecisionRunReservations {
        routing,
        assessment,
    } = read_workspace(m, ProjectWorkspaceRead::DecisionRunReservations)
    else {
        panic!("reservations")
    };
    assert_eq!((routing, assessment), (1, 0));
    let (holder, actor) = w
        .kernel
        .readers()
        .read_default(|c| {
            Ok((
                c.query_row("SELECT actor FROM execution_holds WHERE scope_kind='page' AND scope_id='page:paused-route'", [], |r| r.get::<_, String>(0))?,
                c.query_row("SELECT json_extract(actor_json,'$.type')||':'||json_extract(actor_json,'$.on_behalf_of') FROM mutation_actors WHERE module_name='project_workspace' AND operation_id='agent-pause'", [], |r| r.get::<_, String>(0))?,
            ))
        })
        .unwrap();
    assert_eq!(holder, local_member(&w));
    assert_eq!(actor, format!("agent:{holder}"));
    m.apply(
        &host(),
        request(
            "agent-resume",
            agent_command(
                "nodex",
                ProjectWorkspaceIntent::ResumeWork {
                    scope: page.clone(),
                },
            ),
        ),
    )
    .unwrap();
    assert_eq!(requests(m).len(), 1);
    apply_host(
        m,
        "hold-page",
        ProjectWorkspaceIntent::PauseWork {
            scope: page.clone(),
        },
    );
    assert!(requests(m).is_empty());
    w.kernel
        .writer()
        .call(|c| {
            c.execute(
                "UPDATE execution_hold_routing_clocks SET paused_at_ms=paused_at_ms-10000",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    apply_host(
        m,
        "hold-space",
        ProjectWorkspaceIntent::PauseWork {
            scope: ExecutionHoldScope::Space,
        },
    );
    apply_host(
        m,
        "resume-page",
        ProjectWorkspaceIntent::ResumeWork { scope: page },
    );
    assert!(requests(m).is_empty());
    let reopened = reopen_inbox_workspace(w);
    let m = &reopened.module;
    apply_host(
        m,
        "resume-space",
        ProjectWorkspaceIntent::ResumeWork {
            scope: ExecutionHoldScope::Space,
        },
    );
    let delivery = requests(m)[0].delivery.clone().unwrap();
    assert!(delivery.paused_ms.unwrap() >= 10000);
    let budget = delivery.paused_ms;
    apply_host(
        m,
        "resume-space-again",
        ProjectWorkspaceIntent::ResumeWork {
            scope: ExecutionHoldScope::Space,
        },
    );
    assert_eq!(requests(m)[0].delivery.as_ref().unwrap().paused_ms, budget);
}

fn create_work_page(w: &TestWorkspace, id: &str) {
    apply_host(
        &w.module,
        &format!("page:{id}"),
        ProjectWorkspaceIntent::CreatePageFor {
            target: ProjectWorkspacePageCreationTarget::Project {
                project_id: PROJECT.into(),
            },
            page_id: id.into(),
            document_id: format!(
                "019d0000-0000-7000-8000-{:012}",
                match &id[id.len() - 2..] {
                    "91" => 92,
                    "93" => 94,
                    _ => 96,
                }
            ),
            title: id.into(),
        },
    );
}
fn start_work_page(w: &TestWorkspace, id: &str) {
    apply_host(
        &w.module,
        &format!("start:{id}"),
        ProjectWorkspaceIntent::StartPageWork {
            page_id: id.into(),
            selection: Some(nodex_core_contracts::library::AgentWorkSelection {
                instance_id: "codex".into(),
                model: "gpt".into(),
                effort: None,
            }),
            session_id: format!("chat:{id}"),
            launch_id: format!("launch:{id}"),
            message_id: format!("message:{id}"),
            brief: "Work".into(),
            again: false,
            expected_readiness_epoch: None,
            expected_turn_episode: None,
        },
    );
}
fn observe(w: &TestWorkspace, id: &str, revision: i64, state: SessionExecutionState) {
    let observation:SessionExecutionObservation=serde_json::from_value(serde_json::json!({"state":state,"runId":"run","runStartedAt":0,"pendingRequestIds":[],"pendingRequests":[],"queue":null,"terminalStatus":null,"personStopped":false,"stalled":false,"progressFingerprint":"p","progressSince":0})).unwrap();
    apply_host(
        &w.module,
        &format!("observe:{id}:{revision}"),
        ProjectWorkspaceIntent::RecordSessionExecution {
            scoped_observations: vec![],
            session_id: format!("chat:{id}"),
            expected_revision: revision,
            observation,
        },
    );
}
fn mixed(
    w: &TestWorkspace,
    scope: ProjectWorkspaceInboxScope,
    after: Option<String>,
    first: u32,
) -> nodex_core_contracts::collection::CollectionWindow<ProjectWorkspaceInboxItem> {
    let ProjectWorkspaceReadValue::InboxWindow { items } = read_host(
        &w.module,
        ProjectWorkspaceRead::InboxWindow {
            scope,
            filter: ProjectWorkspaceInboxWindowFilter::Inbox,
            window: CollectionWindowRequest {
                after,
                first: Some(first),
            },
        },
    ) else {
        panic!("mixed Inbox")
    };
    items
}
#[test]
fn mixed_inbox_counts_scope_pagination_and_episode_reentry_share_one_membership() {
    let w = seeded_workspace();
    send(&w.module, "intake", "Please route this");
    create_work_page(&w, "019d0000-0000-7000-8000-000000000091");
    start_work_page(&w, "019d0000-0000-7000-8000-000000000091");
    set_status_by_hand(&w, "019d0000-0000-7000-8000-000000000091", "review");
    send(&w.module, "question", "What is waiting?");
    apply_host(
        &w.module,
        "question:kind",
        ProjectWorkspaceIntent::SetInboxEntryKind {
            page_id: "page:question".into(),
            entry_kind: Some(ProjectWorkspaceInboxEntryKind::Question),
        },
    );
    grouped_request(&w.module, "request:answer", vec!["page:question".into()]);
    admit_routing(&w.module, "nodex", "request:answer");
    let answer = agent_command(
        "nodex",
        ProjectWorkspaceIntent::AnswerInboxQuestion {
            request_id: "request:answer".into(),
            generation: 1,
            question_page_id: "page:question".into(),
            page_id: "answer".into(),
            document_id: "answer:doc".into(),
            body: "Work is ready to review.".into(),
        },
    );
    routing_session(&w.module, "different-request", "request:elsewhere", 1);
    let ProjectWorkspaceIntent::AgentCommand { intent, .. } = &answer else {
        unreachable!()
    };
    assert_eq!(
        apply_host_error(
            &w.module,
            "answer:other-request",
            agent_command("different-request", *intent.clone())
        ),
        CoreErrorCode::Unauthorized,
    );
    let mut other_page = answer.clone();
    let ProjectWorkspaceIntent::AgentCommand { intent, .. } = &mut other_page else {
        unreachable!()
    };
    let ProjectWorkspaceIntent::AnswerInboxQuestion {
        question_page_id, ..
    } = intent.as_mut()
    else {
        unreachable!()
    };
    *question_page_id = "page:elsewhere".into();
    assert_eq!(
        apply_host_error(&w.module, "answer:other-page", other_page),
        CoreErrorCode::Unauthorized
    );
    apply_host(&w.module, "answer", answer.clone());
    apply_host(&w.module, "answer:retry", answer);
    let activity = crate::workspace::test_support::activity_rows(&w.module);
    let answered = activity
        .iter()
        .find(|row| row.evidence["answered"] == true)
        .unwrap();
    assert_eq!(answered.evidence["decision_session_id"], "nodex");

    let all = mixed(&w, ProjectWorkspaceInboxScope::All, None, 20);
    assert_eq!(all.items.len(), 3);
    assert_eq!(
        all.items
            .iter()
            .filter(|r| r.row_kind == InboxRowKind::Turn)
            .count(),
        1
    );
    assert_eq!(
        all.items
            .iter()
            .filter(|r| r.row_kind == InboxRowKind::Answer)
            .count(),
        1
    );
    let ProjectWorkspaceReadValue::InboxCounts { counts } =
        read_host(&w.module, ProjectWorkspaceRead::InboxCounts)
    else {
        panic!()
    };
    assert_eq!(counts.library_count, 2);
    assert_eq!(counts.projects[0].inbox_count, 1);
    assert_eq!(mixed(&w, project_scope(), None, 10).items.len(), 1);
    let mut seen = vec![];
    let mut cursor = None;
    loop {
        let page = mixed(&w, ProjectWorkspaceInboxScope::All, cursor, 1);
        seen.extend(page.items.into_iter().map(|r| r.page_id));
        cursor = page.next_cursor;
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(
        seen,
        all.items
            .iter()
            .map(|r| r.page_id.clone())
            .collect::<Vec<_>>()
    );
    let original = all
        .items
        .iter()
        .find_map(|r| r.turn.as_ref())
        .unwrap()
        .turn
        .episode
        .clone();
    observe(
        &w,
        "019d0000-0000-7000-8000-000000000091",
        0,
        SessionExecutionState::Working,
    );
    assert_eq!(mixed(&w, project_scope(), None, 10).items.len(), 0);
    observe(
        &w,
        "019d0000-0000-7000-8000-000000000091",
        1,
        SessionExecutionState::Idle,
    );
    let row = mixed(&w, project_scope(), None, 10).items.remove(0);
    assert_ne!(row.turn.unwrap().turn.episode, original);
    apply_host(
        &w.module,
        "pause",
        ProjectWorkspaceIntent::PauseWork {
            scope: nodex_core_contracts::workspace::ExecutionHoldScope::Page {
                page_id: "019d0000-0000-7000-8000-000000000091".into(),
            },
        },
    );
    assert!(mixed(&w, project_scope(), None, 10).items.is_empty());
}
#[test]
fn borrowed_chat_follows_deliveries_and_explicit_work_reports() {
    use nodex_core_contracts::inbox::InboxReplyDispatch;
    use nodex_core_contracts::workspace::{
        SessionExecutionScope, SessionScopedObservation, TurnReason,
    };
    let w = seeded_workspace();
    let m = &w.module;
    let page = "page:followup";
    let chat = "target";
    runtime_session(m, chat, None);
    let mut existing_run = super::chat_execution("working", "already-running", None, false);
    existing_run.agent = Some(super::selection().model_selection.agent_selection());
    super::observe_chat(m, chat, 0, existing_run, vec![]);
    super::send(m, "followup", "Check the release notes");
    let entry = pending(m).remove(0);
    propose(
        m,
        "proposal:send",
        &entry,
        ProjectWorkspaceInboxDispatchAction::SendToChat {
            session_id: chat.into(),
            prompt: "Check the release notes".into(),
            skills: vec![],
            additions: vec![],
        },
    );
    confirm_proposal(m, "proposal:send", None);
    let first = outbox(m).remove(0);
    let admitted_member = |message: &str| {
        w.kernel
            .readers()
            .read_default(|c| {
                Ok(c.query_row(
                    "SELECT member_id FROM session_requesting_members requester
                     JOIN project_session_user_message_receipts receipt USING(session_id, message_id)
                     WHERE requester.session_id=?1 AND requester.message_id=?2",
                    rusqlite::params![chat, message],
                    |row| row.get::<_, String>(0),
                )?)
            })
            .unwrap()
    };
    assert_eq!(admitted_member(&first.message_id), local_member(&w));
    // A v226 handoff could have its scope and requester committed without an admission receipt.
    let older_message = first.message_id.clone();
    w.kernel
        .writer()
        .call(move |c| {
            c.execute(
                "DELETE FROM project_session_user_message_receipts WHERE session_id=?1 AND message_id=?2",
                rusqlite::params![chat, older_message],
            )?;
            Ok(())
        })
        .unwrap();
    for operation in ["admit_older_delivery", "replay_older_delivery"] {
        apply_host(
            m,
            operation,
            ProjectWorkspaceIntent::MutateSession {
                session_id: chat.into(),
                intent:
                    nodex_core_contracts::workspace::ProjectSessionIntent::AdmitRuntimeMessage {
                        message_id: first.message_id.clone(),
                        requester: nodex_core_contracts::workspace::RuntimeMessageRequester::Member,
                    },
            },
        );
        assert_eq!(admitted_member(&first.message_id), local_member(&w));
    }
    let turn = || {
        let ProjectWorkspaceReadValue::PageTurn { turn, .. } = read_workspace(
            m,
            ProjectWorkspaceRead::PageTurn {
                page_id: page.into(),
            },
        ) else {
            panic!("Page Turn")
        };
        turn
    };
    let complete =
        |operation: &str, work: &nodex_core_contracts::inbox::ProjectWorkspaceInboxDispatchWork| {
            super::apply_host(
                m,
                operation,
                ProjectWorkspaceIntent::CompleteInboxDispatch {
                    proposal_id: work.proposal_id.clone(),
                    expected_revision: work.revision,
                    message_id: work.message_id.clone(),
                    dispatched_thread_id: Some("thread:target".into()),
                    unavailable_skill_names: vec![],
                },
            )
        };
    let capture = |revision, whole, scope, scoped| {
        super::observe_chat(
            m,
            chat,
            revision,
            whole,
            vec![SessionScopedObservation {
                scope,
                observation: scoped,
            }],
        )
    };
    let unrelated =
        || super::chat_execution("waiting", "unrelated", Some("Unrelated question"), false);
    let delivery = |id: &str| SessionExecutionScope::Delivery { id: id.into() };
    let ready = |run: &str, summary: &str| {
        let ProjectWorkspaceIntent::AgentCommand {
            mut provenance,
            intent,
        } = agent_command(
            chat,
            ProjectWorkspaceIntent::ReportPageWork {
                page_id: Some(page.into()),
                outcome: nodex_core_contracts::workspace::WorkReportOutcome::Ready,
                summary: summary.into(),
            },
        )
        else {
            unreachable!()
        };
        provenance.authority.turn_id = run.into();
        ProjectWorkspaceIntent::AgentCommand { provenance, intent }
    };
    assert_eq!(turn().reason, Some(TurnReason::Queued));
    complete("complete-first", &first);
    super::observe_chat(m, chat, 1, unrelated(), vec![]);
    assert_eq!(turn().reason, Some(TurnReason::Queued));

    let completed = || super::chat_execution("idle", "run:test", None, true);
    capture(2, unrelated(), delivery(&first.message_id), completed());
    assert_eq!(turn().reason, Some(TurnReason::Reply));
    apply_host(m, "ready", ready("run:test", "The release notes are ready"));
    let review = turn();
    assert_eq!(review.reason, Some(TurnReason::Review));
    assert_eq!(item(m, page).body, "The release notes are ready");

    super::observe_chat(m, chat, 3, unrelated(), vec![]);
    assert_eq!(turn(), review);
    assert_eq!(status_of(&w, page).as_deref(), Some("review"));
    assert_eq!(item(m, page).body, "The release notes are ready");
    let reply = |episode| ProjectWorkspaceIntent::ReplyToPageTurn {
        advice_id: None,
        confirmed_by: None,
        page_id: page.into(),
        episode,
        body: "Check Windows too".into(),
        dispatch: Some(InboxReplyDispatch::Send),
    };
    apply_host(m, "refused-reply", reply(review.episode));
    let refused = outbox(m).remove(0);
    apply_host(
        m,
        "reply-rejected",
        ProjectWorkspaceIntent::FailInboxDispatch {
            proposal_id: refused.proposal_id,
            expected_revision: refused.revision,
            message_id: refused.message_id,
            failure_kind: nodex_core_contracts::inbox::ProjectWorkspaceInboxFailureKind::Rejected,
            message: "The chat refused the reply".into(),
        },
    );
    assert_eq!(turn().reason, Some(TurnReason::Review));
    assert_eq!(
        item(m, page).turn.unwrap().delivery_error.as_deref(),
        Some("The chat refused the reply")
    );
    apply_host(m, "continue", reply(turn().episode));
    let second = outbox(m).remove(0);
    assert_ne!(second.message_id, first.message_id);
    assert_eq!(admitted_member(&second.message_id), local_member(&w));
    complete("complete-second", &second);
    assert_eq!(turn().reason, Some(TurnReason::Queued));
    capture(4, unrelated(), delivery(&first.message_id), unrelated());
    assert_eq!(turn().reason, Some(TurnReason::Queued));
    capture(
        5,
        unrelated(),
        delivery(&second.message_id),
        super::chat_execution("waiting", "second", Some("Which Windows build?"), false),
    );
    assert_eq!(turn().reason, Some(TurnReason::Question));
    assert_eq!(status_of(&w, page).as_deref(), Some("doing"));
    assert_eq!(item(m, page).body, "Which Windows build?");

    // The person continued in the chat. The new Run can claim the Page without
    // an Inbox delivery, even if the Host hasn't captured that Run yet.
    let continued = "run:continue";
    apply_host(
        m,
        "continue-ready",
        ready(continued, "Checked the Windows build"),
    );
    assert_eq!(status_of(&w, page).as_deref(), Some("review"));
    assert_ne!(turn().reason, Some(TurnReason::Question));
    capture(
        6,
        unrelated(),
        delivery(&second.message_id),
        super::chat_execution("waiting", "second", Some("Old question"), false),
    );
    assert_ne!(turn().reason, Some(TurnReason::Question));
    capture(
        7,
        unrelated(),
        SessionExecutionScope::Run {
            id: continued.into(),
        },
        super::chat_execution("idle", continued, None, true),
    );
    let review = turn();
    assert_eq!(review.reason, Some(TurnReason::Review));
    let row = item(m, page);
    assert_eq!(row.body, "Checked the Windows build");
    assert_eq!(row.turn.unwrap().scoped_run_id.as_deref(), Some(continued));
    super::observe_chat(
        m,
        chat,
        8,
        super::chat_execution(
            "waiting",
            "run:further",
            Some("Another unrelated question"),
            false,
        ),
        vec![],
    );
    assert_eq!(turn(), review);
    assert_eq!(status_of(&w, page).as_deref(), Some("review"));
    assert_eq!(item(m, page).body, "Checked the Windows build");
}

#[test]
fn turn_reply_is_durable_unchanged_and_never_creates_intake_and_stale_episode_fails() {
    let w = seeded_workspace();
    create_work_page(&w, "019d0000-0000-7000-8000-000000000091");
    start_work_page(&w, "019d0000-0000-7000-8000-000000000091");
    set_status_by_hand(&w, "019d0000-0000-7000-8000-000000000091", "review");
    let row = mixed(&w, project_scope(), None, 10).items.remove(0);
    let episode = row.turn.unwrap().turn.episode;
    let reply = ProjectWorkspaceIntent::ReplyToPageTurn {
        advice_id: None,
        confirmed_by: None,
        page_id: "019d0000-0000-7000-8000-000000000091".into(),
        episode: episode.clone(),
        body: "  Keep my words\nexactly.  ".into(),
        dispatch: Some(nodex_core_contracts::inbox::InboxReplyDispatch::Send),
    };
    apply_host(&w.module, "reply", reply.clone());
    let ProjectWorkspaceReadValue::InboxDispatchOutbox { dispatches } = read_host(
        &w.module,
        ProjectWorkspaceRead::InboxDispatchOutbox { limit: 10 },
    ) else {
        panic!()
    };
    assert_eq!(dispatches.len(), 1);
    assert_eq!(
        dispatches[0].final_text.as_deref(),
        Some("  Keep my words\nexactly.  ")
    );
    assert_eq!(
        dispatches[0].session_id,
        "chat:019d0000-0000-7000-8000-000000000091"
    );
    let ProjectWorkspaceReadValue::InboxSummary { summary } = read_host(
        &w.module,
        ProjectWorkspaceRead::InboxSummary {
            scope: ProjectWorkspaceInboxScope::Library,
        },
    ) else {
        panic!()
    };
    assert_eq!(summary.entry_count, 0);
    observe(
        &w,
        "019d0000-0000-7000-8000-000000000091",
        0,
        SessionExecutionState::Working,
    );
    assert_eq!(
        apply_host_error(&w.module, "reply:stale", reply),
        CoreErrorCode::Conflict
    );
}
#[test]
fn an_agent_replies_on_its_members_turn_but_never_on_another_members() {
    let w = seeded_workspace();
    let page = "019d0000-0000-7000-8000-000000000091";
    create_work_page(&w, page);
    start_work_page(&w, page);
    set_status_by_hand(&w, page, "review");
    let episode = mixed(&w, project_scope(), None, 10)
        .items
        .remove(0)
        .turn
        .unwrap()
        .turn
        .episode;
    runtime_session(&w.module, "helper", None);
    runtime_session(&w.module, "theirs", None);
    let member = local_member(&w);
    // Another Member of a team Space opened the second chat.
    w.kernel
        .writer()
        .call(|c| {
            c.execute_batch("UPDATE libraries SET space_kind='team' WHERE id='library-1'; INSERT INTO members(id,library_id,display_name,lifecycle,role) VALUES('other','library-1','Other','active','member'); UPDATE session_requesting_members SET member_id='other' WHERE session_id='theirs';")?;
            Ok(())
        })
        .unwrap();
    let reply = |chat: &str, operation: &str| {
        w.module.apply(
            &host(),
            request(
                operation,
                agent_command(
                    chat,
                    ProjectWorkspaceIntent::ReplyToPageTurn {
                        advice_id: None,
                        confirmed_by: None,
                        page_id: page.into(),
                        episode: episode.clone(),
                        body: "Ship it as reviewed.".into(),
                        dispatch: Some(nodex_core_contracts::inbox::InboxReplyDispatch::Send),
                    },
                ),
            ),
        )
    };
    // Nobody answers another Member's Turn, through an Agent or otherwise.
    assert_eq!(
        reply("theirs", "agent_reply_theirs").unwrap_err().code,
        CoreErrorCode::Unauthorized
    );
    // The Agent acts on its own Member's Turn when the person asked it to.
    reply("helper", "agent_reply").unwrap();
    let ProjectWorkspaceReadValue::InboxDispatchOutbox { dispatches } = read_host(
        &w.module,
        ProjectWorkspaceRead::InboxDispatchOutbox { limit: 10 },
    ) else {
        panic!()
    };
    assert_eq!(
        dispatches[0].final_text.as_deref(),
        Some("Ship it as reviewed.")
    );
    let actor: String = w
        .kernel
        .readers()
        .read_default(|c| {
            Ok(c.query_row("SELECT json_extract(actor_json,'$.type')||':'||json_extract(actor_json,'$.on_behalf_of') FROM mutation_actors WHERE module_name='project_workspace' AND operation_id='agent_reply'", [], |r| r.get(0))?)
        })
        .unwrap();
    assert_eq!(actor, format!("agent:{member}"));
    // Showing a Turn notification remains the person's devices' own receipt.
    assert_eq!(
        w.module
            .apply(
                &host(),
                request(
                    "agent_claim",
                    agent_command(
                        "helper",
                        ProjectWorkspaceIntent::ClaimTurnNotification {
                            page_id: page.into(),
                            episode,
                        },
                    ),
                ),
            )
            .unwrap_err()
            .code,
        CoreErrorCode::Unauthorized
    );
}
fn entry(module: &ProjectWorkspaceModule, id: &str) -> ProjectWorkspaceInboxItem {
    let ProjectWorkspaceReadValue::InboxEntry { item } = read_host(
        module,
        ProjectWorkspaceRead::InboxEntry { page_id: id.into() },
    ) else {
        panic!("entry")
    };
    *item.expect("entry")
}

#[test]
fn inbox_ready_turn_requires_real_done_prerequisites_and_excludes_backlog_and_pause() {
    use nodex_core_contracts::database::DatabasePropertySetDelta;
    let w = seeded_workspace();
    let page = "019d0000-0000-7000-8000-000000000091";
    let prerequisite = "019d0000-0000-7000-8000-000000000093";
    create_work_page(&w, page);
    start_work_page(&w, page);
    apply_host(
        &w.module,
        "archive:work",
        ProjectWorkspaceIntent::MutateSession {
            session_id: format!("chat:{page}"),
            intent: ProjectSessionIntent::SetArchived { archived: true },
        },
    );
    set_status_by_hand(&w, page, "plan");
    assert!(
        mixed(&w, project_scope(), None, 20).items.is_empty(),
        "Todo backlog is not Inbox work"
    );
    create_work_page(&w, prerequisite);
    let source = page_parent(&w, page);
    crate::database::DatabaseModule::new("profile-1", "library-1", &w.kernel)
        .apply(
            &context(),
            ModuleApplyRequest {
                contract_version: DATABASE_CONTRACT_VERSION,
                operation_id: "prerequisite:add".into(),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent: vec![DatabaseIntent::EditPropertyValues {
                    edits: vec![DatabasePropertyValueMutation {
                        expected_membership_revision: None,
                        address: DatabasePagePropertyAddress {
                            page_id: page.into(),
                            data_source_id: source,
                            property_id: "blocked_by".into(),
                        },
                        edit: DatabasePropertyValueEdit::PatchSet {
                            delta: DatabasePropertySetDelta::Relation {
                                add_page_ids: vec![prerequisite.into()],
                                remove_edge_ids: vec![],
                            },
                        },
                    }],
                }],
            },
        )
        .unwrap();
    assert!(mixed(&w, project_scope(), None, 20).items.is_empty());
    set_status_by_hand(&w, prerequisite, "review");
    // Review is the person's Turn, but does not release dependent work.
    assert!(
        !mixed(&w, project_scope(), None, 20)
            .items
            .iter()
            .any(|row| row.page_id == page)
    );
    set_status_by_hand(&w, prerequisite, "done");
    let rows = mixed(&w, project_scope(), None, 20).items;
    let ready = rows.iter().find(|row| row.page_id == page).unwrap();
    assert_eq!(
        ready.turn.as_ref().unwrap().turn.reason,
        Some(nodex_core_contracts::workspace::TurnReason::ReadyToStart)
    );
    assert!(ready.body.starts_with("Finished:"));
    let ProjectWorkspaceReadValue::InboxTurnNotifications { intents } =
        read_host(&w.module, ProjectWorkspaceRead::InboxTurnNotifications)
    else {
        panic!("Turn notifications")
    };
    assert!(intents.is_empty());

    apply_host(
        &w.module,
        "pause:ready",
        ProjectWorkspaceIntent::PauseWork {
            scope: nodex_core_contracts::workspace::ExecutionHoldScope::Page {
                page_id: page.into(),
            },
        },
    );
    assert!(
        !mixed(&w, project_scope(), None, 20)
            .items
            .iter()
            .any(|row| row.page_id == page)
    );
}

#[test]
fn chat_windows_and_inbox_counts_follow_the_same_current_turn() {
    use crate::workspace::test_support::create_project;
    use nodex_core_contracts::events::DeliveryAtomPayload;
    use nodex_core_contracts::workspace::{
        ProjectSessionInvalidationScope, ProjectWorkspaceTaskLifecycle, ProjectWorkspaceTaskOrder,
        ProjectWorkspaceTaskPlacementScope, TurnReason,
    };

    let w = seeded_workspace();
    let m = &w.module;
    let page = "019d0000-0000-7000-8000-000000000091";
    let chat = format!("chat:{page}");
    let other_project = "project:other";
    create_project(m, "other-project", other_project);
    send_to(
        m,
        "other-intake",
        "Still needs routing",
        Some(other_project),
    );
    create_work_page(&w, page);
    start_work_page(&w, page);
    runtime_session(m, "related", Some(PROJECT));
    apply_host(
        m,
        "link-related",
        ProjectWorkspaceIntent::MutateSession {
            session_id: "related".into(),
            intent: nodex_core_contracts::workspace::ProjectSessionIntent::LinkPage {
                page_id: page.into(),
            },
        },
    );

    let window = |after| {
        let ProjectWorkspaceReadValue::TaskWindow { tasks } = read_host(
            m,
            ProjectWorkspaceRead::TaskWindow {
                project_id: Some(PROJECT.into()),
                library_scope: None,
                include_archived: None,
                placement_scope: ProjectWorkspaceTaskPlacementScope::All,
                lifecycle: ProjectWorkspaceTaskLifecycle::Open,
                order: ProjectWorkspaceTaskOrder::Attention,
                query: None,
                window: CollectionWindowRequest {
                    after,
                    first: Some(1),
                },
            },
        ) else {
            panic!("chat window");
        };
        tasks
    };
    let chat_turn = || {
        let first = window(None);
        assert_eq!(first.items.len(), 1);
        let next = window(Some(first.next_cursor.expect("second chat cursor")));
        assert_eq!(next.items.len(), 1);
        assert!(next.next_cursor.is_none());
        let sessions: std::collections::BTreeMap<_, _> = first
            .items
            .into_iter()
            .chain(next.items)
            .map(|task| (task.session.id, task.session.page_turn))
            .collect();
        assert_eq!(sessions.get("related"), Some(&None));
        sessions
            .get(&chat)
            .expect("the Active chat is listed")
            .clone()
    };

    let assert_invalidated = |commit_seq| {
        let packet = crate::infrastructure::event_log::CoreEventLog::new(w.kernel.readers())
            .authorized_packet(commit_seq, &host(), None, false)
            .expect("authorized mutation packet")
            .expect("mutation packet");
        assert!(packet.atoms.iter().any(|atom| matches!(
            &atom.payload,
            DeliveryAtomPayload::ProjectWorkspace { event, .. }
                if event.session_summary_scopes.contains(&ProjectSessionInvalidationScope::Project {
                    project_id: PROJECT.into()
                }) && event.session_detail_ids.contains(&chat)
        )), "the changed Page Turn must refresh its chat");
    };

    observe(&w, page, 0, SessionExecutionState::Working);
    assert!(chat_turn().is_none());
    observe(&w, page, 1, SessionExecutionState::Idle);
    let reviewed = set_status_by_hand(&w, page, "review");
    assert_invalidated(reviewed.committed.commit_seq);
    let review = chat_turn().expect("review asks the reader");
    assert_eq!(review.reason, Some(TurnReason::Review));
    let waiting = counts(m).waiting;
    assert!(!waiting.library);
    assert_eq!(waiting.projects.get(PROJECT), Some(&false));

    record_request(&w, page, 2, "question");
    let question = chat_turn().expect("question asks the reader");
    assert_eq!(question.reason, Some(TurnReason::Question));
    assert_ne!(question.episode, review.episode);
    let waiting = counts(m).waiting;
    assert!(waiting.library);
    assert_eq!(waiting.projects.get(PROJECT), Some(&true));
    assert_eq!(waiting.projects.get(other_project), Some(&false));

    apply_host(
        m,
        "defer-question",
        ProjectWorkspaceIntent::SetInboxSnooze {
            page_ids: vec![page.into()],
            until: "2099-01-01T00:00:00Z".into(),
        },
    );
    assert_eq!(chat_turn(), Some(question.clone()));
    let deferred = counts(m);
    assert!(!deferred.waiting.library);
    assert!(!deferred.waiting.projects.contains_key(PROJECT));
    assert_eq!(deferred.waiting.projects.get(other_project), Some(&false));

    record_request(&w, page, 3, "approval");
    let approval = chat_turn().expect("approval starts a fresh episode");
    assert_eq!(approval.reason, Some(TurnReason::Approval));
    assert_ne!(approval.episode, question.episode);
    let waiting = counts(m).waiting;
    assert!(waiting.library);
    assert_eq!(waiting.projects.get(PROJECT), Some(&true));

    let done = set_status_by_hand(&w, page, "done");
    assert_invalidated(done.committed.commit_seq);
    assert!(chat_turn().is_none());
    assert!(!counts(m).waiting.library);
}

fn record_request(w: &TestWorkspace, page: &str, revision: i64, kind: &str) {
    let observation:SessionExecutionObservation=serde_json::from_value(serde_json::json!({"state":"waiting","runId":"run","runStartedAt":0,"pendingRequestIds":["request"],"pendingRequests":[{"id":"request","kind":kind,"question":"Choose one","options":["One","Two"]}],"queue":null,"terminalStatus":null,"personStopped":false,"stalled":false,"progressFingerprint":"p","progressSince":0})).unwrap();
    apply_host(
        &w.module,
        &format!("observe-request:{revision}"),
        ProjectWorkspaceIntent::RecordSessionExecution {
            scoped_observations: vec![],
            session_id: format!("chat:{page}"),
            expected_revision: revision,
            observation,
        },
    );
}

#[test]
fn notification_intents_are_claimed_once_only_while_their_turn_is_current() {
    let w = seeded_workspace();
    let page = "019d0000-0000-7000-8000-000000000091";
    create_work_page(&w, page);
    start_work_page(&w, page);
    let capture = |revision, kind| record_request(&w, page, revision, kind);
    let intents = || {
        let ProjectWorkspaceReadValue::InboxTurnNotifications { intents } =
            read_host(&w.module, ProjectWorkspaceRead::InboxTurnNotifications)
        else {
            panic!()
        };
        intents
    };
    capture(0, "question");
    capture(1, "question");
    let first = intents();
    assert_eq!(first.len(), 1);
    let claim = ProjectWorkspaceIntent::ClaimTurnNotification {
        page_id: page.into(),
        episode: first[0].episode.clone(),
    };
    apply_host(&w.module, "notify:claim", claim.clone());
    apply_host(&w.module, "notify:claim:retry", claim.clone());
    assert!(intents().is_empty());
    capture(2, "approval");
    let second = intents();
    assert_eq!(second.len(), 1);
    assert_ne!(second[0].episode, first[0].episode);
    assert_eq!(
        apply_host_error(&w.module, "notify:stale", claim),
        CoreErrorCode::Conflict
    );
}

#[test]
fn phones_hear_of_each_current_turn_whether_or_not_a_desktop_claimed_it() {
    use nodex_core_contracts::team::PhonePushAudience;
    let w = seeded_workspace();
    let page = "019d0000-0000-7000-8000-000000000092";
    create_work_page(&w, page);
    start_work_page(&w, page);
    let capture = |revision: i64, kind: &str| {
        let observation:SessionExecutionObservation=serde_json::from_value(serde_json::json!({"state":"waiting","runId":"run","runStartedAt":0,"pendingRequestIds":["request"],"pendingRequests":[{"id":"request","kind":kind,"question":"Choose one","options":["One","Two"]}],"queue":null,"terminalStatus":null,"personStopped":false,"stalled":false,"progressFingerprint":"p","progressSince":0})).unwrap();
        apply_host(
            &w.module,
            &format!("phone:observe:{revision}"),
            ProjectWorkspaceIntent::RecordSessionExecution {
                scoped_observations: vec![],
                session_id: format!("chat:{page}"),
                expected_revision: revision,
                observation,
            },
        );
    };
    let current = || {
        let ProjectWorkspaceReadValue::CurrentTurnNotifications { turns } =
            read_host(&w.module, ProjectWorkspaceRead::CurrentTurnNotifications)
        else {
            panic!()
        };
        turns
    };
    let owner = |episode: &str| {
        w.module
            .push_audience(
                None,
                &PhonePushAudience::TurnOwner {
                    page_id: page.into(),
                    episode: episode.into(),
                },
            )
            .unwrap()
    };
    assert!(current().is_empty());
    capture(0, "question");
    let first = current();
    assert_eq!(first.len(), 1);
    let turn = &first[0];
    assert_eq!(turn.member_id, local_member(&w));
    assert_eq!(
        turn.reason,
        Some(nodex_core_contracts::workspace::TurnReason::Question)
    );
    assert_eq!(
        turn.session_id.as_deref(),
        Some(format!("chat:{page}").as_str())
    );
    assert_eq!(owner(&turn.episode), Some(local_member(&w)));
    // A desktop showing it does not take it from the phone.
    apply_host(
        &w.module,
        "phone:claim",
        ProjectWorkspaceIntent::ClaimTurnNotification {
            page_id: page.into(),
            episode: turn.episode.clone(),
        },
    );
    assert_eq!(current(), first);
    // Once the Turn moves on, it concerns no one and is no longer listed.
    capture(1, "approval");
    let second = current();
    assert_eq!(second.len(), 1);
    assert_ne!(second[0].episode, turn.episode);
    assert_eq!(owner(&turn.episode), None);
}

#[test]
fn answers_refuse_questions_already_dispatched_to_a_chat() {
    let w = seeded_workspace();
    send(&w.module, "routed-question", "How should we test this?");
    grouped_request(
        &w.module,
        "request:answer",
        vec!["page:routed-question".into()],
    );
    admit_routing(&w.module, "nodex", "request:answer");
    dispatch(
        &w.module,
        "routed-question",
        &["page:routed-question"],
        ProjectWorkspaceInboxDispatchAction::NewChat {
            project_id: None,
            prompt: "Investigate the question".into(),
            agent: None,
            skills: vec![],
            additions: vec![],
        },
        Some("question-chat"),
    );
    assert_eq!(
        apply_host_error(
            &w.module,
            "answer:routed",
            agent_command(
                "nodex",
                ProjectWorkspaceIntent::AnswerInboxQuestion {
                    request_id: "request:answer".into(),
                    generation: 1,
                    question_page_id: "page:routed-question".into(),
                    page_id: "answer:routed".into(),
                    document_id: "answer:routed:doc".into(),
                    body: "An answer".into(),
                }
            )
        ),
        CoreErrorCode::Conflict
    );
    assert_eq!(count(&w, "SELECT count(*) FROM inbox_answers"), 0);
}

#[path = "inbox_remote_tests.rs"]
mod remote_tests;

#[path = "inbox_handback_tests.rs"]
mod handback_tests;

#[path = "inbox_batches_tests.rs"]
mod batches_tests;

fn tidy_item(module: &ProjectWorkspaceModule, page: &str) -> ProjectWorkspaceInboxItem {
    let ProjectWorkspaceReadValue::InboxMessage { item } = read_host(
        module,
        ProjectWorkspaceRead::InboxMessage {
            page_id: page.into(),
        },
    ) else {
        panic!("Missing {page}");
    };
    *item
}

#[test]
fn a_message_that_waits_to_be_asked_is_read_only_when_a_person_asks() {
    let w = seeded_workspace();
    let m = &w.module;
    let capture = |id: &str| ProjectWorkspaceIntent::SendInboxMessage {
        require_confirmation: false,
        suggest_on_request: true,
        agent: None,
        start: None,
        reply_to_page_id: None,
        expected_store_epoch: None,
        page_id: format!("page:{id}"),
        document_id: format!("document:{id}"),
        body: "What another window showed".into(),
        title: Some("Another window".into()),
        project_id: None,
    };
    apply_host(m, "capture", capture("private"));
    let read = || tidy_item(m, "page:private");
    assert!(read().suggest_on_request);
    assert_eq!(
        read().suggestion_state,
        ProjectWorkspaceInboxSuggestionState::None
    );
    let edited = read();
    apply_host(
        m,
        "edit",
        ProjectWorkspaceIntent::EditInboxMessage {
            page_id: edited.page_id,
            basis: edited.basis,
            original_body: edited.body,
            body: "What another window showed, and why it matters".into(),
        },
    );
    // Neither the automatic pass nor tidying the whole Inbox reads it, before or after an edit.
    super::prepare_stop_test_batch(m, "request:automatic");
    assert!(requests(m).is_empty());
    send(m, "ordinary", "An ordinary message");
    tidy(
        m,
        "tidy:all",
        ProjectWorkspaceInboxScope::Library,
        None,
        None,
    );
    assert_eq!(requests(m).len(), 1);
    assert_eq!(requests(m)[0].page_ids, ["page:ordinary"]);
    assert_eq!(
        read().suggestion_state,
        ProjectWorkspaceInboxSuggestionState::None
    );
    // Choosing it is asking.
    tidy(
        m,
        "tidy:chosen",
        ProjectWorkspaceInboxScope::Library,
        None,
        Some(&["page:private"]),
    );
    assert_eq!(
        read().suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Pending
    );
    grouped_request(m, "suggest:chosen", vec!["page:private".into()]);
    assert!(requests(m).iter().any(|request| {
        request.request_id == "suggest:chosen" && request.page_ids == ["page:private"]
    }));
    // An Agent's message reaches its person with advice; it cannot hold that back.
    runtime_session(m, "source", None);
    assert_eq!(
        apply_host_error(m, "agent", agent_command("source", capture("agent"))),
        CoreErrorCode::InvalidInput
    );
}

fn observe_tidy_chat(
    m: &ProjectWorkspaceModule,
    operation: &str,
    page: &str,
    revision: i64,
    observation: SessionExecutionObservation,
) {
    apply_host(
        m,
        operation,
        ProjectWorkspaceIntent::RecordSessionExecution {
            session_id: format!("chat:{page}"),
            expected_revision: revision,
            observation,
            scoped_observations: vec![],
        },
    );
}

fn tidy(
    module: &ProjectWorkspaceModule,
    id: &str,
    scope: ProjectWorkspaceInboxScope,
    instruction: Option<&str>,
    pages: Option<&[&str]>,
) -> nodex_core_contracts::inbox::InboxTidyResult {
    module
        .apply(
            &host(),
            request(
                id,
                ProjectWorkspaceIntent::RequestInboxTidy {
                    request_id: id.into(),
                    scope,
                    instruction: instruction.map(str::to_owned),
                    page_ids: pages
                        .map(|pages| pages.iter().map(|page| (*page).to_owned()).collect()),
                },
            ),
        )
        .expect("request tidy")
        .committed
        .value
        .inbox_tidy
        .expect("tidy result")
}

fn tidy_settlement(
    request: &nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionRequest,
    actions: &[Option<nodex_core_contracts::inbox::InboxTurnAdviceAction>],
) -> ProjectWorkspaceIntent {
    use nodex_core_contracts::inbox::InboxSettledTurnAdvice;
    ProjectWorkspaceIntent::SettleInboxSuggestion {
        batches: vec![],
        decision_session_id: None,
        automatic_dispatch: true,
        request_id: request.request_id.clone(),
        generation: request.generation,
        titles: vec![],
        suggestions: request
            .page_ids
            .iter()
            .map(|page| ProjectWorkspaceInboxSuggestedDispatch {
                proposal_id: format!("proposal:{}:{page}", request.request_id),
                page_ids: vec![page.clone()],
                explicit_request: false,
                action: ProjectWorkspaceInboxDispatchAction::MarkDone,
                entry_kind: None,
                summary: "Finish this report".into(),
                rationale: Some("The report needs no follow-up.".into()),
            })
            .collect(),
        turn_advice: request
            .turns
            .iter()
            .zip(actions)
            .map(|(basis, action)| InboxSettledTurnAdvice {
                advice_id: format!("advice:{}:{}", request.request_id, basis.page_id),
                page_id: basis.page_id.clone(),
                episode: basis.episode.clone(),
                action: action.clone(),
                summary: "Review the changes".into(),
                rationale: Some("The changes match the work requested.".into()),
            })
            .collect(),
        produced_by: Some("Routing agent".into()),
        error: None,
    }
}

const TIDY_REVIEW_PAGE: &str = "019d0000-0000-7000-8000-000000000091";
const TIDY_SECOND_PAGE: &str = "019d0000-0000-7000-8000-000000000093";

fn tidy_review_page(w: &TestWorkspace, page: &str) {
    create_work_page(w, page);
    start_work_page(w, page);
    set_status_by_hand(w, page, "review");
}

#[test]
fn tidy_partitions_mixed_rows_by_scope_and_caps_rows_and_images() {
    use nodex_core_contracts::workspace::SessionExecutionRequestKind;
    let w = seeded_workspace();
    let m = &w.module;
    for index in 0..21 {
        crate::workspace::test_support::create_library_image(&w, &format!("budget-{index}"));
    }
    send(m, "pictures:first", &super::inbox_picture_body(0..12));
    send(m, "pictures:second", &super::inbox_picture_body(12..21));
    tidy_review_page(&w, TIDY_REVIEW_PAGE);
    for n in 0..16 {
        send_to(m, &format!("report-{n:02}"), "A report", Some(PROJECT));
    }
    create_work_page(&w, TIDY_SECOND_PAGE);
    start_work_page(&w, TIDY_SECOND_PAGE);
    let mut approval = chat_execution("waiting", "approval-run", Some("May I proceed?"), false);
    approval.pending_requests[0].kind = SessionExecutionRequestKind::Approval;
    observe_tidy_chat(m, "observe-approval", TIDY_SECOND_PAGE, 0, approval);
    assert_eq!(
        tidy_item(m, TIDY_SECOND_PAGE).turn.unwrap().turn.reason,
        Some(nodex_core_contracts::workspace::TurnReason::Approval)
    );
    send(m, "snoozed", "Waiting until later");
    apply_host(
        m,
        "snooze-intake",
        ProjectWorkspaceIntent::SetInboxSnooze {
            page_ids: vec!["page:snoozed".into()],
            until: "2099-01-01T00:00:00Z".into(),
        },
    );
    let result = tidy(
        m,
        "whole",
        ProjectWorkspaceInboxScope::All,
        Some("Finish the reports."),
        None,
    );
    assert_eq!(
        result.request_ids,
        ["whole:1", "whole:2", "whole:3", "whole:4"]
    );
    assert_eq!(result.page_ids.len(), 19);
    assert!(result.page_ids.iter().any(|page| page == TIDY_REVIEW_PAGE));
    assert!(
        !result
            .page_ids
            .iter()
            .any(|page| page == TIDY_SECOND_PAGE || page == "page:snoozed")
    );
    let picked_up = requests(m);
    assert_eq!(picked_up.len(), 4);
    let mixed = picked_up
        .iter()
        .find(|req| !req.turns.is_empty())
        .expect("Turn batch");
    assert!(!mixed.page_ids.is_empty());
    for req in picked_up {
        assert_eq!(
            req.mode,
            nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionMode::Tidy
        );
        assert_eq!(req.instruction.as_deref(), Some("Finish the reports."));
        assert!(req.page_ids.len() + req.turns.len() <= 16);
        assert!(
            req.context
                .entries
                .iter()
                .map(|entry| entry.images.len())
                .sum::<usize>()
                <= 20
        );
        assert!(
            req.context
                .entries
                .iter()
                .all(|entry| entry.scope == req.context.scope)
        );
        assert!(
            req.context
                .turns
                .iter()
                .all(|turn| turn.scope == req.context.scope)
        );
    }
    for (operation, page) in [
        ("stop-turn", TIDY_REVIEW_PAGE),
        ("stop-intake", "page:pictures:first"),
    ] {
        let before = requests(m);
        let request = before
            .iter()
            .find(|req| {
                req.turns.iter().any(|turn| turn.page_id == page)
                    || req.page_ids.iter().any(|id| id == page)
            })
            .unwrap();
        stop_suggestion(m, operation, page);
        assert!(
            !requests(m)
                .iter()
                .any(|req| req.request_id == request.request_id)
        );
    }
}

#[test]
fn tidy_settlement_is_episode_bound_and_snooze_keeps_advice() {
    use ProjectWorkspaceInboxSuggestionState::{Failed, Pending, Settled};
    use nodex_core_contracts::inbox::InboxTurnAdviceAction::*;
    let w = seeded_workspace();
    let m = &w.module;
    for page in [TIDY_REVIEW_PAGE, TIDY_SECOND_PAGE] {
        tidy_review_page(&w, page);
    }
    send_to(m, "report", "The report is complete", Some(PROJECT));
    let result = tidy(m, "first-tidy", project_scope(), None, None);
    assert_eq!(result.page_ids.len(), 3);
    assert!(
        tidy(m, "skip-running", project_scope(), None, None)
            .page_ids
            .is_empty()
    );
    let req = requests(m).remove(0);
    let projected = tidy_item(m, TIDY_REVIEW_PAGE);
    let frozen = req
        .context
        .turns
        .iter()
        .find(|turn| turn.page_id == TIDY_REVIEW_PAGE)
        .unwrap();
    assert_eq!(frozen.title, projected.title);
    assert_eq!(frozen.body, projected.body);
    assert_eq!(frozen.page_status, projected.page_status);
    assert_eq!(
        frozen.active_chat,
        projected.turn.as_ref().unwrap().active_chat
    );
    assert_eq!(projected.suggestion_state, Pending);
    assert_eq!(
        apply_host_error(m, "no-turns", tidy_settlement(&req, &[])),
        CoreErrorCode::InvalidInput
    );
    assert_eq!(
        apply_host_error(
            m,
            "bad-action",
            tidy_settlement(&req, &[Some(Start), Some(Start)])
        ),
        CoreErrorCode::InvalidInput
    );
    assert!(tidy_item(m, "page:report").proposal.is_none());

    observe(&w, TIDY_SECOND_PAGE, 0, SessionExecutionState::Working);
    let actions = req
        .turns
        .iter()
        .map(|turn| {
            Some(if turn.page_id == TIDY_REVIEW_PAGE {
                Accept
            } else {
                Start
            })
        })
        .collect::<Vec<_>>();
    apply_host(m, "settle-tidy", tidy_settlement(&req, &actions));
    assert!(tidy_item(m, "page:report").proposal.is_some());
    let projected = tidy_item(m, TIDY_REVIEW_PAGE);
    assert_eq!(projected.suggestion_state, Settled);
    let advice = projected.turn.unwrap().advice.unwrap();
    assert_eq!(advice.action, Some(Accept));
    assert!(advice.decision_session_id.is_some());
    observe(&w, TIDY_SECOND_PAGE, 1, SessionExecutionState::Idle);
    assert!(
        tidy_item(m, TIDY_SECOND_PAGE)
            .turn
            .unwrap()
            .advice
            .is_none()
    );
    assert_eq!(
        tidy(m, "skip-current", project_scope(), None, None).page_ids,
        [TIDY_SECOND_PAGE]
    );

    apply_host(
        m,
        "snooze-review",
        ProjectWorkspaceIntent::SetInboxSnooze {
            page_ids: vec![TIDY_REVIEW_PAGE.into()],
            until: "2099-01-01T00:00:00Z".into(),
        },
    );
    assert!(
        tidy(
            m,
            "skip-snooze",
            project_scope(),
            Some("Look again"),
            Some(&[TIDY_REVIEW_PAGE])
        )
        .page_ids
        .is_empty()
    );
    apply_host(
        m,
        "wake-review",
        ProjectWorkspaceIntent::WakeInboxEntries {
            page_ids: vec![TIDY_REVIEW_PAGE.into()],
        },
    );
    assert_eq!(
        tidy_item(m, TIDY_REVIEW_PAGE).turn.unwrap().advice.as_ref(),
        Some(&advice)
    );
    let refreshed = tidy(
        m,
        "explicit-refresh",
        project_scope(),
        None,
        Some(&[TIDY_REVIEW_PAGE, "page:unavailable"]),
    );
    assert_eq!(refreshed.page_ids, [TIDY_REVIEW_PAGE]);
    assert_eq!(tidy_item(m, TIDY_REVIEW_PAGE).suggestion_state, Pending);
    let replacement = tidy(
        m,
        "replacement",
        project_scope(),
        Some("Read again"),
        Some(&[TIDY_REVIEW_PAGE]),
    );
    let live = requests(m);
    assert!(
        !live
            .iter()
            .any(|req| req.request_id == refreshed.request_ids[0])
    );
    let req = live
        .iter()
        .find(|req| req.request_id == replacement.request_ids[0])
        .unwrap();
    apply_host(
        m,
        "failed-review",
        keep_request(req, Some("Routing failed.")),
    );
    let failed = tidy_item(m, TIDY_REVIEW_PAGE);
    assert_eq!(failed.suggestion_state, Failed);
    assert_eq!(failed.suggestion_error.as_deref(), Some("Routing failed."));
    assert_eq!(failed.turn.unwrap().advice.as_ref(), Some(&advice));
    tidy(
        m,
        "stopped",
        project_scope(),
        None,
        Some(&[TIDY_REVIEW_PAGE]),
    );
    stop_suggestion(m, "stop-review", TIDY_REVIEW_PAGE);
    let stopped = tidy_item(m, TIDY_REVIEW_PAGE);
    assert_eq!(stopped.suggestion_state, Settled);
    assert_eq!(stopped.turn.unwrap().advice.as_ref(), Some(&advice));
    observe(&w, TIDY_REVIEW_PAGE, 0, SessionExecutionState::Working);
    observe(&w, TIDY_REVIEW_PAGE, 1, SessionExecutionState::Idle);
    assert!(
        tidy_item(m, TIDY_REVIEW_PAGE)
            .turn
            .unwrap()
            .advice
            .is_none()
    );
}

#[test]
fn tidy_acceptance_checks_the_advice_action_and_episode_and_records_the_decision() {
    use nodex_core_contracts::inbox::InboxTurnAdviceAction::*;
    let w = seeded_workspace();
    let m = &w.module;
    tidy_review_page(&w, TIDY_REVIEW_PAGE);
    tidy(m, "accept-review", project_scope(), None, None);
    let req = requests(m).remove(0);
    apply_host(m, "settle-review", tidy_settlement(&req, &[Some(Accept)]));
    let advice = tidy_item(m, TIDY_REVIEW_PAGE).turn.unwrap().advice.unwrap();
    let accept = |episode: &str, id: &str| ProjectWorkspaceIntent::AcceptPageWork {
        page_id: TIDY_REVIEW_PAGE.into(),
        expected_turn_episode: Some(episode.into()),
        advice_id: Some(id.into()),
    };
    for (operation, episode, id) in [
        ("stale-accept", "stale", advice.advice_id.as_str()),
        ("replaced-accept", advice.episode.as_str(), "old-advice"),
    ] {
        assert!(
            m.apply(&host(), request(operation, accept(episode, id)))
                .is_err()
        );
    }
    assert!(
        m.apply(
            &host(),
            request(
                "wrong-action",
                ProjectWorkspaceIntent::ReplyToPageTurn {
                    page_id: TIDY_REVIEW_PAGE.into(),
                    episode: advice.episode.clone(),
                    body: "Looks good".into(),
                    dispatch: Some(nodex_core_contracts::inbox::InboxReplyDispatch::Send),
                    advice_id: Some(advice.advice_id.clone()),
                    confirmed_by: None,
                }
            )
        )
        .is_err()
    );
    apply_host(
        m,
        "accept-advice",
        accept(&advice.episode, &advice.advice_id),
    );
    assert_eq!(status_of(&w, TIDY_REVIEW_PAGE).as_deref(), Some("done"));
    let fact = crate::workspace::test_support::activity_rows(m)
        .into_iter()
        .find(|row| row.evidence["advice_id"] == advice.advice_id)
        .unwrap();
    assert_eq!(fact.description, format!("Accepted “{TIDY_REVIEW_PAGE}”"));
    assert!(matches!(
        fact.actor,
        nodex_core_contracts::Actor::Member { .. }
    ));
    assert_eq!(fact.reason, advice.rationale);
    assert_eq!(
        fact.evidence["decision_session_id"],
        advice.decision_session_id.unwrap()
    );
    assert!(!activity_decisions(m).iter().any(|row| row.id == fact.id));
}

/// Nodex advises settling only a chat that stopped, and confirming that advice settles the chat
/// as the row's own Settle chat does, recording the advice it confirmed.
#[test]
fn settle_advice_is_for_a_chat_that_stopped_and_confirming_it_settles_the_chat() {
    use nodex_core_contracts::inbox::InboxTurnAdviceAction::Settle;
    use nodex_core_contracts::workspace::TurnReason;
    const QUESTION_PAGE: &str = "019d0000-0000-7000-8000-000000000095";
    let w = seeded_workspace();
    let m = &w.module;
    tidy_review_page(&w, TIDY_REVIEW_PAGE);
    for page in [TIDY_SECOND_PAGE, QUESTION_PAGE] {
        create_work_page(&w, page);
        start_work_page(&w, page);
    }
    let finished = super::chat_execution("idle", "run", None, true);
    observe_tidy_chat(m, "observe-reply", TIDY_SECOND_PAGE, 0, finished);
    let asking = super::chat_execution("waiting", "ask", Some("Which option?"), false);
    observe_tidy_chat(m, "observe-question", QUESTION_PAGE, 0, asking);
    let reason = |page| tidy_item(m, page).turn.unwrap().turn.reason;
    assert_eq!(reason(TIDY_SECOND_PAGE), Some(TurnReason::Reply));
    assert_eq!(reason(QUESTION_PAGE), Some(TurnReason::Question));

    tidy(m, "settle-tidy", project_scope(), None, None);
    let req = requests(m).remove(0);
    assert_eq!(req.turns.len(), 3);
    let settle_only = |page: &str| {
        req.turns
            .iter()
            .map(|turn| (turn.page_id == page).then_some(Settle))
            .collect::<Vec<_>>()
    };
    // A review or a question asks for its own decision; settling the chat answers neither.
    for (operation, page) in [
        ("settle-review", TIDY_REVIEW_PAGE),
        ("settle-question", QUESTION_PAGE),
    ] {
        assert_eq!(
            apply_host_error(m, operation, tidy_settlement(&req, &settle_only(page))),
            CoreErrorCode::InvalidInput
        );
    }
    apply_host(
        m,
        "advise-settle",
        tidy_settlement(&req, &settle_only(TIDY_SECOND_PAGE)),
    );
    let advice = tidy_item(m, TIDY_SECOND_PAGE).turn.unwrap().advice.unwrap();
    assert_eq!(advice.action, Some(Settle));

    let settle = |operation: &str, advice_id: &str| {
        m.apply(
            &host(),
            request(
                operation,
                ProjectWorkspaceIntent::SettleInboxTurn {
                    page_id: TIDY_SECOND_PAGE.into(),
                    episode: advice.episode.clone(),
                    advice_id: Some(advice_id.into()),
                },
            ),
        )
    };
    assert!(settle("replaced-settle", "old-advice").is_err());
    settle("confirm-settle", &advice.advice_id).expect("confirm the advised settlement");
    assert!(
        !mixed(&w, project_scope(), None, 50)
            .items
            .iter()
            .any(|item| item.page_id == TIDY_SECOND_PAGE),
        "the Turn rests with its settled chat"
    );
    let fact = crate::workspace::test_support::activity_rows(m)
        .into_iter()
        .find(|row| row.evidence["advice_id"] == advice.advice_id)
        .unwrap();
    assert_eq!(fact.evidence["action"], "settle");
    assert!(fact.description.starts_with("Settled “"));
    assert!(matches!(
        fact.subject,
        Some(nodex_core_contracts::sources::ActivitySubject::Chat { ref session_id, .. })
            if *session_id == format!("chat:{TIDY_SECOND_PAGE}")
    ));
    assert_eq!(fact.reason, advice.rationale);
    assert_eq!(
        fact.evidence["decision_session_id"],
        advice.decision_session_id.unwrap()
    );
}

fn activity_decisions(
    m: &ProjectWorkspaceModule,
) -> Vec<nodex_core_contracts::sources::ActivityRow> {
    let ProjectWorkspaceReadValue::ActivityWindow { rows } = read_host(
        m,
        ProjectWorkspaceRead::ActivityWindow {
            scope: ProjectWorkspaceInboxScope::All,
            filter: nodex_core_contracts::sources::ActivityFilter::Decisions,
            window: CollectionWindowRequest {
                after: None,
                first: Some(100),
            },
        },
    ) else {
        panic!("decisions")
    };
    rows.items
}

fn due_turn_advice(
    m: &ProjectWorkspaceModule,
) -> Vec<nodex_core_contracts::inbox::InboxDueTurnAdvice> {
    let ProjectWorkspaceReadValue::InboxAutomaticDispatches { turn_advice, .. } = read_host(
        m,
        ProjectWorkspaceRead::InboxAutomaticDispatches { limit: 16 },
    ) else {
        panic!("due advice")
    };
    turn_advice
}

#[test]
fn automatic_replies_look_up_the_active_chat_even_with_single_chat_statistics() {
    let w = seeded_workspace();
    runtime_session(&w.module, "chat:early", None);
    let plan = w
        .kernel
        .writer()
        .call(|connection| {
            // A Profile may grow for days after SQLite first samples its chat catalog.
            connection.execute_batch("ANALYZE project_sessions")?;
            let sql = crate::workspace::inbox::turn_advice::due_replies_sql();
            let mut query = connection.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
            let steps = query
                .query_map(
                    rusqlite::named_params! {
                        ":library": "library-1", ":now": "2026-01-01T00:00:00Z", ":limit": 16
                    },
                    |row| row.get::<_, String>(3),
                )?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(steps)
        })
        .expect("automatic reply query plan");
    assert!(
        plan.iter()
            .any(|step| step.starts_with("SEARCH session ") && step.contains("(id=?)")),
        "{plan:?}"
    );
}

#[test]
fn nodex_answers_only_a_current_unsnoozed_reply_with_explicit_consent() {
    use nodex_core_contracts::inbox::{
        InboxAutoHandle, InboxQuestionResponse, InboxReplyDispatch, InboxTurnAdviceAction::Reply,
    };
    let w = seeded_workspace();
    let m = &w.module;
    tidy_review_page(&w, TIDY_REVIEW_PAGE);
    create_work_page(&w, TIDY_SECOND_PAGE);
    start_work_page(&w, TIDY_SECOND_PAGE);
    let mut question = chat_execution("waiting", "ask", Some("Which option?"), false);
    question.pending_requests[0].options = vec!["Green".into(), "Blue".into()];
    observe_tidy_chat(m, "observe-question", TIDY_SECOND_PAGE, 0, question);
    tidy(m, "answer-tidy", project_scope(), None, None);
    let req = requests(m).remove(0);
    assert_eq!(req.turns.len(), 2);
    let actions = vec![
        Some(Reply {
            body: "Green".into()
        });
        2
    ];
    apply_host(m, "settle-answer", tidy_settlement(&req, &actions));
    let advice = tidy_item(m, TIDY_SECOND_PAGE).turn.unwrap().advice.unwrap();
    let answer =
        |body: &str, answer: &str, automatic: bool| ProjectWorkspaceIntent::ReplyToPageTurn {
            page_id: TIDY_SECOND_PAGE.into(),
            episode: advice.episode.clone(),
            body: body.into(),
            advice_id: Some(advice.advice_id.clone()),
            confirmed_by: automatic.then_some(InboxConfirmedBy::Nodex),
            dispatch: Some(InboxReplyDispatch::Answer {
                response: InboxQuestionResponse {
                    request_id: "question:ask".into(),
                    run_id: Some("ask".into()),
                    question_id: "choice".into(),
                    answer: answer.into(),
                },
            }),
        };
    let consent = |values| ProjectWorkspaceIntent::SetInboxRoutingConsent {
        auto_handle: values,
    };
    assert!(due_turn_advice(m).is_empty());
    assert!(
        m.apply(
            &host(),
            request("no-consent", answer("Green", "Green", true))
        )
        .is_err()
    );
    apply_host(
        m,
        "consent-answer",
        consent(vec![
            InboxAutoHandle::AnswerChats,
            InboxAutoHandle::AnswerChats,
        ]),
    );
    assert_eq!(
        due_turn_advice(m)
            .iter()
            .map(|due| due.page_id.as_str())
            .collect::<Vec<_>>(),
        [TIDY_SECOND_PAGE]
    );
    assert!(
        m.apply(
            &host(),
            request("changed-body", answer("Blue", "Blue", true))
        )
        .is_err()
    );
    assert!(
        m.apply(
            &host(),
            request("changed-answer", answer("Green", "Blue", true))
        )
        .is_err()
    );
    runtime_session(m, "helper", None);
    assert_eq!(
        m.apply(
            &host(),
            request(
                "agent-cannot-claim-nodex",
                agent_command("helper", answer("Green", "Green", true))
            )
        )
        .unwrap_err()
        .code,
        CoreErrorCode::Unauthorized
    );
    apply_host(
        m,
        "snooze-answer",
        ProjectWorkspaceIntent::SetInboxSnooze {
            page_ids: vec![TIDY_SECOND_PAGE.into()],
            until: "2099-01-01T00:00:00Z".into(),
        },
    );
    assert!(due_turn_advice(m).is_empty());
    assert!(
        m.apply(
            &host(),
            request("snoozed-answer", answer("Green", "Green", true))
        )
        .is_err()
    );
    apply_host(
        m,
        "wake-answer",
        ProjectWorkspaceIntent::WakeInboxEntries {
            page_ids: vec![TIDY_SECOND_PAGE.into()],
        },
    );
    apply_host(m, "revoke-answer", consent(vec![]));
    assert!(
        m.apply(&host(), request("revoked", answer("Green", "Green", true)))
            .is_err()
    );
    apply_host(
        m,
        "restore-answer",
        consent(vec![InboxAutoHandle::AnswerChats]),
    );
    apply_host(m, "automatic-answer", answer("Green", "Green", true));
    apply_host(m, "automatic-answer", answer("Green", "Green", true));
    assert!(due_turn_advice(m).is_empty());
    let rows = activity_decisions(m);
    let fact = rows
        .iter()
        .find(|row| row.evidence["advice_id"] == advice.advice_id)
        .unwrap();
    assert!(fact.description.starts_with("Answered “"));
    assert!(matches!(
        fact.actor,
        nodex_core_contracts::Actor::Service {
            kind: nodex_core_contracts::ServiceKind::InboxRouting
        }
    ));
    assert_eq!(fact.reason, advice.rationale);
    assert_eq!(
        fact.evidence["decision_session_id"],
        advice.decision_session_id.unwrap()
    );

    // A person or their Agent can edit an advised reply even when Nodex could not send it.
    let review = tidy_item(m, TIDY_REVIEW_PAGE).turn.unwrap().advice.unwrap();
    apply_host(
        m,
        "custom-reply",
        agent_command(
            "helper",
            ProjectWorkspaceIntent::ReplyToPageTurn {
                page_id: TIDY_REVIEW_PAGE.into(),
                episode: review.episode,
                advice_id: Some(review.advice_id.clone()),
                confirmed_by: None,
                body: "Please add a regression test.".into(),
                dispatch: Some(InboxReplyDispatch::Send),
            },
        ),
    );
    let fact = activity_decisions(m)
        .into_iter()
        .find(|row| row.evidence["advice_id"] == review.advice_id)
        .unwrap();
    assert!(fact.description.starts_with("Replied to “"));
    assert!(
        matches!(fact.actor,nodex_core_contracts::Actor::Agent { session_id,.. } if session_id == "helper")
    );
}

fn auto_proposals(
    m: &ProjectWorkspaceModule,
) -> Vec<nodex_core_contracts::inbox::ProjectWorkspaceInboxProposal> {
    let ProjectWorkspaceReadValue::InboxAutomaticDispatches { proposals, .. } = read_host(
        m,
        ProjectWorkspaceRead::InboxAutomaticDispatches { limit: 16 },
    ) else {
        panic!("due proposals")
    };
    proposals
}

#[test]
fn mark_done_can_be_confirmed_or_dispatched_manually_and_undone() {
    use ProjectWorkspaceInboxDispatchAction::MarkDone;
    let w = seeded_workspace();
    let m = &w.module;
    send(m, "done-proposal", "An FYI");
    let initial = tidy_item(m, "page:done-proposal");
    let result = tidy(
        m,
        "done-advice",
        ProjectWorkspaceInboxScope::Library,
        None,
        None,
    );
    assert_eq!(result.page_ids, ["page:done-proposal"]);
    let req = requests(m).remove(0);
    apply_host(m, "settle-done", tidy_settlement(&req, &[]));
    let prop = tidy_item(m, "page:done-proposal").proposal.unwrap();
    let confirm = ProjectWorkspaceIntent::ConfirmInboxDispatch {
        skill_invocations: vec![],
        confirmed_by: InboxConfirmedBy::User,
        expected_store_epoch: "epoch-1".into(),
        proposal_id: prop.proposal_id.clone(),
        expected_revision: prop.revision,
        action: None,
        session_id: None,
        basis: vec![initial.basis],
        execution_selection: None,
    };
    send(m, "done-direct", "Another FYI");
    let manual = ProjectWorkspaceIntent::DispatchInboxEntries {
        expected_store_epoch: "epoch-1".into(),
        proposal_id: "manual-done".into(),
        page_ids: vec!["page:done-direct".into()],
        action: MarkDone,
        session_id: None,
        basis: vec![tidy_item(m, "page:done-direct").basis],
        execution_selection: None,
    };
    for (operation, page, intent) in [
        ("confirm-done", "page:done-proposal", confirm),
        ("dispatch-done", "page:done-direct", manual),
    ] {
        let committed = m
            .apply(&host(), request(operation, intent))
            .unwrap()
            .committed
            .value;
        let token = committed.inbox_undo_token.expect("reversible");
        assert_eq!(status_of(&w, page).as_deref(), Some("done"));
        let current = tidy_item(m, page).proposal.unwrap();
        assert_eq!(current.action, MarkDone);
        assert_eq!(current.state, ProjectWorkspaceInboxProposalState::Completed);
        let facts = crate::workspace::test_support::activity_rows(m);
        let fact = facts
            .iter()
            .find(|row| row.evidence["proposal_id"] == current.proposal_id)
            .unwrap();
        assert_eq!(fact.evidence["disposition"], "done");
        apply_host(
            m,
            &format!("undo-{operation}"),
            ProjectWorkspaceIntent::UndoInboxDecision { undo_token: token },
        );
        assert_eq!(status_of(&w, page).as_deref(), Some("triage"));
    }
    assert_eq!(
        tidy_item(m, "page:done-proposal").proposal.unwrap().state,
        ProjectWorkspaceInboxProposalState::Open
    );
}

#[test]
fn automatic_filing_requires_file_consent_and_rechecks_it_before_confirming() {
    use nodex_core_contracts::inbox::InboxAutoHandle;
    let w = seeded_workspace();
    let m = &w.module;
    let consent = |values| ProjectWorkspaceIntent::SetInboxRoutingConsent {
        auto_handle: values,
    };
    let read_consent = || {
        let ProjectWorkspaceReadValue::InboxRoutingConsent { auto_handle } =
            read_host(m, ProjectWorkspaceRead::InboxRoutingConsent)
        else {
            panic!("consent")
        };
        auto_handle
    };
    assert!(read_consent().is_empty());
    apply_host(
        m,
        "start-only",
        consent(vec![InboxAutoHandle::StartMyRequests]),
    );
    send(m, "manual-report", "An FYI");
    tidy(
        m,
        "manual-advice",
        ProjectWorkspaceInboxScope::Library,
        None,
        None,
    );
    apply_host(
        m,
        "settle-manual",
        tidy_settlement(&requests(m).remove(0), &[]),
    );
    assert!(auto_proposals(m).is_empty());

    apply_host(
        m,
        "file-only",
        consent(vec![
            InboxAutoHandle::FileMessages,
            InboxAutoHandle::FileMessages,
        ]),
    );
    assert_eq!(read_consent(), [InboxAutoHandle::FileMessages]);
    runtime_session(m, "source", None);
    apply_host(
        m,
        "agent-report",
        agent_command(
            "source",
            ProjectWorkspaceIntent::SendInboxMessage {
                require_confirmation: false,
                suggest_on_request: false,
                page_id: "page:agent-report".into(),
                document_id: "document:agent-report".into(),
                body: "A completed report.".into(),
                title: None,
                project_id: None,
                reply_to_page_id: None,
                agent: None,
                start: None,
                expected_store_epoch: None,
            },
        ),
    );
    tidy(
        m,
        "agent-advice",
        ProjectWorkspaceInboxScope::Library,
        None,
        Some(&["page:agent-report"]),
    );
    apply_host(
        m,
        "settle-file",
        tidy_settlement(&requests(m).remove(0), &[]),
    );
    let mut due = auto_proposals(m);
    assert_eq!(due.len(), 1);
    let prop = due.remove(0);
    let confirm = || ProjectWorkspaceIntent::ConfirmInboxDispatch {
        skill_invocations: vec![],
        confirmed_by: InboxConfirmedBy::Nodex,
        expected_store_epoch: "epoch-1".into(),
        proposal_id: prop.proposal_id.clone(),
        expected_revision: prop.revision,
        action: None,
        session_id: None,
        basis: vec![tidy_item(m, "page:agent-report").basis],
        execution_selection: None,
    };
    apply_host(m, "revoke-file", consent(vec![]));
    assert!(auto_proposals(m).is_empty());
    assert!(
        m.apply(&host(), request("revoked-file", confirm()))
            .is_err()
    );
    apply_host(
        m,
        "restore-file",
        consent(vec![InboxAutoHandle::FileMessages]),
    );
    apply_host(m, "automatic-file", confirm());
    assert_eq!(status_of(&w, "page:agent-report").as_deref(), Some("done"));
    let fact = activity_decisions(m)
        .into_iter()
        .find(|row| row.evidence["proposal_id"] == prop.proposal_id)
        .unwrap();
    assert_eq!(fact.evidence["confirmed_by"], "nodex");
    assert_eq!(
        fact.reason.as_deref(),
        Some("The report needs no follow-up.")
    );
}

#[test]
fn automatic_follow_ups_require_one_source_and_strip_extras() {
    use ProjectWorkspaceInboxDispatchAction::{ForkChat, SendToChat};
    use nodex_core_contracts::inbox::InboxAutoHandle;
    let w = seeded_workspace();
    let m = &w.module;
    for chat in ["source", "elsewhere"] {
        runtime_session(m, chat, None);
    }
    apply_host(
        m,
        "consent-follow-up",
        ProjectWorkspaceIntent::SetInboxRoutingConsent {
            auto_handle: vec![InboxAutoHandle::ReturnFollowUps],
        },
    );
    for (id, source) in [
        ("fork", "source"),
        ("return", "source"),
        ("wrong", "elsewhere"),
    ] {
        apply_host(
            m,
            &format!("capture-{id}"),
            agent_command(
                source,
                ProjectWorkspaceIntent::SendInboxMessage {
                    require_confirmation: false,
                    suggest_on_request: false,
                    page_id: format!("page:{id}"),
                    document_id: format!("document:{id}"),
                    body: "Follow-up.".into(),
                    title: None,
                    project_id: None,
                    reply_to_page_id: None,
                    agent: None,
                    start: None,
                    expected_store_epoch: None,
                },
            ),
        );
    }
    send(m, "user-follow-up", "Follow-up.");
    tidy(
        m,
        "route-follow-ups",
        ProjectWorkspaceInboxScope::Library,
        None,
        Some(&[
            "page:fork",
            "page:return",
            "page:wrong",
            "page:user-follow-up",
        ]),
    );
    let req = requests(m).remove(0);
    let mut settle = tidy_settlement(&req, &[]);
    let ProjectWorkspaceIntent::SettleInboxSuggestion { suggestions, .. } = &mut settle else {
        unreachable!()
    };
    for suggestion in suggestions {
        let prompt = "Check the follow-up.".into();
        let additions = vec!["Optional reference".into()];
        suggestion.action = if suggestion.page_ids == ["page:fork"] {
            ForkChat {
                session_id: "source".into(),
                new_worktree: None,
                prompt,
                skills: vec![],
                additions,
            }
        } else {
            SendToChat {
                session_id: "source".into(),
                prompt,
                skills: vec![],
                additions,
            }
        };
    }
    apply_host(m, "settle-follow-ups", settle);
    let mut due = auto_proposals(m);
    assert_eq!(due.len(), 2);
    due.sort_by(|a, b| a.page_ids.cmp(&b.page_ids));
    assert_eq!(
        due.iter()
            .flat_map(|proposal| proposal.page_ids.iter().map(String::as_str))
            .collect::<Vec<_>>(),
        ["page:fork", "page:return"]
    );
    let fork = due.remove(0);
    let confirm = |action| ProjectWorkspaceIntent::ConfirmInboxDispatch {
        skill_invocations: vec![],
        confirmed_by: InboxConfirmedBy::Nodex,
        expected_store_epoch: "epoch-1".into(),
        proposal_id: fork.proposal_id.clone(),
        expected_revision: fork.revision,
        action: Some(action),
        session_id: Some("forked".into()),
        basis: vec![tidy_item(m, "page:fork").basis],
        execution_selection: None,
    };
    assert!(
        m.apply(
            &host(),
            request("unsafe-fork", confirm(fork.action.clone()))
        )
        .is_err()
    );
    let mut expected = fork.action;
    let ForkChat { additions, .. } = &mut expected else {
        panic!("fork advice")
    };
    additions.clear();
    apply_host(m, "automatic-fork", confirm(expected));
    let outbox = outbox(m);
    assert_eq!(outbox.len(), 1);
    assert!(
        !outbox[0]
            .final_text
            .as_ref()
            .unwrap()
            .contains("Optional reference")
    );
}
