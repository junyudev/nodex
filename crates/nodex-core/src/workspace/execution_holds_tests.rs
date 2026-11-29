use super::test_support::*;
use nodex_core_contracts::{AdapterKind, CoreErrorCode, workspace::*};
const PAGE: &str = "019d0000-0000-7000-8000-000000000091";
fn setup() -> TestWorkspace {
    let w = seeded_workspace();
    create_project(&w.module, "project", "project:work");
    apply(
        &w.module,
        "page",
        ProjectWorkspaceIntent::CreatePageFor {
            target: ProjectWorkspacePageCreationTarget::Project {
                project_id: "project:work".into(),
            },
            page_id: PAGE.into(),
            document_id: "019d0000-0000-7000-8000-000000000092".into(),
            title: "Work".into(),
        },
    );
    w
}
fn holds(w: &TestWorkspace) -> Vec<ExecutionHold> {
    match read(
        &w.module,
        ProjectWorkspaceRead::EffectiveExecutionHold {
            target: ExecutionHoldTarget::Page {
                page_id: PAGE.into(),
            },
        },
    ) {
        ProjectWorkspaceReadValue::EffectiveExecutionHold { holds } => holds,
        _ => panic!("hold read"),
    }
}
#[test]
fn hold_union_replays_and_clearing_child_preserves_parent() {
    let w = setup();
    let page = ExecutionHoldScope::Page {
        page_id: PAGE.into(),
    };
    let project = ExecutionHoldScope::Project {
        project_id: "project:work".into(),
    };
    let first = w
        .module
        .apply(
            &context(),
            request(
                "pause-page",
                ProjectWorkspaceIntent::PauseWork {
                    scope: page.clone(),
                },
            ),
        )
        .unwrap();
    let original = holds(&w);
    assert_eq!(original.len(), 1);
    let retry = w
        .module
        .apply(
            &context(),
            request(
                "pause-page",
                ProjectWorkspaceIntent::PauseWork {
                    scope: page.clone(),
                },
            ),
        )
        .unwrap();
    assert!(retry.committed.receipt.mutation.duplicate);
    assert_eq!(first.committed.value, retry.committed.value);
    assert_eq!(original, holds(&w));
    apply(
        &w.module,
        "pause-again",
        ProjectWorkspaceIntent::PauseWork {
            scope: page.clone(),
        },
    );
    assert_eq!(original, holds(&w));
    apply(
        &w.module,
        "pause-project",
        ProjectWorkspaceIntent::PauseWork {
            scope: project.clone(),
        },
    );
    apply(
        &w.module,
        "pause-space",
        ProjectWorkspaceIntent::PauseWork {
            scope: ExecutionHoldScope::Space,
        },
    );
    assert_eq!(holds(&w).len(), 3);
    apply(
        &w.module,
        "resume-page",
        ProjectWorkspaceIntent::ResumeWork { scope: page },
    );
    assert_eq!(holds(&w).len(), 2);
    apply(
        &w.module,
        "resume-project",
        ProjectWorkspaceIntent::ResumeWork { scope: project },
    );
    assert_eq!(holds(&w).len(), 1);
    apply(
        &w.module,
        "resume-space",
        ProjectWorkspaceIntent::ResumeWork {
            scope: ExecutionHoldScope::Space,
        },
    );
    assert!(holds(&w).is_empty());
    let r = w
        .module
        .apply(
            &context(),
            request(
                "resume-space",
                ProjectWorkspaceIntent::ResumeWork {
                    scope: ExecutionHoldScope::Space,
                },
            ),
        )
        .unwrap();
    assert!(r.committed.receipt.mutation.duplicate);
}
#[test]
fn only_person_adapters_may_pause_or_resume() {
    let w = setup();
    for adapter in [AdapterKind::Agent, AdapterKind::LoopbackHttp] {
        let mut ctx = context();
        ctx.adapter = adapter;
        for intent in [
            ProjectWorkspaceIntent::PauseWork {
                scope: ExecutionHoldScope::Space,
            },
            ProjectWorkspaceIntent::ResumeWork {
                scope: ExecutionHoldScope::Space,
            },
        ] {
            assert_eq!(
                w.module
                    .apply(&ctx, request("denied", intent))
                    .unwrap_err()
                    .code,
                CoreErrorCode::Unauthorized
            );
        }
    }
    let mut ctx = context();
    ctx.adapter = AdapterKind::NativeCli;
    w.module
        .apply(
            &ctx,
            request(
                "cli",
                ProjectWorkspaceIntent::PauseWork {
                    scope: ExecutionHoldScope::Space,
                },
            ),
        )
        .unwrap();
    assert_eq!(holds(&w).len(), 1);
}

#[test]
fn hold_invalidation_follows_direct_and_cross_project_page_placement() {
    use crate::infrastructure::event_log::CoreEventLog;
    use nodex_core_contracts::events::DeliveryAtomPayload;

    let w = setup();
    for (id, project) in [
        ("direct", "project:work"),
        ("linked", "project:default"),
        ("unrelated", "project:default"),
    ] {
        apply(
            &w.module,
            id,
            ProjectWorkspaceIntent::CreateAgentRuntimeSession {
                pending_historical_run_id: None,
                agent_selection: None,
                decision_run: None,
                side_chat_source_session_id: None,
                session_id: id.into(),
                project_id: Some(project.into()),
                title: id.into(),
                initial_page_ids: Vec::new(),
                runtime_id: "runtime:primary".into(),
                runtime_thread_id: format!("thread:{id}"),
                launch_request_id: format!("launch:{id}"),
            },
        );
    }

    // A Page can affect a chat belonging to a different Project.
    w.kernel.writer().call(|connection| {
        connection.execute(
            "INSERT INTO page_work_launches(launch_id,page_id,project_id,session_id,message_id,selection_json,brief,again,created_at,accepted_at,actor_json)
             VALUES ('launch',?1,'project:work','linked','message',?2,'work',0,datetime('now'),datetime('now'),?3)",
            rusqlite::params![
                PAGE,
                r#"{"instance_id":"codex","model":"test","effort":null}"#,
                crate::infrastructure::actors::encode(&context().actor)?,
            ],
        )?;
        Ok(())
    }).unwrap();
    let scope = ExecutionHoldScope::Project {
        project_id: "project:work".into(),
    };
    let read_targets = |commit_seq| {
        let mut authority = context();
        authority.adapter = AdapterKind::ElectronHost;
        authority.project_id = None;
        let packet = CoreEventLog::new(w.kernel.readers())
            .authorized_packet_for_library_broker(commit_seq, &authority, false)
            .unwrap()
            .unwrap();
        let mut ids: Vec<String> = packet
            .atoms
            .iter()
            .flat_map(|atom| match &atom.payload {
                DeliveryAtomPayload::ProjectWorkspace { event, .. } => {
                    match &event.execution_hold_invalidation {
                        Some(ExecutionHoldInvalidation::Sessions { session_ids }) => {
                            session_ids.clone()
                        }
                        None => vec![],
                        Some(ExecutionHoldInvalidation::All) => {
                            panic!("Project policy is targeted")
                        }
                    }
                }
                _ => vec![],
            })
            .collect();
        ids.sort();
        ids
    };
    let mutate = |id, intent| {
        w.module
            .apply(&context(), request(id, intent))
            .unwrap()
            .committed
            .commit_seq
    };
    let paused = mutate(
        "hold-project",
        ProjectWorkspaceIntent::PauseWork {
            scope: scope.clone(),
        },
    );
    assert_eq!(read_targets(paused), ["direct", "linked"]);
    let renamed = mutate(
        "rename",
        ProjectWorkspaceIntent::MutateSession {
            session_id: "direct".into(),
            intent: ProjectSessionIntent::Rename {
                title: "New title".into(),
            },
        },
    );
    assert!(read_targets(renamed).is_empty());
    let moved = mutate(
        "move",
        ProjectWorkspaceIntent::MoveSession {
            session_id: "direct".into(),
            project_id: None,
            placement: None,
        },
    );
    assert_eq!(read_targets(moved), ["direct"]);
    let resumed = mutate(
        "resume-project",
        ProjectWorkspaceIntent::ResumeWork { scope },
    );
    assert_eq!(read_targets(resumed), ["linked"]);
}
