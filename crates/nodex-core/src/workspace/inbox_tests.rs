use nodex_core_contracts::agent::AgentTurnProvenance;
use nodex_core_contracts::collection::CollectionWindowRequest;
use nodex_core_contracts::database::{
    DatabaseIntent, DatabasePagePropertyAddress, DatabasePropertyValueEdit,
    DatabasePropertyValueInput, DatabasePropertyValueMutation,
};
use nodex_core_contracts::inbox::{
    ProjectWorkspaceInboxDispatchAction, ProjectWorkspaceInboxEntryKind, ProjectWorkspaceInboxItem,
    ProjectWorkspaceInboxLocation, ProjectWorkspaceInboxMessageEdit,
    ProjectWorkspaceInboxProjectCount, ProjectWorkspaceInboxProposalOrigin,
    ProjectWorkspaceInboxProposalState, ProjectWorkspaceInboxScope, ProjectWorkspaceInboxSource,
    ProjectWorkspaceInboxSuggestionInput, ProjectWorkspaceInboxSuggestionState,
    ProjectWorkspaceInboxSummary, ProjectWorkspaceInboxWindowFilter,
};
use nodex_core_contracts::workspace::{
    ProjectSessionIntent, ProjectWorkspaceIntent, ProjectWorkspaceRead, ProjectWorkspaceReadValue,
    ProjectWorkspaceTurnAuthority,
};
use nodex_core_contracts::{
    AdapterKind, BoundModuleContext, CoreErrorCode, DATABASE_CONTRACT_VERSION, ModuleApplyRequest,
    ModuleReadRequest, PROJECT_WORKSPACE_CONTRACT_VERSION, StoreEpoch,
};
use rusqlite::OptionalExtension;

use super::ProjectWorkspaceModule;
use super::test_support::{
    TestWorkspace, context, create_session_thread, enroll_remote_member, request, seeded_workspace,
};

fn host() -> BoundModuleContext {
    BoundModuleContext {
        project_id: None,
        adapter: AdapterKind::ElectronHost,
        ..context()
    }
}

fn apply_host(module: &ProjectWorkspaceModule, operation_id: &str, intent: ProjectWorkspaceIntent) {
    module
        .apply(
            &host(),
            request(operation_id, with_routing_delivery(module, intent)),
        )
        .unwrap_or_else(|error| panic!("{operation_id}: {}", error.message));
}

fn apply_host_error(
    module: &ProjectWorkspaceModule,
    operation_id: &str,
    intent: ProjectWorkspaceIntent,
) -> CoreErrorCode {
    module
        .apply(
            &host(),
            request(operation_id, with_routing_delivery(module, intent)),
        )
        .expect_err(operation_id)
        .code
}

fn routing_session(
    module: &ProjectWorkspaceModule,
    session_id: &str,
    request_id: &str,
    generation: i64,
) {
    use nodex_core_contracts::workspace::{NodexDecisionRunInput, NodexDecisionRunKind};
    module
        .apply(
            &host(),
            request(
                &format!("launch:{session_id}"),
                ProjectWorkspaceIntent::CreateAgentRuntimeSession {
                    pending_historical_run_id: None,
                    decision_run: Some(NodexDecisionRunInput {
                        kind: NodexDecisionRunKind::Routing,
                        request_id: request_id.into(),
                        generation,
                    }),
                    session_id: session_id.into(),
                    project_id: None,
                    title: "Routing".into(),
                    initial_page_ids: vec![],
                    agent_selection: None,
                    side_chat_source_session_id: None,
                    runtime_id: "runtime:test".into(),
                    runtime_thread_id: format!("thread:{session_id}"),
                    launch_request_id: format!("launch:{session_id}"),
                },
            ),
        )
        .expect("decision run");
}

/// Tests of proposal content admit the real routing delivery without setting up a provider.
pub(super) fn with_routing_delivery(
    module: &ProjectWorkspaceModule,
    mut intent: ProjectWorkspaceIntent,
) -> ProjectWorkspaceIntent {
    let ProjectWorkspaceIntent::SettleInboxSuggestion {
        decision_session_id,
        request_id,
        generation,
        error: None,
        ..
    } = &mut intent
    else {
        return intent;
    };
    if decision_session_id.is_some() {
        return intent;
    }
    let session_id = format!("routing:{request_id}:{generation}");
    if let ProjectWorkspaceReadValue::InboxSuggestionRequest {
        request: Some(current),
    } = read_host(
        module,
        ProjectWorkspaceRead::InboxSuggestionRequest {
            request_id: request_id.clone(),
        },
    ) && current.generation == *generation
    {
        if let Some(delivery) = current.delivery {
            *decision_session_id = Some(delivery.decision_session_id);
            return intent;
        }
        routing_session(module, &session_id, request_id, *generation);
        module
            .apply(
                &host(),
                request(
                    &format!("delivery:{session_id}"),
                    ProjectWorkspaceIntent::BeginInboxRouting {
                        request_id: request_id.clone(),
                        generation: *generation,
                        decision_session_id: session_id.clone(),
                        skill_offers: vec![],
                    },
                ),
            )
            .expect("routing delivery");
    }
    *decision_session_id = Some(session_id);
    intent
}

struct TestProposal {
    proposal_id: String,
    page_ids: Vec<String>,
    basis: Vec<nodex_core_contracts::inbox::ProjectWorkspaceInboxPageBasis>,
    action: ProjectWorkspaceInboxDispatchAction,
    entry_kind: Option<ProjectWorkspaceInboxEntryKind>,
    summary: String,
    rationale: Option<String>,
    produced_by: Option<String>,
}

fn apply_proposal(
    module: &ProjectWorkspaceModule,
    operation_id: &str,
    proposal: TestProposal,
) -> Result<super::ProjectWorkspaceApplyOutcome, nodex_core_contracts::CoreError> {
    let request_id = format!("request:{}", proposal.proposal_id);
    module.apply(
        &host(),
        request(
            &format!("request:{operation_id}"),
            ProjectWorkspaceIntent::RequestInboxSuggestion {
                request_id: request_id.clone(),
                mode: nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionMode::Grouped,
                page_ids: proposal.page_ids.clone(),
                basis: proposal.basis,
                proposal_id: None,
                expected_revision: None,
                correction: None,
            },
        ),
    )?;
    let intent = with_routing_delivery(
        module,
        ProjectWorkspaceIntent::SettleInboxSuggestion {
            batches: vec![],
            turn_advice: vec![],
            decision_session_id: None,
            automatic_dispatch: false,
            request_id,
            generation: 1,
            titles: vec![],
            error: None,
            produced_by: proposal.produced_by,
            suggestions: vec![
                nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestedDispatch {
                    proposal_id: proposal.proposal_id,
                    page_ids: proposal.page_ids,
                    action: proposal.action,
                    entry_kind: proposal.entry_kind,
                    summary: proposal.summary,
                    rationale: proposal.rationale,
                    explicit_request: false,
                },
            ],
        },
    );
    module.apply(&host(), request(operation_id, intent))
}

fn apply_proposal_error(
    module: &ProjectWorkspaceModule,
    op: &str,
    proposal: TestProposal,
) -> CoreErrorCode {
    apply_proposal(module, op, proposal).expect_err(op).code
}

fn read_host(
    module: &ProjectWorkspaceModule,
    read: ProjectWorkspaceRead,
) -> ProjectWorkspaceReadValue {
    module
        .read(
            &host(),
            ModuleReadRequest {
                contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                read,
            },
        )
        .expect("Inbox read")
        .value
}

const PROJECT: &str = "project:default";

fn project_scope() -> ProjectWorkspaceInboxScope {
    ProjectWorkspaceInboxScope::Project {
        project_id: PROJECT.into(),
    }
}

fn send(module: &ProjectWorkspaceModule, id: &str, text: &str) {
    send_to(module, id, text, None);
}

#[test]
fn sender_titles_are_short_labels_on_one_line() {
    for title in [String::new(), " \t ".into(), "a".repeat(201)] {
        assert!(super::inbox::message_page("Message body", Some(&title)).is_err());
    }
    let page = super::inbox::message_page("Message body", Some("First\n  Second")).unwrap();
    assert!(page.provisional_title.is_none());
    let page = super::inbox::message_page("Message body", Some(&"中".repeat(200))).unwrap();
    assert!(page.provisional_title.is_none());
}

fn send_to(module: &ProjectWorkspaceModule, id: &str, text: &str, project_id: Option<&str>) {
    apply_host(
        module,
        &format!("send:{id}"),
        ProjectWorkspaceIntent::SendInboxMessage {
            require_confirmation: false,
            suggest_on_request: false,
            agent: None,
            start: None,
            reply_to_page_id: None,
            expected_store_epoch: None,
            page_id: format!("page:{id}"),
            document_id: format!("document:{id}"),
            body: text.to_owned(),
            title: None,
            project_id: project_id.map(str::to_owned),
        },
    );
}

#[test]
fn captured_message_assigns_its_page_to_an_agent_without_auto_start() {
    use nodex_core_contracts::library::{AgentWorkSelection, PageWork};

    let workspace = seeded_workspace();
    let module = &workspace.module;
    let agent = AgentWorkSelection {
        instance_id: "codex".into(),
        model: "deep-model".into(),
        effort: Some("high".into()),
    };
    let capture =
        |id: &str, reply_to_page_id: Option<String>| ProjectWorkspaceIntent::SendInboxMessage {
            require_confirmation: false,
            suggest_on_request: false,
            agent: Some(agent.clone()),
            start: None,
            reply_to_page_id,
            expected_store_epoch: None,
            page_id: format!("page:{id}"),
            document_id: format!("document:{id}"),
            body: "Review the design.".into(),
            title: None,
            project_id: None,
        };
    let page_id = "page:assigned";
    apply_host(module, "send:assigned", capture("assigned", None));
    let encoded: String = workspace
        .kernel
        .readers()
        .read_default(move |connection| {
            Ok(connection.query_row(
                "SELECT value_json FROM block_properties WHERE block_id=?1 AND property_key='work'",
                [page_id],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    let work: PageWork = serde_json::from_str(&encoded).unwrap();
    assert_eq!(
        work.assignee
            .and_then(|assignee| assignee.agent_selection()),
        Some(agent.clone())
    );
    assert!(!work.auto_start);
    assert_eq!(item(module, page_id).agent, Some(agent.clone()));
    let ProjectWorkspaceReadValue::InboxDispatchContext { context } = read_host(
        module,
        ProjectWorkspaceRead::InboxDispatchContext {
            page_ids: vec![page_id.into()],
        },
    ) else {
        panic!("Inbox dispatch context");
    };
    assert_eq!(context.entries[0].agent, Some(agent.clone()));

    let error = module
        .apply(
            &host(),
            request("send:reply", capture("reply", Some(page_id.into()))),
        )
        .expect_err("a reply cannot carry an Agent Assignee");
    assert_eq!(error.code, CoreErrorCode::InvalidInput);
    assert_eq!(
        error.message,
        "Only a new Inbox message can name its Agent Assignee"
    );
    let page_created: bool = workspace
        .kernel
        .readers()
        .read_default(|connection| {
            Ok(connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM pages WHERE block_id='page:reply')",
                [],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert!(!page_created);
}

fn window(
    module: &ProjectWorkspaceModule,
    filter: ProjectWorkspaceInboxWindowFilter,
) -> Vec<ProjectWorkspaceInboxItem> {
    window_in(module, ProjectWorkspaceInboxScope::Library, filter)
}

fn window_in(
    module: &ProjectWorkspaceModule,
    scope: ProjectWorkspaceInboxScope,
    filter: ProjectWorkspaceInboxWindowFilter,
) -> Vec<ProjectWorkspaceInboxItem> {
    let ProjectWorkspaceReadValue::InboxWindow { items } = read_host(
        module,
        ProjectWorkspaceRead::InboxWindow {
            scope,
            filter,
            window: CollectionWindowRequest {
                after: None,
                first: Some(50),
            },
        },
    ) else {
        panic!("Inbox window");
    };
    items.items
}

#[test]
fn inbox_message_point_read_preserves_the_complete_body() {
    let workspace = seeded_workspace();
    let body = "x".repeat(12 * 1024);
    send_to(&workspace.module, "point-read", &body, Some(PROJECT));
    let stream = window_in(
        &workspace.module,
        project_scope(),
        ProjectWorkspaceInboxWindowFilter::Inbox,
    );
    assert!(stream[0].body_truncated);

    let ProjectWorkspaceReadValue::InboxMessage { item } = read_host(
        &workspace.module,
        ProjectWorkspaceRead::InboxMessage {
            page_id: "page:point-read".into(),
        },
    ) else {
        panic!("Inbox point read");
    };
    assert_eq!(item.body, body);
    assert!(!item.body_truncated);
    assert_eq!(item.basis, stream[0].basis);
}

fn summary(module: &ProjectWorkspaceModule) -> ProjectWorkspaceInboxSummary {
    summary_in(module, ProjectWorkspaceInboxScope::Library)
}

fn summary_in(
    module: &ProjectWorkspaceModule,
    scope: ProjectWorkspaceInboxScope,
) -> ProjectWorkspaceInboxSummary {
    let ProjectWorkspaceReadValue::InboxSummary { summary } =
        read_host(module, ProjectWorkspaceRead::InboxSummary { scope })
    else {
        panic!("Inbox summary");
    };
    summary
}

fn pending(module: &ProjectWorkspaceModule) -> Vec<ProjectWorkspaceInboxSuggestionInput> {
    let ProjectWorkspaceReadValue::InboxPendingSuggestions { entries } = read_host(
        module,
        ProjectWorkspaceRead::InboxPendingSuggestions { limit: 16 },
    ) else {
        panic!("pending suggestions");
    };
    entries
}

fn propose(
    module: &ProjectWorkspaceModule,
    proposal_id: &str,
    entry: &ProjectWorkspaceInboxSuggestionInput,
    action: ProjectWorkspaceInboxDispatchAction,
) {
    apply_proposal(
        module,
        &format!("propose:{proposal_id}"),
        TestProposal {
            proposal_id: proposal_id.to_owned(),
            page_ids: vec![entry.page_id.clone()],
            basis: vec![entry.basis.clone()],
            action,
            entry_kind: Some(ProjectWorkspaceInboxEntryKind::Question),
            summary: "Compare both positions".to_owned(),
            rationale: Some("This is still an open question".to_owned()),
            produced_by: Some("Test".to_owned()),
        },
    )
    .unwrap();
}

fn count(workspace: &TestWorkspace, sql: &str) -> i64 {
    workspace
        .kernel
        .readers()
        .read_default(move |connection| Ok(connection.query_row(sql, [], |row| row.get(0))?))
        .expect("count")
}

#[test]
fn sending_creates_one_hidden_inbox_and_streams_messages_newest_first() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(
        module,
        "one",
        "Maybe the homepage should feel like an assistant",
    );
    send(
        module,
        "two",
        "Fix the sidebar flicker\n\nIt happens on hover.\n",
    );

    assert_eq!(count(&workspace, "SELECT count(*) FROM inbox_registry"), 1);
    assert_eq!(
        count(
            &workspace,
            "SELECT count(*) FROM database_containers WHERE name = 'Inbox'"
        ),
        1
    );
    let items = window(module, ProjectWorkspaceInboxWindowFilter::Inbox);
    assert_eq!(
        items
            .iter()
            .map(|item| item.page_id.as_str())
            .collect::<Vec<_>>(),
        vec!["page:two", "page:one"]
    );
    assert!(window(module, ProjectWorkspaceInboxWindowFilter::Processed).is_empty());
    let newest = &items[0];
    // The whole message is the body, as Nodex Markdown; Blocks carry their own spacing,
    // so the blank line between them is not kept. The title only labels it.
    assert_eq!(
        newest.body,
        "Fix the sidebar flicker\n\nIt happens on hover."
    );
    assert_eq!(newest.title, "Fix the sidebar flicker");
    assert_eq!(newest.source, ProjectWorkspaceInboxSource::User);
    assert_eq!(newest.location, ProjectWorkspaceInboxLocation::Inbox);
    assert!(newest.waiting);
    assert_eq!(
        newest.suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Waiting
    );
    assert!(newest.page_key.as_deref().is_some_and(|key| key == "IN-2"));
    assert_eq!(
        items[1].body,
        "Maybe the homepage should feel like an assistant"
    );
    assert!(pending(module).iter().all(|entry| entry.title_provisional));
    let summary = summary(module);
    assert_eq!(summary.entry_count, 2);
    assert_eq!(summary.inbox_count, 2);
    assert_eq!(summary.pending_suggestion_count, 2);
    assert!(summary.database_id.is_some());
    // The Inbox has its own entry point and never appears as a standalone Library root.
    assert_eq!(
        count(
            &workspace,
            "SELECT count(*) FROM library_block_placements placement \
             WHERE placement.block_id IN (SELECT database_block_id FROM inbox_registry)"
        ),
        1
    );
}

#[test]
fn project_selection_preserves_the_profile_inbox() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    module
        .apply(
            &context(),
            request(
                "project-send",
                ProjectWorkspaceIntent::SendInboxMessage {
                    require_confirmation: false,
                    suggest_on_request: false,
                    agent: None,
                    start: None,
                    reply_to_page_id: None,
                    expected_store_epoch: None,
                    page_id: "page:cross-project".into(),
                    document_id: "document:cross-project".into(),
                    body: "Shared Profile message".into(),
                    title: None,
                    project_id: None,
                },
            ),
        )
        .expect("selected Project does not fence the Inbox");
    let read = module
        .read(
            &context(),
            ModuleReadRequest {
                contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                read: ProjectWorkspaceRead::InboxSummary {
                    scope: ProjectWorkspaceInboxScope::Library,
                },
            },
        )
        .expect("same Profile Inbox");
    let ProjectWorkspaceReadValue::InboxSummary { summary } = read.value else {
        panic!("summary")
    };
    assert_eq!(summary.entry_count, 1);
    assert_eq!(
        window(module, ProjectWorkspaceInboxWindowFilter::Inbox)[0].body,
        "Shared Profile message"
    );
}

fn chat_execution(
    state: &str,
    run: &str,
    question: Option<&str>,
    complete: bool,
) -> nodex_core_contracts::workspace::SessionExecutionObservation {
    let mut observation: nodex_core_contracts::workspace::SessionExecutionObservation =
        serde_json::from_value(serde_json::json!({
            "state": state, "runId": run, "runStartedAt": 4102444800000_i64,
            "pendingRequestIds": [], "pendingRequests": [], "queue": null,
            "terminalStatus": if complete { Some("completed") } else { None },
            "personStopped": false, "stalled": false, "progressFingerprint": null,
            "progressSince": 0
        }))
        .unwrap();
    if let Some(question) = question {
        use nodex_core_contracts::workspace::{
            SessionExecutionRequest, SessionExecutionRequestKind,
        };
        observation
            .pending_request_ids
            .push(format!("question:{run}"));
        observation.pending_requests.push(SessionExecutionRequest {
            id: format!("question:{run}"),
            kind: SessionExecutionRequestKind::Question,
            question: Some(question.into()),
            options: vec![],
        });
    }
    observation
}

fn observe_chat(
    m: &ProjectWorkspaceModule,
    session: &str,
    revision: i64,
    observation: nodex_core_contracts::workspace::SessionExecutionObservation,
    scoped_observations: Vec<nodex_core_contracts::workspace::SessionScopedObservation>,
) {
    apply_host(
        m,
        &format!("observe:{session}:{revision}"),
        ProjectWorkspaceIntent::RecordSessionExecution {
            session_id: session.into(),
            expected_revision: revision,
            observation,
            scoped_observations,
        },
    );
}

fn assert_whole_chat_keeps_owning_turn(m: &ProjectWorkspaceModule, page: &str, session: &str) {
    observe_chat(
        m,
        session,
        0,
        chat_execution("working", "first", None, false),
        vec![],
    );
    observe_chat(
        m,
        session,
        1,
        chat_execution("waiting", "later", Some("Whole chat question"), false),
        vec![],
    );
    let ProjectWorkspaceReadValue::PageTurn { turn, .. } = read_host(
        m,
        ProjectWorkspaceRead::PageTurn {
            page_id: page.into(),
        },
    ) else {
        panic!("Page Turn")
    };
    assert_eq!(
        turn.reason,
        Some(nodex_core_contracts::workspace::TurnReason::Question)
    );
}

#[test]
fn confirmed_new_chat_creates_one_session_and_enters_the_outbox() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(
        module,
        "idea",
        "Research how other assistants onboard users",
    );
    let entry = pending(module).remove(0);
    propose(
        module,
        "proposal:1",
        &entry,
        ProjectWorkspaceInboxDispatchAction::NewChat {
            skills: vec![],
            additions: vec![],
            project_id: Some("project:default".into()),
            prompt: "Survey three assistant onboarding flows; do not change code.".into(),
            agent: None,
        },
    );
    assert!(pending(module).is_empty());
    let item = window(module, ProjectWorkspaceInboxWindowFilter::Inbox).remove(0);
    let proposal = item.proposal.expect("suggestion");
    assert_eq!(proposal.state, ProjectWorkspaceInboxProposalState::Open);
    assert_eq!(proposal.origin, ProjectWorkspaceInboxProposalOrigin::Agent);
    assert_eq!(proposal.target_project_name.as_deref(), Some("Nodex"));
    assert_eq!(item.kind, Some(ProjectWorkspaceInboxEntryKind::Question));
    assert_eq!(summary(module).needs_decision_count, 1);

    let confirm = ProjectWorkspaceIntent::ConfirmInboxDispatch {
        skill_invocations: vec![],
        confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::User,
        expected_store_epoch: "epoch-1".into(),
        basis: proposal_basis(module, "proposal:1"),
        execution_selection: Some(selection()),
        proposal_id: "proposal:1".into(),
        expected_revision: proposal.revision,
        action: None,
        session_id: Some("session:dispatched".into()),
    };
    let first = module
        .apply(&host(), request("confirm:1", confirm.clone()))
        .expect("confirm");
    assert_eq!(
        first.committed.value.affected_session_ids,
        vec!["session:dispatched"]
    );
    let replay = module
        .apply(&host(), request("confirm:1", confirm.clone()))
        .expect("idempotent confirm");
    assert!(replay.committed.receipt.mutation.duplicate);
    assert_eq!(
        apply_host_error(module, "confirm:again", confirm),
        CoreErrorCode::RevisionConflict
    );
    assert_eq!(
        count(
            &workspace,
            "SELECT count(*) FROM project_sessions WHERE id = 'session:dispatched'"
        ),
        1
    );

    let ProjectWorkspaceReadValue::InboxDispatchOutbox { dispatches } = read_host(
        module,
        ProjectWorkspaceRead::InboxDispatchOutbox { limit: 16 },
    ) else {
        panic!("outbox");
    };
    assert_eq!(dispatches.len(), 1);
    assert_eq!(dispatches[0].session_id, "session:dispatched");
    assert_eq!(dispatches[0].project_id.as_deref(), Some("project:default"));
    assert_eq!(dispatches[0].page_ids, vec!["page:idea"]);
    assert_eq!(summary_in(module, project_scope()).dispatching_count, 1);
    // A confirmed dispatch is handled: it leaves the Inbox while it is delivered.
    assert!(window(module, ProjectWorkspaceInboxWindowFilter::Inbox).is_empty());
    assert_eq!(summary(module).inbox_count, 0);

    apply_host(
        module,
        "complete:1",
        ProjectWorkspaceIntent::CompleteInboxDispatch {
            expected_revision: dispatches[0].revision,
            message_id: dispatches[0].message_id.clone(),
            proposal_id: "proposal:1".into(),
            unavailable_skill_names: vec![],
            dispatched_thread_id: Some("thread:dispatched".into()),
        },
    );
    let item = window_in(
        module,
        project_scope(),
        ProjectWorkspaceInboxWindowFilter::Processed,
    )
    .remove(0);
    let proposal = item.proposal.expect("completed suggestion");
    assert_eq!(
        proposal.state,
        ProjectWorkspaceInboxProposalState::Completed
    );
    assert_eq!(
        proposal.chat.as_ref().map(|chat| chat.session_id.as_str()),
        Some("session:dispatched")
    );
    assert_eq!(summary_in(module, project_scope()).dispatching_count, 0);
    assert_whole_chat_keeps_owning_turn(module, "page:idea", "session:dispatched");
}

#[test]
fn inbox_fork_confirm_creates_the_destination_once_and_freezes_the_handoff() {
    use nodex_core_contracts::inbox::{InboxConfirmedBy, ProjectWorkspaceInboxSuggestedDispatch};
    use nodex_core_contracts::library::AgentWorkSelection;
    for project_id in [Some(PROJECT), None] {
        let w = seeded_workspace();
        let m = &w.module;
        let agent = AgentWorkSelection {
            instance_id: "agent:source".into(),
            model: "model:source".into(),
            effort: Some("high".into()),
        };
        apply_host(
            m,
            "fork:source",
            ProjectWorkspaceIntent::CreateAgentRuntimeSession {
                pending_historical_run_id: None,
                decision_run: None,
                session_id: "session:source".into(),
                project_id: project_id.map(str::to_owned),
                title: "Original chat".into(),
                initial_page_ids: vec![],
                agent_selection: Some(agent.clone()),
                side_chat_source_session_id: None,
                runtime_id: "runtime:inbox".into(),
                runtime_thread_id: "thread:source".into(),
                launch_request_id: "launch:source".into(),
            },
        );
        for (id, title, body) in [
            ("first", "Follow-up work", "Original first message."),
            ("second", "More context", "Original second message."),
        ] {
            apply_host(
                m,
                &format!("capture:{id}"),
                ProjectWorkspaceIntent::SendInboxMessage {
                    require_confirmation: false,
                    suggest_on_request: false,
                    agent: None,
                    start: None,
                    reply_to_page_id: None,
                    expected_store_epoch: None,
                    page_id: format!("page:{id}"),
                    document_id: format!("document:{id}"),
                    body: body.into(),
                    title: Some(title.into()),
                    project_id: project_id.map(str::to_owned),
                },
            );
        }
        apply_host(
            m,
            "fork:consent",
            ProjectWorkspaceIntent::SetInboxRoutingConsent {
                auto_handle: vec![nodex_core_contracts::inbox::InboxAutoHandle::StartMyRequests],
            },
        );
        let pages = vec!["page:first".into(), "page:second".into()];
        grouped_request(m, "request:fork", pages.clone());
        let action = ProjectWorkspaceInboxDispatchAction::ForkChat {
            session_id: "session:source".into(),
            new_worktree: None,
            prompt: "Follow up in the original context".into(),
            additions: vec!["Check both reports.".into()],
            skills: vec![],
        };
        let advice = |explicit_request| ProjectWorkspaceIntent::SettleInboxSuggestion {
            batches: vec![],
            turn_advice: vec![],
            decision_session_id: None,
            request_id: "request:fork".into(),
            generation: 1,
            titles: vec![],
            suggestions: vec![ProjectWorkspaceInboxSuggestedDispatch {
                proposal_id: "proposal:fork".into(),
                page_ids: pages.clone(),
                action: action.clone(),
                entry_kind: None,
                summary: "Fork the source".into(),
                rationale: None,
                explicit_request,
            }],
            produced_by: None,
            error: None,
            automatic_dispatch: true,
        };
        assert_eq!(
            apply_host_error(m, "fork:explicit", advice(true)),
            CoreErrorCode::InvalidInput,
        );
        apply_host(m, "fork:advice", advice(false));
        let scope = project_id
            .map(|id| ProjectWorkspaceInboxScope::Project {
                project_id: id.into(),
            })
            .unwrap_or(ProjectWorkspaceInboxScope::Library);
        let reviewed = window_in(m, scope.clone(), ProjectWorkspaceInboxWindowFilter::Inbox)
            .into_iter()
            .find(|entry| entry.page_id == "page:first")
            .and_then(|entry| entry.proposal)
            .expect("open fork suggestion");
        assert_eq!(reviewed.chat.unwrap().session_id, "session:source");
        let confirm =
            |confirmed_by, expected_revision| ProjectWorkspaceIntent::ConfirmInboxDispatch {
                skill_invocations: vec![],
                confirmed_by,
                expected_store_epoch: "epoch-1".into(),
                basis: reviewed.basis.clone(),
                execution_selection: None,
                proposal_id: "proposal:fork".into(),
                expected_revision,
                action: Some(action.clone()),
                session_id: Some("session:destination".into()),
            };
        assert!(
            m.apply(
                &host(),
                request(
                    "fork:auto",
                    confirm(InboxConfirmedBy::Nodex, reviewed.revision)
                )
            )
            .is_err()
        );
        assert_eq!(
            apply_host_error(
                m,
                "fork:stale",
                confirm(InboxConfirmedBy::User, reviewed.revision + 1)
            ),
            CoreErrorCode::RevisionConflict,
        );
        assert!(outbox(m).is_empty());
        let confirm = confirm(InboxConfirmedBy::User, reviewed.revision);
        m.apply(&host(), request("fork:confirm", confirm.clone()))
            .unwrap();
        assert!(
            m.apply(&host(), request("fork:confirm", confirm))
                .unwrap()
                .committed
                .receipt
                .mutation
                .duplicate
        );
        let work = outbox(m);
        assert_eq!(work.len(), 1);
        let work = &work[0];
        assert_eq!(work.action, action);
        assert_eq!(work.session_id, "session:destination");
        assert_eq!(work.project_id.as_deref(), project_id);
        assert_eq!(work.page_ids, pages);
        assert!(
            work.launch_id
                .starts_with(super::inbox::reliable::FORK_LAUNCH_PREFIX)
        );
        let text = work.final_text.as_deref().unwrap();
        assert!(text.starts_with("Follow up in the original context\n\nCheck both reports."));
        assert!(text.contains("> Original first message."));
        assert!(text.contains("> Original second message."));
        assert_eq!(
            count(
                &w,
                "SELECT count(*) FROM inbox_handoffs WHERE proposal_id='proposal:fork'"
            ),
            1
        );
        assert_eq!(
            count(
                &w,
                "SELECT count(*) FROM project_session_pages WHERE session_id='session:destination'"
            ),
            2
        );
        let processed = window_in(m, scope, ProjectWorkspaceInboxWindowFilter::Processed);
        for page in &pages {
            assert_eq!(status_of(&w, page).as_deref(), Some("doing"));
            let assigned = w.kernel.readers().read_default(|c| {
                let work: String = c.query_row("SELECT value_json FROM block_properties WHERE block_id=?1 AND property_key='work'", [page], |r| r.get(0))?;
                Ok(serde_json::from_str::<serde_json::Value>(&work).unwrap())
            }).unwrap();
            assert_eq!(assigned["assignee"]["instance_id"], agent.instance_id);
            assert_eq!(assigned["assignee"]["model"], agent.model);
            assert_eq!(assigned["assignee"]["effort"], "high");
            assert_eq!(assigned["auto_start"], false);
            let destination = processed
                .iter()
                .find(|entry| entry.page_id == *page)
                .and_then(|entry| entry.proposal.as_ref())
                .and_then(|proposal| proposal.chat.as_ref())
                .expect("processed message links its destination");
            assert_eq!(destination.session_id, "session:destination");
            assert_eq!(destination.display_title, "Follow-up work");
        }
        assert!(
            super::test_support::activity_rows(m)
                .iter()
                .any(|row| row.page_id.as_deref() == Some("page:first")
                    && row.description.ends_with("forked chat “Follow-up work”"))
        );
        assert_whole_chat_keeps_owning_turn(m, "page:first", "session:destination");
    }
}

#[test]
fn chat_suggestions_freeze_only_the_confirmed_additions_and_skills() {
    use nodex_core_contracts::inbox::{
        InboxSkillInvocation, InboxSuggestedSkill, ProjectWorkspaceInboxChatAgent,
    };
    for (existing_chat, edited) in [(false, false), (false, true), (true, false), (true, true)] {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        create_session_thread(
            module,
            "target",
            "session:target",
            "thread:target",
            Some(PROJECT),
            1,
        );
        send(module, "redesign", "Redesign onboarding and its API.");
        let entry = pending(module).remove(0);
        let prompt = "Redesign onboarding and its API.";
        let additions = vec![
            "Delegate the API work to Codex.".to_owned(),
            "Consult the project's API guidelines.".to_owned(),
            "Use the existing onboarding screens as a reference.".to_owned(),
        ];
        let skills = vec![
            InboxSuggestedSkill {
                name: "api-review".into(),
                reason: "Check the API.".into(),
            },
            InboxSuggestedSkill {
                name: "onboarding".into(),
                reason: "Review the flow.".into(),
            },
        ];
        let action = |additions, skills| {
            if existing_chat {
                return ProjectWorkspaceInboxDispatchAction::SendToChat {
                    session_id: "session:target".into(),
                    prompt: prompt.into(),
                    skills,
                    additions,
                };
            }
            ProjectWorkspaceInboxDispatchAction::NewChat {
                project_id: Some(PROJECT.into()),
                prompt: prompt.into(),
                skills,
                additions,
                agent: Some(ProjectWorkspaceInboxChatAgent {
                    instance_id: "claude:work".into(),
                    model: Some("claude-opus-5-5".into()),
                    reasoning_effort: Some("high".into()),
                    service_tier: None,
                }),
            }
        };
        propose(
            module,
            "proposal:planned",
            &entry,
            action(
                additions
                    .iter()
                    .map(|addition| format!(" \n{addition}\t "))
                    .collect(),
                skills.clone(),
            ),
        );
        let proposal = item(module, "page:redesign").proposal.expect("suggestion");
        assert_eq!(proposal.action, action(additions.clone(), skills.clone()));
        let confirmed_additions = if edited {
            vec![format!("  {}\n", additions[1])]
        } else {
            additions.clone()
        };
        let kept = if edited { skills[1..].to_vec() } else { skills };
        let bindings = kept
            .iter()
            .map(|skill| InboxSkillInvocation {
                name: skill.name.clone(),
                path: format!("/repo/.agents/skills/{}/SKILL.md", skill.name),
                instance_id: "claude:work".into(),
                cwd: "/repo".into(),
            })
            .collect::<Vec<_>>();
        let confirmation = ProjectWorkspaceIntent::ConfirmInboxDispatch {
            skill_invocations: bindings.clone(),
            confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::User,
            expected_store_epoch: "epoch-1".into(),
            basis: proposal_basis(module, "proposal:planned"),
            execution_selection: Some(selection()),
            proposal_id: "proposal:planned".into(),
            expected_revision: proposal.revision,
            action: edited.then(|| action(confirmed_additions.clone(), kept.clone())),
            session_id: (!existing_chat).then(|| "session:planned".into()),
        };
        apply_host(module, "confirm:planned", confirmation.clone());
        apply_host(module, "confirm:planned", confirmation);
        let receiving_session = if existing_chat {
            "session:target"
        } else {
            "session:planned"
        };
        assert_eq!(
            count(
                &workspace,
                &format!(
                    "SELECT COUNT(*) FROM managed_chats WHERE session_id='{receiving_session}'"
                )
            ),
            1
        );
        let work = outbox(module).remove(0);
        let text = work.final_text.as_deref().expect("frozen text");
        let (instructions, originals) = text
            .split_once("\n\nOriginal Inbox messages:\n")
            .expect("original messages follow the instructions");
        let confirmed_additions = confirmed_additions
            .iter()
            .map(|addition| addition.trim().to_owned())
            .collect::<Vec<_>>();
        assert_eq!(
            instructions,
            format!("{prompt}\n\n{}", confirmed_additions.join("\n\n"))
        );
        assert!(originals.ends_with("\n> Redesign onboarding and its API.\n"));
        assert_eq!(work.action, action(confirmed_additions, kept));
        assert_eq!(work.skill_invocations, bindings);
        assert_eq!(work.execution_selection, Some(selection()));
        assert_eq!(
            work.thread_id.as_deref(),
            existing_chat.then_some("thread:target")
        );
    }
}

#[test]
fn chat_additions_reject_invalid_values_and_accept_the_character_and_count_limits() {
    for existing_chat in [false, true] {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        create_session_thread(
            module,
            "target",
            "session:target",
            "thread:target",
            Some(PROJECT),
            1,
        );
        send(module, "review", "Review the onboarding flow");
        let entry = pending(module).remove(0);
        let action = |additions| {
            if existing_chat {
                return ProjectWorkspaceInboxDispatchAction::SendToChat {
                    session_id: "session:target".into(),
                    prompt: "Review the onboarding flow".into(),
                    skills: vec![],
                    additions,
                };
            }
            ProjectWorkspaceInboxDispatchAction::NewChat {
                project_id: None,
                prompt: "Review the onboarding flow".into(),
                skills: vec![],
                additions,
                agent: None,
            }
        };
        for (additions, message) in [
            (vec![String::new()], "A dispatch addition cannot be empty"),
            (vec![" \n\t ".into()], "A dispatch addition cannot be empty"),
            (
                vec!["a".repeat(601)],
                "A dispatch addition cannot exceed 600 characters",
            ),
            (
                vec!["中".repeat(601)],
                "A dispatch addition cannot exceed 600 characters",
            ),
            (
                vec!["Consult the API guidelines.".into(); 13],
                "A dispatch can have at most 12 additions",
            ),
        ] {
            let error = apply_proposal(
                module,
                "propose:invalid",
                TestProposal {
                    proposal_id: "proposal:invalid".into(),
                    page_ids: vec![entry.page_id.clone()],
                    basis: vec![entry.basis.clone()],
                    action: action(additions),
                    entry_kind: None,
                    summary: "Review onboarding".into(),
                    rationale: None,
                    produced_by: None,
                },
            )
            .expect_err("reject invalid additions");
            assert_eq!(error.code, CoreErrorCode::InvalidInput, "{}", error.message);
            assert_eq!(error.message, message);
            assert_eq!(
                count(
                    &workspace,
                    "SELECT count(*) FROM inbox_proposals WHERE proposal_id='proposal:invalid'"
                ),
                0
            );
        }
        let additions = vec!["中".repeat(600); 12];
        propose(
            module,
            &format!("proposal:limit:{existing_chat}"),
            &entry,
            action(
                additions
                    .iter()
                    .map(|addition| format!("  {addition}\n"))
                    .collect(),
            ),
        );
        assert_eq!(
            item(module, "page:review").proposal.unwrap().action,
            action(additions)
        );
    }
}

#[test]
fn stored_chat_actions_without_additions_decode_and_dispatch_without_a_migration() {
    for stored in [
        r#"{"type":"new_chat","project_id":null,"prompt":"Review onboarding","agent":null}"#,
        r#"{"type":"send_to_chat","session_id":"session:target","prompt":"Review onboarding"}"#,
    ] {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        create_session_thread(
            module,
            "target",
            "session:target",
            "thread:target",
            Some(PROJECT),
            1,
        );
        send(module, "review", "Review onboarding");
        let entry = pending(module).remove(0);
        let action: ProjectWorkspaceInboxDispatchAction = serde_json::from_str(stored).unwrap();
        let additions = match &action {
            ProjectWorkspaceInboxDispatchAction::NewChat { additions, .. }
            | ProjectWorkspaceInboxDispatchAction::SendToChat { additions, .. } => additions,
            _ => panic!("chat action"),
        };
        assert!(additions.is_empty());
        propose(module, "proposal:stored", &entry, action.clone());
        // A historical row differs only by the missing field; keep current membership and basis.
        workspace
            .kernel
            .writer()
            .call(move |connection| {
                connection.execute(
                    "UPDATE inbox_proposals SET action_json=?1 WHERE proposal_id='proposal:stored'",
                    [stored],
                )?;
                Ok(())
            })
            .expect("install stored action without additions");
        let proposal = item(module, "page:review").proposal.unwrap();
        assert_eq!(proposal.action, action);
        apply_host(
            module,
            "confirm:stored",
            ProjectWorkspaceIntent::ConfirmInboxDispatch {
                skill_invocations: vec![],
                confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::User,
                expected_store_epoch: "epoch-1".into(),
                basis: proposal_basis(module, "proposal:stored"),
                execution_selection: Some(selection()),
                proposal_id: "proposal:stored".into(),
                expected_revision: proposal.revision,
                action: None,
                session_id: Some("session:stored".into()),
            },
        );
        let work = outbox(module).remove(0);
        assert_eq!(work.action, action);
        assert!(
            work.final_text
                .unwrap()
                .starts_with("Review onboarding\n\nOriginal Inbox messages:\n")
        );
    }
}

#[test]
fn edited_messages_invalidate_unedited_suggestions() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "stale", "Tighten the onboarding copy");
    let mut entry = pending(module).remove(0);
    entry.basis.content_hash = "0".repeat(64);
    assert_eq!(
        apply_proposal_error(
            module,
            "propose:stale",
            TestProposal {
                proposal_id: "proposal:stale".into(),
                page_ids: vec![entry.page_id.clone()],
                basis: vec![entry.basis],
                action: ProjectWorkspaceInboxDispatchAction::Keep,
                entry_kind: None,
                summary: "Keep".into(),
                rationale: None,
                produced_by: None,
            },
        ),
        CoreErrorCode::Conflict
    );
}

#[test]
fn add_to_todo_supersedes_advice_and_undo_restores_it() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "note", "The Linear changelog layout is nice");
    let entry = pending(module).remove(0);
    propose(
        module,
        "proposal:note",
        &entry,
        ProjectWorkspaceInboxDispatchAction::NewChat {
            skills: vec![],
            additions: vec![],
            project_id: None,
            prompt: "Study it".into(),
            agent: None,
        },
    );
    let kept_decision = module
        .apply(
            &host(),
            request(
                "keep:note",
                ProjectWorkspaceIntent::KeepInboxEntries {
                    page_ids: vec!["page:note".into()],
                },
            ),
        )
        .unwrap();
    assert!(window(module, ProjectWorkspaceInboxWindowFilter::Inbox).is_empty());
    let kept = window(module, ProjectWorkspaceInboxWindowFilter::Processed);
    assert_eq!(kept.len(), 1);
    assert!(!kept[0].waiting);
    assert_eq!(
        count(
            &workspace,
            "SELECT count(*) FROM inbox_proposals WHERE proposal_id='proposal:note' AND state='superseded'"
        ),
        1
    );
    assert_eq!(summary(module).needs_decision_count, 0);
    apply_host(
        module,
        "undo:keep-note",
        ProjectWorkspaceIntent::UndoInboxDecision {
            undo_token: kept_decision.committed.value.inbox_undo_token.unwrap(),
        },
    );
    assert_eq!(
        item(module, "page:note").proposal.unwrap().state,
        ProjectWorkspaceInboxProposalState::Open
    );
    apply_host(
        module,
        "resuggest:note",
        ProjectWorkspaceIntent::RequestInboxSuggestion {
            request_id: "request:note".into(),
            mode: nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionMode::Auto,
            basis: pages_basis(module, vec!["page:note".into()]),
            proposal_id: None,
            expected_revision: None,
            correction: None,
            page_ids: vec!["page:note".into()],
        },
    );
    assert_eq!(requests(module).len(), 1);
    apply_host(
        module,
        "fail:note",
        ProjectWorkspaceIntent::RecordInboxSuggestionFailure {
            page_ids: vec!["page:note".into()],
            message: "Model unavailable".into(),
        },
    );
    // Undo returned the Page to Triage, so a fresh suggestion can fail in place.
    let item = window(module, ProjectWorkspaceInboxWindowFilter::Inbox).remove(0);
    assert_eq!(
        item.suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Failed
    );
    assert_eq!(item.suggestion_error.as_deref(), Some("Model unavailable"));
}

fn set_important(module: &ProjectWorkspaceModule, id: &str, important: bool) {
    apply_host(
        module,
        &format!("important:{id}:{important}"),
        ProjectWorkspaceIntent::SetInboxEntryImportant {
            page_id: format!("page:{id}"),
            important,
        },
    );
}

fn important_ids(summary: &ProjectWorkspaceInboxSummary) -> Vec<&str> {
    summary
        .important
        .iter()
        .map(|message| message.page_id.as_str())
        .collect()
}

#[test]
fn important_messages_stay_findable_while_they_wait_in_their_own_inbox() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "plan", "Plan the quarter before the week fills up");
    send(module, "lunch", "Book lunch");
    send(module, "pricing", "Rethink onboarding pricing");
    send_to(module, "board", "Tidy the Board columns", Some(PROJECT));
    assert_eq!(summary(module).important_count, 0);

    set_important(module, "pricing", true);
    set_important(module, "plan", true);
    set_important(module, "board", true);
    let library = summary(module);
    assert_eq!(library.important_count, 2);
    // Oldest first: the message that has waited longest leads.
    assert_eq!(important_ids(&library), ["page:plan", "page:pricing"]);
    assert_eq!(
        library.important[0].title,
        "Plan the quarter before the week fills up"
    );
    let marked = window(module, ProjectWorkspaceInboxWindowFilter::Inbox)
        .into_iter()
        .filter(|item| item.important)
        .map(|item| item.page_id)
        .collect::<Vec<_>>();
    assert_eq!(marked, ["page:pricing", "page:plan"]);
    // Each Inbox points only at its own important messages.
    assert_eq!(
        important_ids(&summary_in(module, project_scope())),
        ["page:board"]
    );

    // Handling a message takes it off the list; returning it brings the mark back with it.
    apply_host(
        module,
        "keep:plan",
        ProjectWorkspaceIntent::KeepInboxEntries {
            page_ids: vec!["page:plan".into()],
        },
    );
    assert_eq!(important_ids(&summary(module)), ["page:pricing"]);
    assert!(window(module, ProjectWorkspaceInboxWindowFilter::Processed)[0].important);
    apply_host(
        module,
        "return:plan",
        ProjectWorkspaceIntent::ReturnInboxMessages {
            page_ids: vec!["page:plan".into()],
        },
    );
    assert_eq!(
        important_ids(&summary(module)),
        ["page:pricing", "page:plan"]
    );

    set_important(module, "pricing", false);
    // Repeating a mark changes nothing.
    set_important(module, "plan", true);
    let library = summary(module);
    assert_eq!(library.important_count, 1);
    assert_eq!(important_ids(&library), ["page:plan"]);
}

#[test]
fn user_dispatch_to_a_started_chat_carries_its_thread() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    create_session_thread(
        module,
        "target",
        "session:target",
        "thread:target",
        Some("project:default"),
        1,
    );
    send(module, "follow-up", "Also cover the empty state");
    apply_host(
        module,
        "dispatch:follow-up",
        ProjectWorkspaceIntent::DispatchInboxEntries {
            expected_store_epoch: "epoch-1".into(),
            basis: pages_basis(module, vec!["page:follow-up".into()]),
            execution_selection: Some(selection()),
            proposal_id: "proposal:manual".into(),
            page_ids: vec!["page:follow-up".into()],
            action: ProjectWorkspaceInboxDispatchAction::SendToChat {
                skills: vec![],
                additions: vec![],
                session_id: "session:target".into(),
                prompt: "Also cover the empty state".into(),
            },
            session_id: None,
        },
    );
    let ProjectWorkspaceReadValue::InboxDispatchOutbox { dispatches } = read_host(
        module,
        ProjectWorkspaceRead::InboxDispatchOutbox { limit: 16 },
    ) else {
        panic!("outbox");
    };
    assert_eq!(dispatches[0].thread_id.as_deref(), Some("thread:target"));
    let item = window_in(
        module,
        project_scope(),
        ProjectWorkspaceInboxWindowFilter::Processed,
    )
    .remove(0);
    let proposal = item.proposal.expect("manual dispatch");
    assert_eq!(proposal.origin, ProjectWorkspaceInboxProposalOrigin::User);
    assert_eq!(
        proposal.state,
        ProjectWorkspaceInboxProposalState::Dispatching
    );
    assert_eq!(
        proposal.chat.map(|chat| chat.display_title),
        Some("thread:target".to_owned())
    );

    apply_host(
        module,
        "fail:follow-up",
        ProjectWorkspaceIntent::FailInboxDispatch {
            expected_revision: dispatches[0].revision,
            message_id: dispatches[0].message_id.clone(),
            failure_kind:
                nodex_core_contracts::inbox::ProjectWorkspaceInboxFailureKind::Unavailable,
            proposal_id: "proposal:manual".into(),
            message: "Chat is busy".into(),
        },
    );
    apply_host(
        module,
        "retry:follow-up",
        ProjectWorkspaceIntent::RetryInboxDispatch {
            proposal_id: "proposal:manual".into(),
        },
    );
    assert_eq!(summary_in(module, project_scope()).dispatching_count, 1);
}

#[test]
fn confirming_a_move_owns_the_library_relocation() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "task", "Add keyboard shortcuts to the Board");
    let entry = pending(module).remove(0);
    propose(
        module,
        "proposal:move",
        &entry,
        ProjectWorkspaceInboxDispatchAction::MoveToProject {
            project_id: "project:default".into(),
        },
    );
    apply_host(
        module,
        "confirm:move",
        ProjectWorkspaceIntent::ConfirmInboxDispatch {
            skill_invocations: vec![],
            confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::User,
            expected_store_epoch: "epoch-1".into(),
            basis: proposal_basis(module, "proposal:move"),
            execution_selection: None,
            proposal_id: "proposal:move".into(),
            expected_revision: 1,
            action: None,
            session_id: None,
        },
    );
    let item = window_in(
        module,
        project_scope(),
        ProjectWorkspaceInboxWindowFilter::Processed,
    )
    .remove(0);
    assert_eq!(item.page_status.unwrap().id, "plan");
}

#[test]
fn agents_capture_authenticated_provenance_with_a_replay_safe_turn_cap() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    create_session_thread(
        module,
        "source",
        "session:source",
        "thread:source",
        Some("project:default"),
        1,
    );
    super::test_support::apply(
        module,
        "admit:write",
        ProjectWorkspaceIntent::AdmitTurnAuthority {
            thread_id: "thread:source".into(),
            turn_id: "write".into(),
            root_thread_id: "thread:source".into(),
            actor_project_id: Some("project:default".into()),
        },
    );
    let command = |turn: &str, id: &str| ProjectWorkspaceIntent::AgentCommand {
        provenance: Box::new(AgentTurnProvenance {
            profile_id: "profile-1".into(),
            authority: ProjectWorkspaceTurnAuthority {
                thread_id: "thread:source".into(),
                turn_id: turn.into(),
                root_thread_id: "thread:source".into(),
                actor_project_id: Some("project:default".into()),
                library_id: "library-1".into(),
                store_epoch: "epoch-1".into(),
                runtime: None,
            },
        }),
        intent: Box::new(ProjectWorkspaceIntent::SendInboxMessage {
            require_confirmation: false,
            suggest_on_request: false,
            agent: None,
            start: None,
            reply_to_page_id: None,
            expected_store_epoch: None,
            page_id: format!("page:{id}"),
            document_id: format!("document:{id}"),
            body: "The settings buttons are missing accessible labels".into(),
            title: Some("Label the  settings buttons".into()),
            project_id: None,
        }),
    };
    let agent = BoundModuleContext {
        adapter: AdapterKind::Agent,
        ..context()
    };
    module
        .apply(&agent, request("agent:write", command("write", "agent")))
        .expect("Agent Inbox drop");
    // The Turn works in the default Project, so its message waits beside that Project's Inbox,
    // and asks for no advice of its own.
    assert!(window(module, ProjectWorkspaceInboxWindowFilter::FollowUps).is_empty());
    assert!(
        window_in(
            module,
            project_scope(),
            ProjectWorkspaceInboxWindowFilter::Inbox
        )
        .is_empty()
    );
    assert!(pending(module).is_empty());
    let item = window_in(
        module,
        project_scope(),
        ProjectWorkspaceInboxWindowFilter::FollowUps,
    )
    .remove(0);
    assert_eq!(item.scope, project_scope());
    // A sender's own title is final.
    assert_eq!(item.title, "Label the settings buttons");
    assert_eq!(
        item.body,
        "The settings buttons are missing accessible labels"
    );
    assert_eq!(
        item.source,
        ProjectWorkspaceInboxSource::Agent {
            session_id: Some("session:source".into()),
            thread_id: Some("thread:source".into()),
            run_id: Some("write".into()),
            project_id: Some("project:default".into()),
            label: "thread:source".into(),
        }
    );

    let cap = super::inbox::MAX_AGENT_MESSAGES_PER_TURN;
    for index in 1..cap {
        module
            .apply(
                &agent,
                request(
                    &format!("agent:write:{index}"),
                    command("write", &format!("agent-{index}")),
                ),
            )
            .expect("Agent Inbox drop within the Turn cap");
    }
    assert_eq!(
        module
            .apply(&agent, request("agent:over", command("write", "over")))
            .expect_err("Turn cap")
            .code,
        CoreErrorCode::ResourceExhausted
    );
    let replay = module
        .apply(&agent, request("agent:write", command("write", "agent")))
        .expect("an idempotent replay is not a new message");
    assert!(replay.committed.receipt.mutation.duplicate);
    assert_eq!(
        window_in(
            module,
            project_scope(),
            ProjectWorkspaceInboxWindowFilter::FollowUps
        )
        .len(),
        usize::try_from(cap).expect("cap")
    );
}

#[test]
fn command_line_sends_are_labeled_with_their_project() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    let command_line = |project: bool| BoundModuleContext {
        adapter: AdapterKind::NativeCli,
        project_id: if project { context().project_id } else { None },
        ..context()
    };
    let intent = |id: &str| ProjectWorkspaceIntent::SendInboxMessage {
        require_confirmation: false,
        suggest_on_request: false,
        agent: None,
        start: None,
        reply_to_page_id: None,
        expected_store_epoch: None,
        page_id: format!("page:{id}"),
        document_id: format!("document:{id}"),
        body: "Benchmark search on the large fixture".into(),
        title: None,
        project_id: None,
    };
    module
        .apply(
            &command_line(false),
            request("cli:library", intent("library")),
        )
        .expect("Library-wide command line send");
    module
        .apply(
            &command_line(true),
            request("cli:project", intent("project")),
        )
        .expect("Project-scoped command line send");
    let project_items = window_in(
        module,
        project_scope(),
        ProjectWorkspaceInboxWindowFilter::FollowUps,
    );
    assert_eq!(project_items.len(), 1);
    let ProjectWorkspaceInboxSource::CommandLine {
        project_id: Some(project_id),
        label,
    } = &project_items[0].source
    else {
        panic!("Project-scoped source: {:?}", project_items[0].source);
    };
    assert_eq!(project_id, PROJECT);
    // The Project's Follow-ups already names the Project.
    assert_eq!(label, "Command line");
    let library_items = window(module, ProjectWorkspaceInboxWindowFilter::FollowUps);
    assert_eq!(library_items.len(), 1);
    assert_eq!(
        library_items[0].source,
        ProjectWorkspaceInboxSource::CommandLine {
            project_id: None,
            label: "Command line".into(),
        }
    );

    let read = module
        .read(
            &command_line(true),
            ModuleReadRequest {
                contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                read: ProjectWorkspaceRead::InboxSummary {
                    scope: ProjectWorkspaceInboxScope::Library,
                },
            },
        )
        .expect("command line reads the current Profile Inbox");
    let ProjectWorkspaceReadValue::InboxSummary { summary } = read.value else {
        panic!("summary")
    };
    assert_eq!((summary.entry_count, summary.follow_ups_count), (0, 1));
    set_status_in_context(&workspace, &command_line(true), "page:project", "plan");
    assert_eq!(
        window_in(
            module,
            project_scope(),
            ProjectWorkspaceInboxWindowFilter::Processed
        )[0]
        .page_id,
        "page:project"
    );
}

#[test]
fn routing_context_is_bounded_to_active_targets() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    create_session_thread(
        module,
        "recent",
        "session:recent",
        "thread:recent",
        Some("project:default"),
        5,
    );
    send(module, "ctx", "Where should this go?");
    let ProjectWorkspaceReadValue::InboxDispatchContext { context } = read_host(
        module,
        ProjectWorkspaceRead::InboxDispatchContext {
            page_ids: vec!["page:ctx".into()],
        },
    ) else {
        panic!("context");
    };
    assert_eq!(context.entries.len(), 1);
    assert_eq!(context.entries[0].body, "Where should this go?");
    assert_eq!(
        context
            .projects
            .iter()
            .map(|project| project.project_id.as_str())
            .collect::<Vec<_>>(),
        vec!["project:default"]
    );
    assert_eq!(context.sessions[0].session_id, "session:recent");
}

#[test]
fn routing_context_includes_ordered_project_sources_and_empty_rootless_projects() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    let source_roots = vec![
        nodex_platform::fixture_path!("/workspace/z-primary").to_owned(),
        nodex_platform::fixture_path!("/workspace/a-secondary").to_owned(),
        nodex_platform::fixture_path!("/workspace/m-tertiary").to_owned(),
    ];
    apply_host(
        module,
        "create:source-project",
        ProjectWorkspaceIntent::CreateProject {
            project_id: "project:sources".into(),
            name: "Sources".into(),
            description: String::new(),
            appearance: None,
            source_roots: source_roots.clone(),
            page_key_prefix: None,
        },
    );
    for (id, project_id) in [("sources", "project:sources"), ("rootless", PROJECT)] {
        send_to(module, id, "Where should this go?", Some(project_id));
        let ProjectWorkspaceReadValue::InboxDispatchContext { context } = read_host(
            module,
            ProjectWorkspaceRead::InboxDispatchContext {
                page_ids: vec![format!("page:{id}")],
            },
        ) else {
            panic!("context");
        };
        assert_eq!(context.projects.len(), 1);
        assert_eq!(context.projects[0].project_id, project_id);
        let expected = if project_id == PROJECT {
            Vec::new()
        } else {
            source_roots.clone()
        };
        assert_eq!(context.projects[0].sources, expected);
    }
    send(module, "library-sources", "Where should this go?");
    let ProjectWorkspaceReadValue::InboxDispatchContext { context } = read_host(
        module,
        ProjectWorkspaceRead::InboxDispatchContext {
            page_ids: vec!["page:library-sources".into()],
        },
    ) else {
        panic!("context");
    };
    assert_eq!(context.projects.len(), 2);
    let sources = context
        .projects
        .into_iter()
        .map(|project| (project.project_id, project.sources))
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(sources["project:sources"], source_roots);
    assert!(sources[PROJECT].is_empty());
}

#[test]
fn provisional_titles_are_short_labels_of_the_opening_words() {
    use super::inbox::provisional_title;
    assert_eq!(provisional_title("  Fix   the flicker "), "Fix the flicker");
    assert_eq!(
        provisional_title(
            "Compare how three assistants onboard new users and write a one-page summary"
        ),
        "Compare how three assistants onboard new users…"
    );
    // A cut that lands on the end of a sentence reads as one ellipsis.
    assert_eq!(
        provisional_title(
            "Revisit the pricing page copy in three days. With the photo from the workshop."
        ),
        "Revisit the pricing page copy in three days…"
    );
    // Wide characters count twice, so a Chinese label stays about as wide as an English one.
    assert_eq!(
        provisional_title("首页现在看起来像开发者工具，也许应该更像一个个人助理，你觉得呢"),
        "首页现在看起来像开发者工具，也许应该更像一个个人…"
    );
}

#[test]
fn deleting_a_message_erases_it_and_every_suggestion_that_names_it() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(
        module,
        "secret",
        "Use the key sk-live-0123456789 for staging",
    );
    send(module, "sibling", "Also rotate the staging credentials");
    let entries = pending(module);
    // One grouped suggestion covers both messages and quotes the secret.
    apply_proposal(
        module,
        "propose:group",
        TestProposal {
            proposal_id: "proposal:group".into(),
            page_ids: entries.iter().map(|entry| entry.page_id.clone()).collect(),
            basis: entries.iter().map(|entry| entry.basis.clone()).collect(),
            action: ProjectWorkspaceInboxDispatchAction::NewChat {
                skills: vec![],
                additions: vec![],
                project_id: None,
                prompt: "Configure staging with sk-live-0123456789".into(),
                agent: None,
            },
            entry_kind: Some(ProjectWorkspaceInboxEntryKind::Todo),
            summary: "Set up staging with the key".into(),
            rationale: None,
            produced_by: Some("Test".into()),
        },
    )
    .unwrap();
    // An edit burst that has not become a revision yet must not outlive the erasure either.
    workspace
        .kernel
        .writer()
        .call(|connection| {
            connection.execute(
                "INSERT INTO document_revision_sessions( \
                   document_id, generation, dirty_head_seq, burst_started_at, last_edit_at, \
                   client_session_id \
                 ) VALUES ('document:secret', 1, 1, ?1, ?1, 'renderer:editor')",
                [super::test_support::NOW],
            )?;
            Ok(())
        })
        .expect("open edit burst");
    apply_host(
        module,
        "delete:secret",
        ProjectWorkspaceIntent::DeleteInboxMessages {
            page_ids: vec!["page:secret".into()],
        },
    );

    let items = window(module, ProjectWorkspaceInboxWindowFilter::Inbox);
    assert_eq!(
        items
            .iter()
            .map(|item| item.page_id.as_str())
            .collect::<Vec<_>>(),
        vec!["page:sibling"]
    );
    // The sibling loses the suggestion that quoted the secret and waits for a new one.
    assert!(items[0].proposal.is_none());
    assert_eq!(
        items[0].suggestion_state,
        ProjectWorkspaceInboxSuggestionState::None
    );
    assert!(window(module, ProjectWorkspaceInboxWindowFilter::Processed).is_empty());
    assert_eq!(count(&workspace, "SELECT count(*) FROM inbox_proposals"), 0);
    assert_eq!(
        count(
            &workspace,
            "SELECT count(*) FROM blocks WHERE id = 'page:secret' AND lifecycle = 'deleted'"
        ),
        1
    );
    assert_eq!(
        count(
            &workspace,
            "SELECT count(*) FROM document_versions WHERE document_id = 'document:secret'"
        ),
        0
    );
    assert_eq!(
        count(
            &workspace,
            "SELECT count(*) FROM block_erasure_requests WHERE root_block_id = 'page:secret'"
        ),
        1
    );

    // Privacy erasure bypasses ordinary trash retention while preserving the transaction.
    workspace
        .kernel
        .writer()
        .call(|connection| {
            crate::document::run_block_retention_pass(connection, 10_000)?;
            Ok(())
        })
        .expect("block retention");
    for sql in [
        "SELECT count(*) FROM blocks WHERE id = 'page:secret'",
        "SELECT count(*) FROM documents WHERE id = 'document:secret'",
        "SELECT count(*) FROM document_updates WHERE document_id = 'document:secret'",
        "SELECT count(*) FROM document_materializations WHERE document_id = 'document:secret'",
        "SELECT count(*) FROM block_erasure_requests",
    ] {
        assert_eq!(count(&workspace, sql), 0, "{sql}");
    }
    assert_eq!(
        count(
            &workspace,
            "SELECT count(*) FROM blocks WHERE id = 'page:sibling'"
        ),
        1
    );
}

#[test]
fn deleting_keeps_handled_neighbours_handled_and_refuses_filed_pages() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "a", "Survey onboarding flows");
    send(module, "b", "Include the empty states");
    apply_host(
        module,
        "dispatch:ab",
        ProjectWorkspaceIntent::DispatchInboxEntries {
            expected_store_epoch: "epoch-1".into(),
            basis: pages_basis(module, vec!["page:a".into(), "page:b".into()]),
            execution_selection: Some(selection()),
            proposal_id: "proposal:ab".into(),
            page_ids: vec!["page:a".into(), "page:b".into()],
            action: ProjectWorkspaceInboxDispatchAction::NewChat {
                skills: vec![],
                additions: vec![],
                project_id: None,
                prompt: "Survey onboarding flows and their empty states".into(),
                agent: None,
            },
            session_id: Some("session:ab".into()),
        },
    );
    let delivery = outbox(module).remove(0);
    apply_host(
        module,
        "complete:ab",
        ProjectWorkspaceIntent::CompleteInboxDispatch {
            proposal_id: delivery.proposal_id,
            expected_revision: delivery.revision,
            message_id: delivery.message_id,
            unavailable_skill_names: vec![],
            dispatched_thread_id: Some("thread:accepted".into()),
        },
    );
    apply_host(
        module,
        "delete:a",
        ProjectWorkspaceIntent::DeleteInboxMessages {
            page_ids: vec!["page:a".into()],
        },
    );
    // The other message was already dispatched, so it stays handled rather than resurfacing.
    let processed = window(module, ProjectWorkspaceInboxWindowFilter::Processed);
    assert_eq!(processed.len(), 1);
    assert_eq!(processed[0].page_id, "page:b");
    assert!(!processed[0].waiting);
    assert!(window(module, ProjectWorkspaceInboxWindowFilter::Inbox).is_empty());
    assert_eq!(
        apply_host_error(
            module,
            "delete:missing",
            ProjectWorkspaceIntent::DeleteInboxMessages {
                page_ids: vec!["page:a".into()],
            },
        ),
        CoreErrorCode::NotFound
    );
}

fn runtime_session(module: &ProjectWorkspaceModule) {
    apply_host(
        module,
        "runtime-session",
        ProjectWorkspaceIntent::CreateAgentRuntimeSession {
            pending_historical_run_id: None,
            agent_selection: None,
            decision_run: None,
            side_chat_source_session_id: None,
            session_id: "session:runtime-source".into(),
            project_id: Some("project:default".into()),
            title: "Background work".into(),
            initial_page_ids: vec![],
            runtime_id: "runtime:inbox".into(),
            runtime_thread_id: "thread:runtime-root".into(),
            launch_request_id: "launch:runtime-source".into(),
        },
    );
}

fn agent_send(
    module: &ProjectWorkspaceModule,
    provenance: &AgentTurnProvenance,
    id: &str,
) -> Result<super::ProjectWorkspaceApplyOutcome, nodex_core_contracts::CoreError> {
    module.apply(
        &BoundModuleContext {
            adapter: AdapterKind::Agent,
            ..context()
        },
        request(
            &format!("runtime-send:{id}"),
            ProjectWorkspaceIntent::AgentCommand {
                provenance: Box::new(provenance.clone()),
                intent: Box::new(ProjectWorkspaceIntent::SendInboxMessage {
                    require_confirmation: false,
                    suggest_on_request: false,
                    agent: None,
                    start: None,
                    reply_to_page_id: None,
                    expected_store_epoch: None,
                    page_id: format!("page:{id}"),
                    document_id: format!("document:{id}"),
                    body: "A background result".into(),
                    title: None,
                    project_id: None,
                }),
            },
        ),
    )
}

fn runtime_provenance(
    thread_id: &str,
    turn_id: &str,
    turn_kind: nodex_core_contracts::workspace::ProjectWorkspaceAgentRuntimeTurnKind,
) -> AgentTurnProvenance {
    AgentTurnProvenance {
        profile_id: "profile-1".into(),
        authority: ProjectWorkspaceTurnAuthority {
            thread_id: thread_id.into(),
            turn_id: turn_id.into(),
            root_thread_id: "thread:runtime-root".into(),
            actor_project_id: Some("project:default".into()),
            library_id: "library-1".into(),
            store_epoch: "epoch-1".into(),
            runtime: Some(
                nodex_core_contracts::workspace::ProjectWorkspaceAgentRuntimeAuthority {
                    session_id: "session:runtime-source".into(),
                    runtime_id: "runtime:inbox".into(),
                    turn_kind,
                },
            ),
        },
    }
}

#[test]
fn runtime_child_capture_uses_its_bound_session_and_run_after_other_sessions_start() {
    use nodex_core_contracts::workspace::ProjectWorkspaceAgentRuntimeTurnKind;
    let workspace = seeded_workspace();
    let module = &workspace.module;
    runtime_session(module);
    let provenance = runtime_provenance(
        "thread:child-without-sidebar-session",
        "run:child",
        ProjectWorkspaceAgentRuntimeTurnKind::Run,
    );
    create_session_thread(module, "other", "session:other", "thread:other", None, 2);
    agent_send(module, &provenance, "runtime-child")
        .expect("child can capture while another Session runs");
    // The Session belongs to a Project, so its Agent's message waits in that Project's Follow-ups.
    let item = window_in(
        module,
        project_scope(),
        ProjectWorkspaceInboxWindowFilter::FollowUps,
    )
    .remove(0);
    assert_eq!(
        item.source,
        ProjectWorkspaceInboxSource::Agent {
            session_id: Some("session:runtime-source".into()),
            thread_id: Some("thread:child-without-sidebar-session".into()),
            run_id: Some("run:child".into()),
            project_id: Some("project:default".into()),
            label: "Background work".into()
        }
    );
    for i in 1..super::inbox::MAX_AGENT_MESSAGES_PER_TURN {
        agent_send(module, &provenance, &format!("runtime-child:{i}")).expect("within cap");
    }
    assert_eq!(
        agent_send(module, &provenance, "runtime-over")
            .expect_err("one Run keeps one capture budget across engine restarts")
            .code,
        CoreErrorCode::ResourceExhausted
    );
    assert!(
        agent_send(module, &provenance, "runtime-child")
            .unwrap()
            .committed
            .receipt
            .mutation
            .duplicate
    );
    apply_host(
        module,
        "runtime-delete",
        ProjectWorkspaceIntent::DeleteSession {
            session_id: "session:runtime-source".into(),
        },
    );
    assert_eq!(
        agent_send(module, &provenance, "runtime-stale")
            .expect_err("a deleted Session ends its executions")
            .code,
        CoreErrorCode::Unauthorized
    );
}

#[test]
fn native_connection_capture_keeps_unknown_run_empty_with_its_own_budget() {
    use nodex_core_contracts::workspace::ProjectWorkspaceAgentRuntimeTurnKind;
    let workspace = seeded_workspace();
    let module = &workspace.module;
    runtime_session(module);
    let provenance = runtime_provenance(
        "thread:acp-child",
        "connection:one",
        ProjectWorkspaceAgentRuntimeTurnKind::NativeConnection,
    );
    agent_send(module, &provenance, "native-unknown").expect("native caller");
    let ProjectWorkspaceInboxSource::Agent {
        session_id,
        thread_id,
        run_id,
        ..
    } = window_in(
        module,
        project_scope(),
        ProjectWorkspaceInboxWindowFilter::FollowUps,
    )
    .remove(0)
    .source
    else {
        panic!("source")
    };
    assert_eq!(session_id.as_deref(), Some("session:runtime-source"));
    assert_eq!(thread_id.as_deref(), Some("thread:acp-child"));
    assert_eq!(run_id, None);
    for i in 1..super::inbox::MAX_AGENT_MESSAGES_PER_TURN {
        agent_send(module, &provenance, &format!("native:{i}")).expect("connection cap");
    }
    assert_eq!(
        agent_send(module, &provenance, "native-over")
            .unwrap_err()
            .code,
        CoreErrorCode::ResourceExhausted
    );
    let next_connection = runtime_provenance(
        "thread:acp-child",
        "connection:two",
        ProjectWorkspaceAgentRuntimeTurnKind::NativeConnection,
    );
    agent_send(module, &next_connection, "native-next").expect("a new connection has its own cap");
}

#[test]
fn session_follow_ups_track_the_agents_messages_after_routing() {
    use nodex_core_contracts::inbox::{ProjectWorkspaceInboxFailureKind, SessionFollowUpState::*};
    use nodex_core_contracts::workspace::ProjectWorkspaceAgentRuntimeTurnKind::Run;

    let workspace = seeded_workspace();
    let module = &workspace.module;
    let origin = "session:runtime-source";
    runtime_session(module);
    let provenance = runtime_provenance("thread:runtime-root", "run:follow-ups", Run);
    for id in ["erase", "done", "notes", "held", "continue"] {
        agent_send(module, &provenance, id).unwrap();
    }
    send_to(module, "user", "User message", Some(PROJECT));
    module
        .apply(
            &BoundModuleContext {
                adapter: AdapterKind::NativeCli,
                ..context()
            },
            request(
                "cli:follow-ups",
                ProjectWorkspaceIntent::SendInboxMessage {
                    require_confirmation: false,
                    suggest_on_request: false,
                    agent: None,
                    start: None,
                    reply_to_page_id: None,
                    expected_store_epoch: None,
                    page_id: "page:cli".into(),
                    document_id: "document:cli".into(),
                    body: "Command line message".into(),
                    title: None,
                    project_id: None,
                },
            ),
        )
        .unwrap();
    apply_host(
        module,
        "other:follow-ups",
        ProjectWorkspaceIntent::CreateAgentRuntimeSession {
            pending_historical_run_id: None,
            agent_selection: None,
            decision_run: None,
            side_chat_source_session_id: None,
            session_id: "session:other".into(),
            project_id: Some(PROJECT.into()),
            title: "Another chat".into(),
            initial_page_ids: vec![],
            runtime_id: "runtime:inbox".into(),
            runtime_thread_id: "thread:other".into(),
            launch_request_id: "launch:other".into(),
        },
    );
    let mut other = runtime_provenance("thread:other", "run:other", Run);
    other.authority.root_thread_id = "thread:other".into();
    other.authority.runtime.as_mut().unwrap().session_id = "session:other".into();
    agent_send(module, &other, "other").unwrap();

    let follow_ups = |reader: &BoundModuleContext, session_id: &str| {
        let snapshot = module
            .read(
                reader,
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read: ProjectWorkspaceRead::SessionFollowUps {
                        session_id: session_id.into(),
                    },
                },
            )
            .expect("Session follow-ups");
        assert_eq!(snapshot.store_epoch, StoreEpoch("epoch-1".into()));
        let ProjectWorkspaceReadValue::SessionFollowUps { items } = snapshot.value else {
            panic!("Session follow-ups");
        };
        items
    };
    let current = || follow_ups(&host(), origin);
    let initial = current();
    assert_eq!(
        initial
            .iter()
            .map(|item| item.page_id.as_str())
            .collect::<Vec<_>>(),
        [
            "page:continue",
            "page:held",
            "page:notes",
            "page:done",
            "page:erase"
        ]
    );
    assert!(initial.iter().all(|item| item.state == Waiting));
    assert_eq!(
        follow_ups(&host(), "session:other")[0].page_id,
        "page:other"
    );
    let remote = enroll_remote_member(&workspace, "Another Member");
    assert!(follow_ups(&remote, origin).is_empty());

    let first = &initial[0];
    let inbox = window_in(
        module,
        project_scope(),
        ProjectWorkspaceInboxWindowFilter::FollowUps,
    )
    .into_iter()
    .find(|item| item.page_id == first.page_id)
    .expect("The message is waiting in its Project's Follow-ups");
    assert_eq!(first.run_id.as_deref(), Some("run:follow-ups"));
    assert_eq!(first.page_key, inbox.page_key);
    assert_eq!(first.title, inbox.title);
    assert_eq!(first.submitted_at, inbox.submitted_at);
    assert_eq!(first.status, inbox.page_status);
    assert_eq!(first.basis, inbox.basis);

    let until = "2099-01-01T00:00:00.000Z";
    apply_host(
        module,
        "snooze:follow-up",
        ProjectWorkspaceIntent::SetInboxSnooze {
            page_ids: vec![first.page_id.clone()],
            until: until.into(),
        },
    );
    assert_eq!(
        current()[0].state,
        Snoozed {
            until: Some(until.into())
        }
    );
    apply_host(
        module,
        "wake:follow-up",
        ProjectWorkspaceIntent::WakeInboxEntries {
            page_ids: vec![first.page_id.clone()],
        },
    );
    assert_eq!(current()[0].state, Waiting);

    let proposal_id = "proposal:continue";
    apply_host(
        module,
        "continue:here",
        ProjectWorkspaceIntent::DispatchInboxEntries {
            expected_store_epoch: "epoch-1".into(),
            basis: vec![first.basis.clone()],
            execution_selection: Some(selection()),
            proposal_id: proposal_id.into(),
            page_ids: vec![first.page_id.clone()],
            action: ProjectWorkspaceInboxDispatchAction::SendToChat {
                skills: vec![],
                additions: vec![],
                session_id: origin.into(),
                prompt: "Continue here".into(),
            },
            session_id: None,
        },
    );
    let delivering = Delivering {
        session_id: origin.into(),
    };
    assert_eq!(current()[0].state, delivering);
    let work = outbox(module).remove(0);
    apply_host(
        module,
        "fail:continue",
        ProjectWorkspaceIntent::FailInboxDispatch {
            proposal_id: proposal_id.into(),
            expected_revision: work.revision,
            message_id: work.message_id,
            failure_kind: ProjectWorkspaceInboxFailureKind::Unavailable,
            message: "Chat is busy".into(),
        },
    );
    assert_eq!(
        current()[0].state,
        Failed {
            message: "Chat is busy".into()
        }
    );
    apply_host(
        module,
        "retry:continue",
        ProjectWorkspaceIntent::RetryInboxDispatch {
            proposal_id: proposal_id.into(),
        },
    );
    assert_eq!(current()[0].state, delivering);
    let work = outbox(module).remove(0);
    apply_host(
        module,
        "accept:continue",
        ProjectWorkspaceIntent::CompleteInboxDispatch {
            proposal_id: proposal_id.into(),
            expected_revision: work.revision,
            message_id: work.message_id,
            dispatched_thread_id: work.thread_id,
            unavailable_skill_names: vec![],
        },
    );

    keep(module, "page:held");
    apply_host(
        module,
        "notes:follow-up",
        ProjectWorkspaceIntent::DispatchInboxEntries {
            expected_store_epoch: "epoch-1".into(),
            basis: vec![initial[2].basis.clone()],
            execution_selection: None,
            proposal_id: "proposal:notes".into(),
            page_ids: vec!["page:notes".into()],
            action: ProjectWorkspaceInboxDispatchAction::SaveToNotes {
                parent_page_id: None,
            },
            session_id: None,
        },
    );
    apply_host(
        module,
        "done:follow-up",
        ProjectWorkspaceIntent::MarkInboxMessagesDone {
            page_ids: vec!["page:done".into()],
        },
    );
    apply_host(
        module,
        "erase:follow-up",
        ProjectWorkspaceIntent::DeleteInboxMessages {
            page_ids: vec!["page:erase".into()],
        },
    );
    let routed = current();
    assert_eq!(
        routed
            .iter()
            .map(|item| (item.page_id.as_str(), &item.state))
            .collect::<Vec<_>>(),
        [
            (
                "page:continue",
                &InChat {
                    session_id: origin.into()
                }
            ),
            ("page:held", &Held),
            ("page:notes", &Notes),
            ("page:done", &Done),
        ]
    );
    let todo = routed[1].status.as_ref().unwrap();
    assert_eq!((todo.id.as_str(), todo.label.as_str()), ("plan", "Todo"));
    assert_eq!(routed[2].status, None);
    assert_eq!(routed[3].status.as_ref().unwrap().id, "done");
}

#[test]
fn runtime_bound_chats_remain_suggestion_and_dispatch_targets() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    runtime_session(module);
    send(
        module,
        "runtime-target",
        "Continue the background investigation",
    );
    let ProjectWorkspaceReadValue::InboxDispatchContext { context } = read_host(
        module,
        ProjectWorkspaceRead::InboxDispatchContext {
            page_ids: vec!["page:runtime-target".into()],
        },
    ) else {
        panic!("context")
    };
    assert!(
        context
            .sessions
            .iter()
            .any(|session| session.session_id == "session:runtime-source")
    );
    let entry = pending(module).remove(0);
    propose(
        module,
        "proposal:runtime-target",
        &entry,
        ProjectWorkspaceInboxDispatchAction::SendToChat {
            skills: vec![],
            additions: vec![],
            session_id: "session:runtime-source".into(),
            prompt: "Continue".into(),
        },
    );
    assert_eq!(
        count(
            &workspace,
            "SELECT count(*) FROM inbox_proposals WHERE state='dispatching'"
        ),
        0
    );
    apply_host(
        module,
        "confirm:runtime-target",
        ProjectWorkspaceIntent::ConfirmInboxDispatch {
            skill_invocations: vec![],
            confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::User,
            expected_store_epoch: "epoch-1".into(),
            basis: proposal_basis(module, "proposal:runtime-target"),
            execution_selection: Some(selection()),
            proposal_id: "proposal:runtime-target".into(),
            expected_revision: 1,
            action: None,
            session_id: None,
        },
    );
    let ProjectWorkspaceReadValue::InboxDispatchOutbox { dispatches } = read_host(
        module,
        ProjectWorkspaceRead::InboxDispatchOutbox { limit: 8 },
    ) else {
        panic!("outbox")
    };
    assert_eq!(dispatches.len(), 1);
    assert_eq!(
        dispatches[0].thread_id.as_deref(),
        Some("thread:runtime-root")
    );
    let chat = window_in(
        module,
        project_scope(),
        ProjectWorkspaceInboxWindowFilter::Processed,
    )
    .remove(0)
    .proposal
    .unwrap()
    .chat
    .unwrap();
    assert_eq!(chat.thread_id.as_deref(), Some("thread:runtime-root"));
    // Its live status comes from the Runtime execution the chat names, not from Core.
    assert_eq!(chat.status, None);
    assert_eq!(
        chat.execution_ref
            .map(|execution| (execution.runtime_id, execution.thread_id)),
        Some(("runtime:inbox".into(), "thread:runtime-root".into()))
    );
    assert_eq!(
        linked_chats(&workspace, "page:runtime-target"),
        vec!["session:runtime-source"]
    );
}

fn page_parent(workspace: &TestWorkspace, page_id: &str) -> String {
    let page_id = page_id.to_owned();
    workspace
        .kernel
        .readers()
        .read_default(move |connection| {
            Ok(connection.query_row(
                "SELECT parent_id FROM pages WHERE block_id = ?1",
                [&page_id],
                |row| row.get::<_, String>(0),
            )?)
        })
        .expect("Page parent")
}

fn project_data_source(workspace: &TestWorkspace) -> String {
    workspace
        .kernel
        .readers()
        .read_default(|connection| {
            Ok(connection.query_row(
                "SELECT source.id FROM project_database_bindings binding \
                 JOIN data_sources source ON source.home_database_block_id = binding.database_block_id \
                 WHERE binding.project_id = 'project:default'",
                [],
                |row| row.get::<_, String>(0),
            )?)
        })
        .expect("Project Data Source")
}

fn counts(
    module: &ProjectWorkspaceModule,
) -> nodex_core_contracts::inbox::ProjectWorkspaceInboxCounts {
    let ProjectWorkspaceReadValue::InboxCounts { counts } =
        read_host(module, ProjectWorkspaceRead::InboxCounts)
    else {
        panic!("Inbox counts");
    };
    counts
}

#[test]
fn project_messages_become_project_pages_and_wait_in_the_project_inbox() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send_to(
        module,
        "idea",
        "Sidebar hover is too bright in dark mode",
        Some(PROJECT),
    );
    send(module, "loose", "Look into a weekly digest");

    // The Page is born in the Project's Database, so it is already on the Board.
    assert_eq!(
        page_parent(&workspace, "page:idea"),
        project_data_source(&workspace)
    );
    let project_items = window_in(
        module,
        project_scope(),
        ProjectWorkspaceInboxWindowFilter::Inbox,
    );
    assert_eq!(project_items.len(), 1);
    assert_eq!(project_items[0].page_id, "page:idea");
    assert_eq!(project_items[0].scope, project_scope());
    // Location is relative to the message's own Inbox, whose home is the Project's Database.
    assert_eq!(
        project_items[0].location,
        ProjectWorkspaceInboxLocation::Inbox
    );

    // Each Inbox shows and counts only its own messages.
    let library_items = window(module, ProjectWorkspaceInboxWindowFilter::Inbox);
    assert_eq!(library_items.len(), 1);
    assert_eq!(library_items[0].page_id, "page:loose");
    assert_eq!(summary_in(module, project_scope()).inbox_count, 1);
    assert_eq!(summary(module).inbox_count, 1);
    assert_eq!(
        counts(module).projects,
        vec![ProjectWorkspaceInboxProjectCount {
            project_id: PROJECT.into(),
            inbox_count: 1,
        }]
    );
    assert_eq!(counts(module).library_count, 2);

    // A Project's message can be erased from its own Inbox.
    apply_host(
        module,
        "delete:idea",
        ProjectWorkspaceIntent::DeleteInboxMessages {
            page_ids: vec!["page:idea".into()],
        },
    );
    assert!(counts(module).projects.is_empty());
}

#[test]
fn only_the_desktop_app_chooses_a_project_inbox() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    let command_line = BoundModuleContext {
        adapter: AdapterKind::NativeCli,
        project_id: None,
        ..context()
    };
    assert_eq!(
        module
            .apply(
                &command_line,
                request(
                    "cli:choose",
                    ProjectWorkspaceIntent::SendInboxMessage {
                        require_confirmation: false,
                        suggest_on_request: false,
                        agent: None,
                        start: None,
                        reply_to_page_id: None,
                        expected_store_epoch: None,
                        page_id: "page:cli".into(),
                        document_id: "document:cli".into(),
                        body: "Choose for me".into(),
                        title: None,
                        project_id: Some(PROJECT.into()),
                    },
                ),
            )
            .expect_err("command line chooses an Inbox")
            .code,
        CoreErrorCode::Unauthorized
    );
    assert_eq!(
        apply_host_error(
            module,
            "send:missing",
            ProjectWorkspaceIntent::SendInboxMessage {
                require_confirmation: false,
                suggest_on_request: false,
                agent: None,
                start: None,
                reply_to_page_id: None,
                expected_store_epoch: None,
                page_id: "page:missing".into(),
                document_id: "document:missing".into(),
                body: "Nowhere".into(),
                title: None,
                project_id: Some("project:missing".into()),
            },
        ),
        CoreErrorCode::NotFound
    );
}

#[test]
fn filing_moves_the_handled_message_into_the_destination_inbox() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "task", "Document the capture shortcut");
    let entry = pending(module).remove(0);
    propose(
        module,
        "proposal:file",
        &entry,
        ProjectWorkspaceInboxDispatchAction::MoveToProject {
            project_id: PROJECT.into(),
        },
    );
    apply_host(
        module,
        "confirm:file",
        ProjectWorkspaceIntent::ConfirmInboxDispatch {
            skill_invocations: vec![],
            confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::User,
            expected_store_epoch: "epoch-1".into(),
            basis: proposal_basis(module, "proposal:file"),
            execution_selection: Some(selection()),
            proposal_id: "proposal:file".into(),
            expected_revision: 1,
            action: None,
            session_id: None,
        },
    );
    assert!(window(module, ProjectWorkspaceInboxWindowFilter::Inbox).is_empty());
    let history = window_in(
        module,
        project_scope(),
        ProjectWorkspaceInboxWindowFilter::Processed,
    );
    assert_eq!(history.len(), 1);
    assert!(!history[0].waiting);
    assert_eq!(history[0].scope, project_scope());
    let ProjectWorkspaceInboxLocation::Database { project_id, .. } = &history[0].location else {
        panic!("Filed location: {:?}", history[0].location);
    };
    assert_eq!(project_id.as_deref(), Some(PROJECT));
    // Filed is triaged: the Page waits on the Project's Board as planned work.
    assert_eq!(status_of(&workspace, "page:task").as_deref(), Some("plan"));
    // Filing is the decision; it does not open again in the Project.
    assert!(
        window_in(
            module,
            project_scope(),
            ProjectWorkspaceInboxWindowFilter::Inbox
        )
        .is_empty()
    );

    // Return to Inbox restores Triage in the Page’s current Project.
    apply_host(
        module,
        "reopen:file",
        ProjectWorkspaceIntent::ReturnInboxMessages {
            page_ids: vec!["page:task".into()],
        },
    );
    let reopened = window_in(
        module,
        project_scope(),
        ProjectWorkspaceInboxWindowFilter::Inbox,
    )
    .remove(0);
    assert_eq!(reopened.page_id, "page:task");
    assert!(reopened.proposal.is_none());
    assert_eq!(
        status_of(&workspace, "page:task").as_deref(),
        Some("triage")
    );
}

#[test]
fn filing_by_hand_moves_and_records_the_pages_atomically() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "task", "Document the capture shortcut");
    let file = || ProjectWorkspaceIntent::DispatchInboxEntries {
        expected_store_epoch: "epoch-1".into(),
        basis: pages_basis(module, vec!["page:task".into()]),
        execution_selection: Some(selection()),
        proposal_id: "proposal:by-hand".into(),
        page_ids: vec!["page:task".into()],
        action: ProjectWorkspaceInboxDispatchAction::MoveToProject {
            project_id: PROJECT.into(),
        },
        session_id: None,
    };
    let filed = module
        .apply(&host(), request("file:by-hand", file()))
        .unwrap();
    assert!(filed.committed.value.inbox_notes.is_none());
    assert!(window(module, ProjectWorkspaceInboxWindowFilter::Inbox).is_empty());
    assert!(
        !window_in(
            module,
            project_scope(),
            ProjectWorkspaceInboxWindowFilter::Processed
        )[0]
        .waiting
    );
}

fn activity_in(
    module: &ProjectWorkspaceModule,
    scope: ProjectWorkspaceInboxScope,
    filter: nodex_core_contracts::sources::ActivityFilter,
) -> Vec<nodex_core_contracts::sources::ActivityRow> {
    let ProjectWorkspaceReadValue::ActivityWindow { rows } = read_host(
        module,
        ProjectWorkspaceRead::ActivityWindow {
            scope,
            filter,
            window: CollectionWindowRequest {
                after: None,
                first: Some(100),
            },
        },
    ) else {
        panic!("Activity window");
    };
    rows.items
}

fn confirm_proposal(module: &ProjectWorkspaceModule, proposal_id: &str, session: Option<&str>) {
    apply_host(
        module,
        &format!("confirm:{proposal_id}"),
        ProjectWorkspaceIntent::ConfirmInboxDispatch {
            skill_invocations: vec![],
            confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::User,
            expected_store_epoch: "epoch-1".into(),
            basis: proposal_basis(module, proposal_id),
            execution_selection: Some(selection()),
            proposal_id: proposal_id.into(),
            expected_revision: 1,
            action: None,
            session_id: session.map(str::to_owned),
        },
    );
}

#[test]
fn activity_keeps_one_fact_per_decision_about_a_message() {
    use nodex_core_contracts::sources::{ActivityFilter, ActivitySubject};
    let workspace = seeded_workspace();
    let module = &workspace.module;
    let set_state = |id: &str, page: &str, returning: bool| {
        apply_host(
            module,
            id,
            if returning {
                ProjectWorkspaceIntent::ReturnInboxMessages {
                    page_ids: vec![page.into()],
                }
            } else {
                ProjectWorkspaceIntent::MarkInboxMessagesDone {
                    page_ids: vec![page.into()],
                }
            },
        )
    };
    send(module, "chat", "Fix the readme typo");
    propose(
        module,
        "proposal:chat",
        &pending(module).remove(0),
        ProjectWorkspaceInboxDispatchAction::NewChat {
            skills: vec![],
            additions: vec![],
            project_id: Some(PROJECT.into()),
            prompt: "Fix the typo".into(),
            agent: None,
        },
    );
    confirm_proposal(module, "proposal:chat", Some("session:readme"));
    send(module, "file", "Document the capture shortcut");
    propose(
        module,
        "proposal:file",
        &pending(module).remove(0),
        ProjectWorkspaceInboxDispatchAction::MoveToProject {
            project_id: PROJECT.into(),
        },
    );
    confirm_proposal(module, "proposal:file", None);
    send(module, "note", "The changelog layout is nice");
    propose(
        module,
        "proposal:note",
        &pending(module).remove(0),
        ProjectWorkspaceInboxDispatchAction::Keep,
    );
    confirm_proposal(module, "proposal:note", None);
    set_state("open:note", "page:note", true);
    send(module, "kept", "Remember the onboarding survey");
    apply_host(
        module,
        "keep:kept",
        ProjectWorkspaceIntent::KeepInboxEntries {
            page_ids: vec!["page:kept".into()],
        },
    );
    set_status_by_hand(&workspace, "page:chat", "done");

    let all = activity_in(module, ProjectWorkspaceInboxScope::All, ActivityFilter::All);
    let messages = activity_in(
        module,
        ProjectWorkspaceInboxScope::All,
        ActivityFilter::Messages,
    );
    assert_eq!(all, messages, "Routing advice is not a fact of its own");
    assert_eq!(
        messages
            .iter()
            .map(|row| row.description.as_str())
            .collect::<Vec<_>>(),
        vec![
            "Added “Remember the onboarding survey” to Todo",
            "Returned “The changelog layout is nice” to the Inbox",
            "Added “The changelog layout is nice” to Todo",
            "Filed “Document the capture shortcut” in Nodex",
            "Sent “Fix the readme typo” to a new chat",
        ]
    );
    let sent = messages.last().unwrap();
    assert_eq!(
        sent.reason.as_deref(),
        Some("This is still an open question")
    );
    assert_eq!(
        sent.subject,
        Some(ActivitySubject::Chat {
            session_id: "session:readme".into(),
            label: "Fix the readme typo".into(),
        })
    );
    // Each fact carries its message as it stands now, so it opens where History did.
    for row in &messages {
        let item = row.message.as_ref().expect("Handled message");
        assert_eq!(Some(item.page_id.as_str()), row.page_id.as_deref());
    }
    assert!(!sent.message.as_ref().unwrap().waiting);
    assert!(
        activity_in(
            module,
            ProjectWorkspaceInboxScope::All,
            ActivityFilter::Decisions
        )
        .is_empty(),
        "The person's own decisions are not Nodex's"
    );
    assert!(!activity_in(module, project_scope(), ActivityFilter::Messages).is_empty());

    // Deleting a message erases its facts with it.
    apply_host(
        module,
        "delete:kept",
        ProjectWorkspaceIntent::DeleteInboxMessages {
            page_ids: vec!["page:kept".into()],
        },
    );
    assert!(
        activity_in(
            module,
            ProjectWorkspaceInboxScope::Library,
            ActivityFilter::Messages
        )
        .iter()
        .all(|row| row.page_id.as_deref() != Some("page:kept"))
    );
}

#[test]
fn a_project_inbox_routes_only_inside_its_project() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    super::test_support::create_project(module, "create:other", "project:other");
    create_session_thread(
        module,
        "project-chat",
        "session:project-chat",
        "thread:project-chat",
        Some(PROJECT),
        2,
    );
    create_session_thread(
        module,
        "other-chat",
        "session:other-chat",
        "thread:other-chat",
        Some("project:other"),
        3,
    );
    send_to(module, "idea", "Explain the hover flicker", Some(PROJECT));
    let entry = pending(module).remove(0);
    assert_eq!(entry.scope, project_scope());

    let ProjectWorkspaceReadValue::InboxDispatchContext { context: routing } = read_host(
        module,
        ProjectWorkspaceRead::InboxDispatchContext {
            page_ids: vec![entry.page_id.clone()],
        },
    ) else {
        panic!("routing context");
    };
    assert_eq!(routing.scope, project_scope());
    assert_eq!(
        routing
            .projects
            .iter()
            .map(|project| project.project_id.as_str())
            .collect::<Vec<_>>(),
        vec![PROJECT]
    );
    assert_eq!(
        routing
            .sessions
            .iter()
            .map(|session| session.session_id.as_str())
            .collect::<Vec<_>>(),
        vec!["session:project-chat"]
    );

    let propose_error = |id: &str, action| {
        apply_proposal_error(
            module,
            &format!("propose:{id}"),
            TestProposal {
                proposal_id: format!("proposal:{id}"),
                page_ids: vec![entry.page_id.clone()],
                basis: vec![entry.basis.clone()],
                action,
                entry_kind: None,
                summary: "Route it".into(),
                rationale: None,
                produced_by: None,
            },
        )
    };
    assert_eq!(
        propose_error(
            "projectless",
            ProjectWorkspaceInboxDispatchAction::NewChat {
                skills: vec![],
                additions: vec![],
                project_id: None,
                prompt: "Explain it".into(),
                agent: None,
            },
        ),
        CoreErrorCode::InvalidInput
    );
    assert_eq!(
        propose_error(
            "other-project",
            ProjectWorkspaceInboxDispatchAction::NewChat {
                skills: vec![],
                additions: vec![],
                project_id: Some("project:other".into()),
                prompt: "Explain it".into(),
                agent: None,
            },
        ),
        CoreErrorCode::InvalidInput
    );
    assert_eq!(
        propose_error(
            "other-chat",
            ProjectWorkspaceInboxDispatchAction::SendToChat {
                skills: vec![],
                additions: vec![],
                session_id: "session:other-chat".into(),
                prompt: "Explain it".into(),
            },
        ),
        CoreErrorCode::InvalidInput
    );
    assert_eq!(
        propose_error(
            "fork-other-chat",
            ProjectWorkspaceInboxDispatchAction::ForkChat {
                session_id: "session:other-chat".into(),
                new_worktree: None,
                skills: vec![],
                additions: vec![],
                prompt: "Explain it".into(),
            },
        ),
        CoreErrorCode::InvalidInput
    );
    assert_eq!(
        propose_error(
            "same-project",
            ProjectWorkspaceInboxDispatchAction::MoveToProject {
                project_id: PROJECT.into(),
            },
        ),
        CoreErrorCode::InvalidInput
    );
    let action = ProjectWorkspaceInboxDispatchAction::SendToChat {
        skills: vec![],
        additions: vec![],
        session_id: "session:project-chat".into(),
        prompt: "Explain the hover flicker".into(),
    };
    propose(module, "proposal:project-chat", &entry, action.clone());
    apply_host(
        module,
        "move:target-chat",
        ProjectWorkspaceIntent::MoveSession {
            session_id: "session:project-chat".into(),
            project_id: Some("project:other".into()),
            placement: None,
        },
    );
    assert_eq!(
        apply_host_error(
            module,
            "confirm:unmodified-advice",
            ProjectWorkspaceIntent::ConfirmInboxDispatch {
                confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::User,
                expected_store_epoch: "epoch-1".into(),
                proposal_id: "proposal:project-chat".into(),
                expected_revision: 1,
                action: Some(action),
                basis: proposal_basis(module, "proposal:project-chat"),
                session_id: None,
                execution_selection: None,
                skill_invocations: vec![],
            },
        ),
        CoreErrorCode::InvalidInput
    );
}

#[test]
fn one_suggestion_pass_never_mixes_inboxes() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "first", "First loose thought");
    send_to(
        module,
        "project",
        "A thought about the Project",
        Some(PROJECT),
    );
    send(module, "second", "Second loose thought");

    let batch = pending(module);
    assert_eq!(
        batch
            .iter()
            .map(|entry| entry.page_id.as_str())
            .collect::<Vec<_>>(),
        vec!["page:first", "page:second"]
    );
    for entry in &batch {
        propose(
            module,
            &format!("proposal:{}", entry.page_id),
            entry,
            ProjectWorkspaceInboxDispatchAction::Keep,
        );
    }
    let batch = pending(module);
    assert_eq!(batch.len(), 1);
    assert_eq!(batch[0].page_id, "page:project");

    assert_eq!(
        apply_host_error(
            module,
            "dispatch:mixed",
            ProjectWorkspaceIntent::DispatchInboxEntries {
                expected_store_epoch: "epoch-1".into(),
                basis: pages_basis(module, vec!["page:first".into(), "page:project".into()]),
                execution_selection: Some(selection()),
                proposal_id: "proposal:mixed".into(),
                page_ids: vec!["page:first".into(), "page:project".into()],
                action: ProjectWorkspaceInboxDispatchAction::SaveToNotes {
                    parent_page_id: None,
                },
                session_id: None,
            },
        ),
        CoreErrorCode::InvalidInput
    );
}

fn prepare_edit(
    module: &ProjectWorkspaceModule,
    page_id: &str,
    original_body: &str,
    body: &str,
) -> Result<ProjectWorkspaceInboxMessageEdit, CoreErrorCode> {
    module
        .read(
            &host(),
            ModuleReadRequest {
                contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                read: ProjectWorkspaceRead::InboxMessageEdit {
                    page_id: page_id.to_owned(),
                    original_body: original_body.to_owned(),
                    body: body.to_owned(),
                },
            },
        )
        .map(|snapshot| {
            let ProjectWorkspaceReadValue::InboxMessageEdit { edit } = snapshot.value else {
                panic!("Inbox message edit");
            };
            edit
        })
        .map_err(|error| error.code)
}

/// Stands in for the Document owner applying a prepared edit; the desktop app does
/// this through an ordinary fenced Document write.
fn write_message(workspace: &TestWorkspace, edit: &ProjectWorkspaceInboxMessageEdit, text: &str) {
    let page_id = edit.basis.page_id.clone();
    let body = edit.body_markdown.clone().expect("a changed body");
    let title = edit.title_markdown.clone();
    let text = text.to_owned();
    workspace
        .kernel
        .writer()
        .call(move |connection| {
            connection.execute(
                "UPDATE document_materializations \
                 SET markdown = ?2, plain_text = ?4, title = COALESCE(?3, title) \
                 WHERE document_id = (SELECT document_id FROM pages WHERE block_id = ?1)",
                rusqlite::params![page_id, body, title, text],
            )?;
            connection.execute(
                "UPDATE documents SET head_seq = head_seq + 1 \
                 WHERE id = (SELECT document_id FROM pages WHERE block_id = ?1)",
                [&page_id],
            )?;
            Ok(())
        })
        .expect("write message");
}

fn revise(module: &ProjectWorkspaceModule, page_id: &str) {
    apply_host(
        module,
        &format!("revise:{page_id}"),
        ProjectWorkspaceIntent::ReviseInboxMessage {
            page_id: page_id.to_owned(),
        },
    );
}

fn item(module: &ProjectWorkspaceModule, page_id: &str) -> ProjectWorkspaceInboxItem {
    window(module, ProjectWorkspaceInboxWindowFilter::Inbox)
        .into_iter()
        .find(|item| item.page_id == page_id)
        .unwrap_or_else(|| panic!("{page_id} is not waiting"))
}

#[test]
fn rewriting_a_message_follows_the_rules_of_sending_it() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(
        module,
        "edit",
        "Survey onboarding flows\nKeep it read-only.",
    );
    let original = item(module, "page:edit");
    assert!(original.body_editable);
    // Lines written together stay one paragraph, broken where they were written.
    assert_eq!(original.body, "Survey onboarding flows\nKeep it read-only.");

    let edit = prepare_edit(
        module,
        "page:edit",
        &original.body,
        "\n  \nCompare three onboarding flows\n\nKeep it read-only.\n\n",
    )
    .expect("prepare edit");
    let sent =
        super::inbox::message_page("Compare three onboarding flows\n\nKeep it read-only.", None)
            .expect("message page");
    assert_eq!(
        edit.body_markdown.as_deref(),
        Some(sent.body_markdown.as_str())
    );
    // The title is still Core's provisional label, so it follows the new opening words.
    assert_eq!(
        edit.title_markdown.as_deref(),
        Some("Compare three onboarding flows")
    );

    // Saving the same text writes nothing.
    let unchanged = prepare_edit(
        module,
        "page:edit",
        &original.body,
        "Survey onboarding flows\nKeep it read-only.\n",
    )
    .expect("unchanged edit");
    assert_eq!(
        (unchanged.body_markdown, unchanged.title_markdown),
        (None, None)
    );

    // An edit never silently overwrites text that changed underneath it, or erases it.
    assert_eq!(
        prepare_edit(module, "page:edit", "Survey onboarding flows", "Anything"),
        Err(CoreErrorCode::RevisionConflict)
    );
    assert_eq!(
        prepare_edit(module, "page:edit", &original.body, " \n "),
        Err(CoreErrorCode::InvalidInput)
    );
}

#[test]
fn document_edits_keep_group_advice_visible_and_never_queue_more_spending() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "a", "Survey onboarding flows");
    send(module, "b", "Compare their empty states");
    let entries = pending(module);
    apply_proposal(
        module,
        "propose:group",
        TestProposal {
            proposal_id: "proposal:group".into(),
            page_ids: entries.iter().map(|entry| entry.page_id.clone()).collect(),
            basis: entries.iter().map(|entry| entry.basis.clone()).collect(),
            action: ProjectWorkspaceInboxDispatchAction::Keep,
            entry_kind: None,
            summary: "Keep both as research notes".into(),
            rationale: None,
            produced_by: None,
        },
    )
    .unwrap();
    let original = item(module, "page:a");
    let edit = prepare_edit(
        module,
        "page:a",
        &original.body,
        "Survey five onboarding flows",
    )
    .unwrap();
    write_message(&workspace, &edit, "Survey five onboarding flows");
    revise(module, "page:a");
    for page in ["page:a", "page:b"] {
        let current = item(module, page);
        assert_eq!(
            current.suggestion_state,
            ProjectWorkspaceInboxSuggestionState::Settled
        );
        let proposal = current.proposal.unwrap();
        assert_eq!(proposal.proposal_id, "proposal:group");
        assert!(proposal.outdated);
        assert_eq!(proposal.basis, pages_basis(module, proposal.page_ids));
    }
    assert!(pending(module).is_empty());
    let edit = prepare_edit(
        module,
        "page:a",
        "Survey five onboarding flows",
        &original.body,
    )
    .unwrap();
    write_message(&workspace, &edit, "Survey onboarding flows");
    assert!(!item(module, "page:b").proposal.unwrap().outdated);
}

#[test]
fn only_message_shaped_waiting_messages_are_rewritten_in_place() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "rich", "Ship the changelog");
    send(module, "formatted", "Ship the changelog");
    send(module, "named", "Homepage feels like a dev tool");
    send(module, "kept", "A lovely changelog layout");
    workspace
        .kernel
        .writer()
        .call(|connection| {
            // An image moved between paragraphs on its Page leaves the message shape;
            // formatting alone does not. One was also named by an earlier suggestion.
            connection.execute(
                "UPDATE document_materializations SET markdown = \
                 'Ship the changelog\n\n![Shot](nodex://files/shot)\n\nThen tell people' \
                 WHERE document_id = 'document:rich'",
                [],
            )?;
            connection.execute(
                "UPDATE document_materializations SET markdown = '**Ship** the changelog' \
                 WHERE document_id = 'document:formatted'",
                [],
            )?;
            connection.execute(
                "UPDATE document_materializations SET title = 'Homepage positioning' \
                 WHERE document_id = 'document:named'",
                [],
            )?;
            Ok(())
        })
        .expect("shape message Pages");
    apply_host(
        module,
        "keep:kept",
        ProjectWorkspaceIntent::KeepInboxEntries {
            page_ids: vec!["page:kept".into()],
        },
    );

    let rich = item(module, "page:rich");
    assert!(!rich.body_editable);
    assert_eq!(
        prepare_edit(module, "page:rich", &rich.body, "Ship it"),
        Err(CoreErrorCode::Conflict)
    );
    let formatted = item(module, "page:formatted");
    assert!(formatted.body_editable);
    assert_eq!(formatted.body, "**Ship** the changelog");
    // A handled message is a record of what was decided.
    assert_eq!(
        prepare_edit(
            module,
            "page:kept",
            "A lovely changelog layout",
            "A denser changelog layout"
        ),
        Err(CoreErrorCode::Conflict)
    );
    assert_eq!(
        apply_host_error(
            module,
            "revise:kept",
            ProjectWorkspaceIntent::ReviseInboxMessage {
                page_id: "page:kept".into(),
            }
        ),
        CoreErrorCode::Conflict
    );

    // A name is the user's or a suggestion's choice, so an edit keeps it.
    let named = item(module, "page:named");
    let edit = prepare_edit(
        module,
        "page:named",
        &named.body,
        "Homepage should read like an assistant",
    )
    .expect("prepare edit");
    assert_eq!(edit.title_markdown, None);
    write_message(&workspace, &edit, "Homepage should read like an assistant");
    revise(module, "page:named");
    let entry = pending(module)
        .into_iter()
        .find(|entry| entry.page_id == "page:named")
        .expect("named message waits for a suggestion");
    assert_eq!(item(module, "page:named").title, "Homepage positioning");
    assert!(!entry.title_provisional);
}

fn selection() -> nodex_core_contracts::inbox::ProjectWorkspaceInboxExecutionSelection {
    use nodex_core_contracts::inbox::*;
    ProjectWorkspaceInboxExecutionSelection {
        model_selection: ProjectWorkspaceInboxModelSelection {
            instance_id: "agent:test".into(),
            model: "model:test".into(),
            options: None,
        },
        interaction_mode: ProjectWorkspaceInboxInteractionMode::Default,
        worktree: true,
    }
}
fn pages_basis(
    module: &ProjectWorkspaceModule,
    pages: Vec<String>,
) -> Vec<nodex_core_contracts::inbox::ProjectWorkspaceInboxPageBasis> {
    pages
        .into_iter()
        .map(|page| {
            let ProjectWorkspaceReadValue::InboxDispatchContext { context } = read_host(
                module,
                ProjectWorkspaceRead::InboxDispatchContext {
                    page_ids: vec![page],
                },
            ) else {
                panic!("context")
            };
            context.entries[0].basis.clone()
        })
        .collect()
}
fn proposal_basis(
    module: &ProjectWorkspaceModule,
    id: &str,
) -> Vec<nodex_core_contracts::inbox::ProjectWorkspaceInboxPageBasis> {
    for scope in [ProjectWorkspaceInboxScope::Library, project_scope()] {
        for filter in [
            ProjectWorkspaceInboxWindowFilter::Inbox,
            ProjectWorkspaceInboxWindowFilter::FollowUps,
            ProjectWorkspaceInboxWindowFilter::Processed,
        ] {
            for item in window_in(module, scope.clone(), filter) {
                if let Some(p) = item.proposal
                    && p.proposal_id == id
                {
                    return p.basis;
                }
            }
        }
    }
    Vec::new()
}

fn outbox(
    module: &ProjectWorkspaceModule,
) -> Vec<nodex_core_contracts::inbox::ProjectWorkspaceInboxDispatchWork> {
    let ProjectWorkspaceReadValue::InboxDispatchOutbox { dispatches } = read_host(
        module,
        ProjectWorkspaceRead::InboxDispatchOutbox { limit: 16 },
    ) else {
        panic!("outbox")
    };
    dispatches
}
fn requests(
    module: &ProjectWorkspaceModule,
) -> Vec<nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionRequest> {
    let ProjectWorkspaceReadValue::InboxSuggestionRequests { requests } = read_host(
        module,
        ProjectWorkspaceRead::InboxSuggestionRequests { limit: 16 },
    ) else {
        panic!("requests")
    };
    requests
}
fn grouped_request(module: &ProjectWorkspaceModule, id: &str, pages: Vec<String>) {
    apply_host(
        module,
        id,
        ProjectWorkspaceIntent::RequestInboxSuggestion {
            request_id: id.into(),
            mode: nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionMode::Grouped,
            basis: pages_basis(module, pages.clone()),
            page_ids: pages,
            proposal_id: None,
            expected_revision: None,
            correction: None,
        },
    );
}
#[test]
fn atomic_edit_fences_content_and_keeps_the_in_flight_request() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "a", "Original message");
    send(module, "b", "Related thought");
    grouped_request(
        module,
        "request:group",
        vec!["page:a".into(), "page:b".into()],
    );
    let unchanged = module
        .apply(
            &host(),
            request(
                "edit:unchanged",
                ProjectWorkspaceIntent::EditInboxMessage {
                    page_id: "page:a".into(),
                    basis: pages_basis(module, vec!["page:a".into()]).remove(0),
                    original_body: "Original message".into(),
                    body: "Original message".into(),
                },
            ),
        )
        .expect("unchanged edit");
    assert!(unchanged.event.is_none());
    assert_eq!(requests(module).len(), 1);
    let before = pages_basis(module, vec!["page:a".into()]).remove(0);
    let edit = ProjectWorkspaceIntent::EditInboxMessage {
        page_id: "page:a".into(),
        basis: before.clone(),
        original_body: "Original message".into(),
        body: "Revised message".into(),
    };
    let result = module
        .apply(&host(), request("edit:atomic", edit.clone()))
        .expect("atomic edit");
    assert!(result.event.is_some());
    assert_eq!(requests(module).len(), 1);
    let items = window(module, ProjectWorkspaceInboxWindowFilter::Inbox);
    assert_eq!(
        items
            .iter()
            .find(|item| item.page_id == "page:a")
            .unwrap()
            .suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Waiting
    );
    assert_eq!(
        items
            .iter()
            .find(|item| item.page_id == "page:b")
            .unwrap()
            .suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Pending
    );
    assert_eq!(
        items.iter().find(|i| i.page_id == "page:a").unwrap().body,
        "Revised message"
    );
    let stale = module
        .apply(&host(), request("edit:stale", edit))
        .expect_err("an edit of older text");
    assert_eq!(stale.code, CoreErrorCode::RevisionConflict);
    assert_eq!(
        stale.message,
        "This message changed while you were editing it"
    );
    assert_eq!(
        count(
            &workspace,
            "SELECT count(*) FROM document_versions WHERE document_id='document:a'"
        ),
        1
    );
}
#[test]
fn a_dispatched_chat_receives_the_messages_images_with_their_text() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    super::test_support::create_library_image(&workspace, "shot");
    super::test_support::create_library_image(&workspace, "detail");
    send(
        module,
        "pictured",
        "The banner is cut off\n\n- **Fix** the crop\n- Keep the logo\n\n![](nodex://files/shot)\n\n![](nodex://files/detail)",
    );
    // The same screenshot in a second message is sent once.
    send(
        module,
        "again",
        "Same on the pricing page\n\n![](nodex://files/shot)",
    );
    let pages = vec!["page:pictured".to_owned(), "page:again".to_owned()];
    apply_host(
        module,
        "dispatch:pictured",
        ProjectWorkspaceIntent::DispatchInboxEntries {
            expected_store_epoch: "epoch-1".into(),
            basis: pages_basis(module, pages.clone()),
            execution_selection: Some(selection()),
            proposal_id: "proposal:pictured".into(),
            page_ids: pages,
            action: ProjectWorkspaceInboxDispatchAction::NewChat {
                skills: vec![],
                additions: vec![],
                project_id: None,
                prompt: "Fix the banners".into(),
                agent: None,
            },
            session_id: Some("session:pictured".into()),
        },
    );
    let work = outbox(module).remove(0);
    assert_eq!(
        work.images
            .iter()
            .map(|image| image.source.as_str())
            .collect::<Vec<_>>(),
        vec!["nodex://files/shot", "nodex://files/detail"]
    );
    let text = work.final_text.unwrap();
    assert!(text.contains("> The banner is cut off"));
    assert!(text.contains("> - **Fix** the crop\n> - Keep the logo"));
    assert!(text.contains("> [Image #1]\n> \n> [Image #2]"));
    assert_eq!(text.matches("[Image #1]").count(), 2);
    assert!(!text.contains("nodex://files/"));
}

#[test]
fn a_chat_reads_why_its_start_failed_and_whether_it_can_retry_until_it_starts() {
    use nodex_core_contracts::workspace::ProjectWorkspaceSessionStartState as State;
    let workspace = seeded_workspace();
    let module = &workspace.module;
    let start = || {
        let ProjectWorkspaceReadValue::SessionStart { start } = read_host(
            module,
            ProjectWorkspaceRead::SessionStart {
                session_id: "session:started".into(),
            },
        ) else {
            panic!("chat start")
        };
        start
    };
    send(module, "start", "Draft the release notes");
    apply_host(
        module,
        "dispatch:start",
        ProjectWorkspaceIntent::DispatchInboxEntries {
            expected_store_epoch: "epoch-1".into(),
            basis: pages_basis(module, vec!["page:start".into()]),
            execution_selection: Some(selection()),
            proposal_id: "proposal:start".into(),
            page_ids: vec!["page:start".into()],
            action: ProjectWorkspaceInboxDispatchAction::NewChat {
                skills: vec![],
                additions: vec![],
                project_id: None,
                prompt: "Draft the release notes".into(),
                agent: None,
            },
            session_id: Some("session:started".into()),
        },
    );
    let starting = start().unwrap();
    assert_eq!(
        (
            starting.state,
            starting.page_id.as_str(),
            starting.retryable
        ),
        (State::Starting, "page:start", false)
    );
    let fail = |operation: &str, kind| {
        let work = outbox(module).remove(0);
        let applied = module
            .apply(
                &host(),
                request(
                    operation,
                    ProjectWorkspaceIntent::FailInboxDispatch {
                        proposal_id: work.proposal_id,
                        expected_revision: work.revision,
                        message_id: work.message_id,
                        failure_kind: kind,
                        message: "The host has no Agent for this chat".into(),
                    },
                ),
            )
            .unwrap();
        // The open chat refreshes as its start changes.
        let nodex_core_contracts::CoreModuleEventPayload::ProjectWorkspace(event) =
            applied.event.expect("Workspace invalidation").payload
        else {
            panic!("Workspace event")
        };
        assert_eq!(event.session_detail_ids, vec!["session:started"]);
    };
    fail(
        "fail:unavailable",
        nodex_core_contracts::inbox::ProjectWorkspaceInboxFailureKind::Unavailable,
    );
    let failed = start().unwrap();
    assert_eq!((failed.state, failed.retryable), (State::Failed, true));
    assert_eq!(
        failed.failure_message.as_deref(),
        Some("The host has no Agent for this chat")
    );
    apply_host(
        module,
        "retry:start",
        ProjectWorkspaceIntent::RetryInboxDispatch {
            proposal_id: "proposal:start".into(),
        },
    );
    assert_eq!(start().unwrap().state, State::Starting);
    fail(
        "fail:rejected",
        nodex_core_contracts::inbox::ProjectWorkspaceInboxFailureKind::Rejected,
    );
    // A rejected decision is reviewed in the Inbox rather than sent again.
    assert_eq!(
        start().map(|start| (start.state, start.retryable)),
        Some((State::Failed, false))
    );
}

#[test]
fn complete_handoff_and_selection_survive_retries_with_fenced_receipts() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    let body = format!("{} THE END", "complete input ".repeat(450));
    send(module, "long", &body);
    apply_host(
        module,
        "dispatch:frozen",
        ProjectWorkspaceIntent::DispatchInboxEntries {
            expected_store_epoch: "epoch-1".into(),
            basis: pages_basis(module, vec!["page:long".into()]),
            execution_selection: Some(selection()),
            proposal_id: "proposal:frozen".into(),
            page_ids: vec!["page:long".into()],
            action: ProjectWorkspaceInboxDispatchAction::NewChat {
                skills: vec![],
                additions: vec![],
                project_id: None,
                prompt: "Answer the question".into(),
                agent: None,
            },
            session_id: Some("session:frozen".into()),
        },
    );
    let work = outbox(module).remove(0);
    assert!(work.final_text.as_ref().unwrap().contains(&body));
    assert_eq!(work.execution_selection, Some(selection()));
    assert_eq!(work.message_id.len(), 36);
    apply_host(
        module,
        "fail:frozen",
        ProjectWorkspaceIntent::FailInboxDispatch {
            proposal_id: work.proposal_id.clone(),
            expected_revision: work.revision,
            message_id: work.message_id.clone(),
            failure_kind:
                nodex_core_contracts::inbox::ProjectWorkspaceInboxFailureKind::Unavailable,
            message: "Runtime unavailable".into(),
        },
    );
    apply_host(
        module,
        "retry:frozen",
        ProjectWorkspaceIntent::RetryInboxDispatch {
            proposal_id: work.proposal_id.clone(),
        },
    );
    let retried = outbox(module).remove(0);
    assert_eq!(retried.message_id, work.message_id);
    assert_eq!(retried.launch_id, work.launch_id);
    assert_eq!(retried.final_text, work.final_text);
    assert_eq!(
        apply_host_error(
            module,
            "complete:stale",
            ProjectWorkspaceIntent::CompleteInboxDispatch {
                proposal_id: work.proposal_id.clone(),
                expected_revision: work.revision,
                message_id: work.message_id.clone(),
                unavailable_skill_names: vec![],
                dispatched_thread_id: Some("thread:frozen".into())
            }
        ),
        CoreErrorCode::RevisionConflict
    );
    apply_host(
        module,
        "complete:frozen",
        ProjectWorkspaceIntent::CompleteInboxDispatch {
            proposal_id: retried.proposal_id,
            expected_revision: retried.revision,
            message_id: retried.message_id,
            unavailable_skill_names: vec![],
            dispatched_thread_id: Some("thread:frozen".into()),
        },
    );
    assert!(outbox(module).is_empty());
    assert_eq!(
        count(
            &workspace,
            "SELECT length(final_text) FROM inbox_handoffs WHERE proposal_id='proposal:frozen'"
        ),
        0
    );
}

#[test]
fn replacing_a_failed_group_member_retires_its_delivery_and_reopens_the_rest() {
    use nodex_core_contracts::inbox::ProjectWorkspaceInboxFailureKind;
    for decide_again in [true, false] {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        send(module, "a", "First message");
        send(module, "b", "Second message");
        let pages = vec!["page:a".into(), "page:b".into()];
        apply_host(
            module,
            "dispatch:group",
            ProjectWorkspaceIntent::DispatchInboxEntries {
                expected_store_epoch: "epoch-1".into(),
                proposal_id: "proposal:group".into(),
                basis: pages_basis(module, pages.clone()),
                page_ids: pages,
                action: ProjectWorkspaceInboxDispatchAction::NewChat {
                    skills: vec![],
                    additions: vec![],
                    project_id: None,
                    prompt: "Discuss both messages".into(),
                    agent: None,
                },
                session_id: Some("session:group".into()),
                execution_selection: Some(selection()),
            },
        );
        let work = outbox(module).remove(0);
        apply_host(
            module,
            "fail:group",
            ProjectWorkspaceIntent::FailInboxDispatch {
                proposal_id: work.proposal_id.clone(),
                expected_revision: work.revision,
                message_id: work.message_id,
                failure_kind: ProjectWorkspaceInboxFailureKind::Unavailable,
                message: "Runtime unavailable".into(),
            },
        );
        if decide_again {
            apply_host(
                module,
                "decide:a",
                ProjectWorkspaceIntent::DispatchInboxEntries {
                    expected_store_epoch: "epoch-1".into(),
                    proposal_id: "proposal:a".into(),
                    basis: pages_basis(module, vec!["page:a".into()]),
                    page_ids: vec!["page:a".into()],
                    action: ProjectWorkspaceInboxDispatchAction::Keep,
                    session_id: None,
                    execution_selection: None,
                },
            );
            assert_eq!(
                count(
                    &workspace,
                    "SELECT count(*) FROM inbox_proposals \
                     WHERE proposal_id='proposal:group' AND state='superseded'"
                ),
                1
            );
            assert_eq!(
                count(
                    &workspace,
                    "SELECT count(*) FROM inbox_handoffs WHERE proposal_id='proposal:group'"
                ),
                0
            );
            assert!(!window(module, ProjectWorkspaceInboxWindowFilter::Processed)[0].waiting);
        } else {
            // A new request keeps the previous failed proposal visible until it settles.
            grouped_request(module, "request:a", vec!["page:a".into()]);
            assert_eq!(
                count(
                    &workspace,
                    "SELECT count(*) FROM inbox_proposals \
                     WHERE proposal_id='proposal:group' AND state='failed'"
                ),
                1
            );
        }
        let items = window(module, ProjectWorkspaceInboxWindowFilter::Inbox);
        let remaining = items.iter().find(|item| item.page_id == "page:b").unwrap();
        if !decide_again {
            assert_eq!(
                remaining.proposal.as_ref().unwrap().proposal_id,
                "proposal:group"
            );
            assert_eq!(
                remaining.suggestion_state,
                ProjectWorkspaceInboxSuggestionState::Settled
            );
            assert!(outbox(module).is_empty());
            continue;
        }
        assert!(remaining.proposal.is_none());
        assert!(remaining.waiting);
        assert_eq!(
            remaining.suggestion_state,
            ProjectWorkspaceInboxSuggestionState::None
        );
        assert_eq!(
            apply_host_error(
                module,
                "retry:old-group",
                ProjectWorkspaceIntent::RetryInboxDispatch {
                    proposal_id: work.proposal_id,
                },
            ),
            CoreErrorCode::Conflict
        );
        assert!(outbox(module).is_empty());
    }
}

#[test]
fn unchanged_suggestion_titles_settle_without_document_edits() {
    use nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionTitle;

    for restart in [false, true] {
        let workspace = seeded_workspace();
        send(&workspace.module, "a", "Android online capture");
        send(&workspace.module, "b", "Capture works offline");
        grouped_request(
            &workspace.module,
            "request:titles",
            vec!["page:a".into(), "page:b".into()],
        );
        let workspace = if restart {
            reopen_inbox_workspace(workspace)
        } else {
            workspace
        };
        let module = &workspace.module;
        assert!(item(module, "page:a").title_provisional);
        assert!(item(module, "page:b").title_provisional);
        let input = requests(module).remove(0);
        assert!(
            input
                .context
                .entries
                .iter()
                .all(|entry| entry.title_provisional)
        );
        let head = count(
            &workspace,
            "SELECT head_seq FROM documents WHERE id='document:a'",
        );
        let mut settlement = keep_request(&input, None);
        let ProjectWorkspaceIntent::SettleInboxSuggestion { titles, .. } = &mut settlement else {
            unreachable!()
        };
        *titles = vec![
            ProjectWorkspaceInboxSuggestionTitle {
                page_id: "page:a".into(),
                title: "Android online capture".into(),
            },
            ProjectWorkspaceInboxSuggestionTitle {
                page_id: "page:b".into(),
                title: "Android offline capture".into(),
            },
        ];
        apply_host(module, "settle:titles", settlement.clone());
        apply_host(module, "settle:titles", settlement);

        assert!(requests(module).is_empty());
        assert_eq!(
            count(
                &workspace,
                "SELECT head_seq FROM documents WHERE id='document:a'"
            ),
            head
        );
        for page in ["page:a", "page:b"] {
            let entry = item(module, page);
            assert!(!entry.title_provisional);
            assert_eq!(
                entry.suggestion_state,
                ProjectWorkspaceInboxSuggestionState::Settled
            );
            assert!(entry.suggestion_error.is_none());
            let proposal = entry.proposal.unwrap();
            assert_eq!(proposal.state, ProjectWorkspaceInboxProposalState::Open);
            assert!(!proposal.outdated);
        }
        assert_eq!(item(module, "page:a").title, "Android online capture");
        assert_eq!(item(module, "page:b").title, "Android offline capture");

        // Accepting the existing title still finalizes it: later advice cannot rename it.
        grouped_request(
            module,
            "request:again",
            vec!["page:a".into(), "page:b".into()],
        );
        assert!(
            requests(module)[0]
                .context
                .entries
                .iter()
                .all(|entry| !entry.title_provisional)
        );

        apply_host(
            module,
            "send:titled",
            ProjectWorkspaceIntent::SendInboxMessage {
                require_confirmation: false,
                suggest_on_request: false,
                agent: None,
                start: None,
                reply_to_page_id: None,
                expected_store_epoch: None,
                page_id: "page:titled".into(),
                document_id: "document:titled".into(),
                body: "Android capture already works offline.".into(),
                title: Some("Offline capture works".into()),
                project_id: None,
            },
        );
        assert!(!item(module, "page:titled").title_provisional);
    }
}

#[test]
fn grouped_settlement_is_atomic_and_refine_preserves_explicit_membership() {
    use nodex_core_contracts::inbox::*;
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "a", "A thought");
    send(module, "b", "B thought");
    let pages = vec!["page:a".into(), "page:b".into()];
    grouped_request(module, "request:ab", pages.clone());
    let settlement = ProjectWorkspaceIntent::SettleInboxSuggestion {
        batches: vec![],
        turn_advice: vec![],
        decision_session_id: None,
        automatic_dispatch: false,
        request_id: "request:ab".into(),
        generation: 1,
        titles: vec![ProjectWorkspaceInboxSuggestionTitle {
            page_id: "page:a".into(),
            title: "Grouped thought".into(),
        }],
        suggestions: vec![ProjectWorkspaceInboxSuggestedDispatch {
            explicit_request: false,
            proposal_id: "proposal:ab".into(),
            page_ids: pages,
            action: ProjectWorkspaceInboxDispatchAction::Keep,
            entry_kind: None,
            summary: "Review together".into(),
            rationale: None,
        }],
        produced_by: Some("test model".into()),
        error: None,
    };
    apply_host(module, "settle:ab", settlement.clone());
    assert!(requests(module).is_empty());
    assert!(pending(module).is_empty());
    let idle = module
        .apply(
            &host(),
            request(
                "prepare:settled",
                ProjectWorkspaceIntent::PrepareInboxSuggestions {
                    automatic: true,
                    request_id: "request:idle".into(),
                    limit: 8,
                },
            ),
        )
        .expect("idle preparation");
    assert!(idle.event.is_none());
    let a = window(module, ProjectWorkspaceInboxWindowFilter::Inbox)
        .into_iter()
        .find(|i| i.page_id == "page:a")
        .unwrap();
    assert_eq!(a.title, "Grouped thought");
    assert_eq!(
        a.basis.content_hash,
        super::inbox_content::MessageContent {
            markdown: "A thought".into(),
            images: Vec::new()
        }
        .fingerprint()
    );
    assert_eq!(
        a.proposal
            .as_ref()
            .unwrap()
            .basis
            .iter()
            .find(|b| b.page_id == a.page_id)
            .unwrap(),
        &a.basis
    );
    assert_eq!(
        a.proposal.as_ref().unwrap().action,
        ProjectWorkspaceInboxDispatchAction::Keep
    );
    apply_host(
        module,
        "refine:a",
        ProjectWorkspaceIntent::RequestInboxSuggestion {
            request_id: "request:a".into(),
            mode: ProjectWorkspaceInboxSuggestionMode::Refine,
            page_ids: vec!["page:a".into()],
            basis: vec![a.basis],
            proposal_id: Some("proposal:ab".into()),
            expected_revision: Some(1),
            correction: Some("Only the first message".into()),
        },
    );
    let request = requests(module).remove(0);
    assert_eq!(request.page_ids, vec!["page:a"]);
    assert_eq!(
        request.correction.as_deref(),
        Some("Only the first message")
    );
    assert!(
        window(module, ProjectWorkspaceInboxWindowFilter::Inbox)
            .iter()
            .all(|item| item
                .proposal
                .as_ref()
                .is_some_and(|proposal| proposal.proposal_id == "proposal:ab"))
    );
    assert_eq!(
        apply_host_error(module, "settle:late", settlement),
        CoreErrorCode::Conflict
    );
    apply_host(module, "settle:refined-a", keep_request(&request, None));
    let b = item(module, "page:b");
    assert!(b.proposal.is_none());
    assert_eq!(
        b.suggestion_state,
        ProjectWorkspaceInboxSuggestionState::None
    );
    assert!(requests(module).is_empty());
    assert_eq!(
        item(module, "page:a").proposal.unwrap().page_ids,
        vec!["page:a"]
    );
}
#[test]
fn grouped_move_and_undo_share_one_decision_and_refuse_partial_undo() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "a", "First");
    send(module, "b", "Second");
    let pages = vec!["page:a".into(), "page:b".into()];
    apply_proposal(
        module,
        "suggest:before-filing",
        TestProposal {
            proposal_id: "proposal:before-filing".into(),
            page_ids: pages.clone(),
            basis: pages_basis(module, pages.clone()),
            action: ProjectWorkspaceInboxDispatchAction::Keep,
            entry_kind: None,
            summary: "Add both messages to Todo".into(),
            rationale: None,
            produced_by: None,
        },
    )
    .unwrap();
    let move_intent = |proposal: &str| ProjectWorkspaceIntent::DispatchInboxEntries {
        expected_store_epoch: "epoch-1".into(),
        basis: pages_basis(module, pages.clone()),
        execution_selection: None,
        proposal_id: proposal.into(),
        page_ids: pages.clone(),
        action: ProjectWorkspaceInboxDispatchAction::MoveToProject {
            project_id: PROJECT.into(),
        },
        session_id: None,
    };
    let moved = module
        .apply(
            &host(),
            request("move:group", move_intent("proposal:move-group")),
        )
        .expect("group move");
    let token = moved
        .committed
        .value
        .inbox_undo_token
        .expect("one composite undo");
    let history = window_in(
        module,
        project_scope(),
        ProjectWorkspaceInboxWindowFilter::Processed,
    );
    assert_eq!(history.len(), 2);
    assert!(
        history
            .iter()
            .all(|i| matches!(i.location, ProjectWorkspaceInboxLocation::Database { .. }))
    );
    // A member's internal relocation inverse cannot consume one part of the decision.
    let member_token: String = workspace
        .kernel
        .readers()
        .read_default(|connection| {
            Ok(connection.query_row(
                "SELECT json_extract(recipe_json,'$.tokens[0]') FROM inbox_decision_undo",
                [],
                |row| row.get(0),
            )?)
        })
        .expect("member token");
    let library = crate::library::LibraryModule::new("profile-1", "library-1", &workspace.kernel);
    let error = library
        .apply(
            &host(),
            nodex_core_contracts::ModuleApplyRequest {
                contract_version: nodex_core_contracts::LIBRARY_CONTRACT_VERSION,
                operation_id: "undo:partial".into(),
                store_epoch: nodex_core_contracts::StoreEpoch("epoch-1".into()),
                intent: nodex_core_contracts::library::LibraryIntent::UndoPageRelocation {
                    token: serde_json::from_str(&member_token).unwrap(),
                },
            },
        )
        .expect_err("member inverse is reserved");
    assert_eq!(error.code, CoreErrorCode::RevisionConflict);
    assert_eq!(
        error.message,
        "Undo this relocation through its complete decision"
    );
    apply_host(
        module,
        "undo:group",
        ProjectWorkspaceIntent::UndoInboxDecision {
            undo_token: token.clone(),
        },
    );
    for entry in window(module, ProjectWorkspaceInboxWindowFilter::Inbox) {
        assert_eq!(
            entry.suggestion_state,
            ProjectWorkspaceInboxSuggestionState::Settled
        );
        let restored = entry.proposal.unwrap();
        assert_eq!(restored.proposal_id, "proposal:before-filing");
        assert_eq!(restored.state, ProjectWorkspaceInboxProposalState::Open);
    }
    assert_eq!(
        window(module, ProjectWorkspaceInboxWindowFilter::Inbox).len(),
        2
    );
    assert_eq!(
        apply_host_error(
            module,
            "undo:twice",
            ProjectWorkspaceIntent::UndoInboxDecision { undo_token: token }
        ),
        CoreErrorCode::Conflict
    );
    let moved = module
        .apply(
            &host(),
            request("move:again", move_intent("proposal:move-again")),
        )
        .expect("move again");
    set_status_by_hand(&workspace, "page:b", "done");
    assert_eq!(
        apply_host_error(
            module,
            "undo:changed",
            ProjectWorkspaceIntent::UndoInboxDecision {
                undo_token: moved.committed.value.inbox_undo_token.unwrap()
            }
        ),
        CoreErrorCode::Conflict
    );
    assert_eq!(
        window_in(
            module,
            project_scope(),
            ProjectWorkspaceInboxWindowFilter::Processed
        )
        .len(),
        2
    );
}
#[test]
fn deleting_a_lost_reply_capture_never_resurrects_its_page_on_replay() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    let intent = ProjectWorkspaceIntent::SendInboxMessage {
        require_confirmation: false,
        suggest_on_request: false,
        agent: None,
        start: None,
        reply_to_page_id: None,
        expected_store_epoch: Some("epoch-1".into()),
        page_id: "page:lost".into(),
        document_id: "document:lost".into(),
        body: "A capture with a lost reply".into(),
        title: None,
        project_id: None,
    };
    module
        .apply(&host(), request("capture:lost", intent.clone()))
        .expect("commit capture");
    apply_host(
        module,
        "delete:lost",
        ProjectWorkspaceIntent::DeleteInboxMessages {
            page_ids: vec!["page:lost".into()],
        },
    );
    let replay = module
        .apply(&host(), request("capture:lost", intent))
        .expect("replay receipt");
    assert!(replay.committed.receipt.mutation.duplicate);
    assert_eq!(
        count(
            &workspace,
            "SELECT count(*) FROM inbox_entries WHERE page_id='page:lost'"
        ),
        0
    );
    assert_eq!(
        count(
            &workspace,
            "SELECT count(*) FROM blocks WHERE id='page:lost' AND lifecycle='active'"
        ),
        0
    );
}

#[test]
fn remote_unknown_is_not_replayed_and_new_decisions_have_new_delivery_identity() {
    use nodex_core_contracts::inbox::ProjectWorkspaceInboxFailureKind;
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "a", "Send this once");
    send(module, "b", "Keep this with the first message");
    let make = |proposal: &str, session: &str| ProjectWorkspaceIntent::DispatchInboxEntries {
        expected_store_epoch: "epoch-1".into(),
        basis: pages_basis(module, vec!["page:a".into(), "page:b".into()]),
        execution_selection: Some(selection()),
        proposal_id: proposal.into(),
        page_ids: vec!["page:a".into(), "page:b".into()],
        action: ProjectWorkspaceInboxDispatchAction::NewChat {
            skills: vec![],
            additions: vec![],
            project_id: None,
            prompt: "Discuss".into(),
            agent: None,
        },
        session_id: Some(session.into()),
    };
    let mut stale = make("proposal:stale", "session:stale");
    if let ProjectWorkspaceIntent::DispatchInboxEntries {
        expected_store_epoch,
        ..
    } = &mut stale
    {
        *expected_store_epoch = "old-epoch".into();
    }
    assert_eq!(
        apply_host_error(module, "dispatch:stale-epoch", stale),
        CoreErrorCode::StaleStoreEpoch
    );
    assert_eq!(
        count(
            &workspace,
            "SELECT count(*) FROM project_sessions WHERE id='session:stale'"
        ),
        0
    );
    apply_host(
        module,
        "dispatch:unknown",
        make("proposal:unknown", "session:unknown"),
    );
    let first = outbox(module).remove(0);
    apply_host(
        module,
        "begin:unknown",
        ProjectWorkspaceIntent::BeginInboxDispatch {
            proposal_id: first.proposal_id,
            expected_revision: first.revision,
            message_id: first.message_id.clone(),
        },
    );
    assert!(outbox(module).is_empty());
    let item = window(module, ProjectWorkspaceInboxWindowFilter::Inbox).remove(0);
    assert_eq!(
        item.proposal.unwrap().failure_kind,
        Some(ProjectWorkspaceInboxFailureKind::Unknown)
    );
    let mut partial = make("proposal:partial", "session:partial");
    if let ProjectWorkspaceIntent::DispatchInboxEntries {
        page_ids, basis, ..
    } = &mut partial
    {
        page_ids.pop();
        basis.pop();
    }
    assert_eq!(
        apply_host_error(module, "dispatch:partial", partial),
        CoreErrorCode::Conflict
    );
    assert_eq!(
        window(module, ProjectWorkspaceInboxWindowFilter::Inbox).len(),
        2
    );
    assert!(outbox(module).is_empty());
    apply_host(
        module,
        "dispatch:again",
        make("proposal:again", "session:again"),
    );
    assert_ne!(outbox(module)[0].message_id, first.message_id);
}
#[test]
fn successful_suggestion_settlement_requires_a_concrete_action_for_every_member() {
    use nodex_core_contracts::inbox::*;
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "a", "First thought");
    send(module, "b", "Second thought");
    apply_host(
        module,
        "prepare:ab",
        ProjectWorkspaceIntent::PrepareInboxSuggestions {
            automatic: true,
            request_id: "request:ab".into(),
            limit: 8,
        },
    );
    let input = requests(module).remove(0);
    for (operation, suggestions) in [
        ("settle:empty", vec![]),
        (
            "settle:partial",
            vec![ProjectWorkspaceInboxSuggestedDispatch {
                explicit_request: false,
                proposal_id: "proposal:a".into(),
                page_ids: vec!["page:a".into()],
                action: ProjectWorkspaceInboxDispatchAction::Keep,
                entry_kind: None,
                summary: "Keep this note".into(),
                rationale: None,
            }],
        ),
    ] {
        assert_eq!(
            apply_host_error(
                module,
                operation,
                ProjectWorkspaceIntent::SettleInboxSuggestion {
                    batches: vec![],
                    turn_advice: vec![],
                    decision_session_id: None,
                    automatic_dispatch: false,
                    request_id: input.request_id.clone(),
                    generation: input.generation,
                    titles: vec![ProjectWorkspaceInboxSuggestionTitle {
                        page_id: "page:a".into(),
                        title: "Do not apply a partial result".into(),
                    }],
                    suggestions,
                    produced_by: None,
                    error: None,
                },
            ),
            CoreErrorCode::InvalidInput
        );
        let items = window(module, ProjectWorkspaceInboxWindowFilter::Inbox);
        assert!(items.iter().all(|item| item.proposal.is_none()));
        assert_eq!(
            items
                .iter()
                .find(|item| item.page_id == "page:a")
                .unwrap()
                .title,
            "First thought"
        );
        assert_eq!(requests(module).len(), 1);
    }
    assert!(
        serde_json::from_value::<ProjectWorkspaceInboxDispatchAction>(serde_json::json!({
            "type": "none",
            "reason": "Decide manually"
        }))
        .is_err()
    );
}

#[test]
fn failed_settlement_rolls_back_titles_and_prior_suggestions() {
    use nodex_core_contracts::inbox::*;
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "a", "First thought");
    send(module, "b", "Second thought");
    apply_host(
        module,
        "prepare:ab",
        ProjectWorkspaceIntent::PrepareInboxSuggestions {
            automatic: true,
            request_id: "request:ab".into(),
            limit: 8,
        },
    );
    let input = requests(module).remove(0);
    let suggestions = input
        .page_ids
        .iter()
        .map(|page| ProjectWorkspaceInboxSuggestedDispatch {
            explicit_request: false,
            proposal_id: "proposal:duplicate".into(),
            page_ids: vec![page.clone()],
            action: ProjectWorkspaceInboxDispatchAction::Keep,
            entry_kind: None,
            summary: "Keep it".into(),
            rationale: None,
        })
        .collect();
    assert_eq!(
        apply_host_error(
            module,
            "settle:bad",
            ProjectWorkspaceIntent::SettleInboxSuggestion {
                batches: vec![],
                turn_advice: vec![],
                decision_session_id: None,
                automatic_dispatch: false,
                request_id: input.request_id,
                generation: input.generation,
                titles: vec![ProjectWorkspaceInboxSuggestionTitle {
                    page_id: "page:a".into(),
                    title: "This must roll back".into()
                }],
                suggestions,
                produced_by: None,
                error: None
            }
        ),
        CoreErrorCode::Conflict
    );
    let items = window(module, ProjectWorkspaceInboxWindowFilter::Inbox);
    assert_eq!(
        items.iter().find(|i| i.page_id == "page:a").unwrap().title,
        "First thought"
    );
    assert!(items.iter().all(|i| i.proposal.is_none()));
    assert_eq!(requests(module).len(), 1);
}
#[test]
fn chat_target_search_reaches_older_sessions_and_binds_its_cursor_to_the_query() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    create_session_thread(
        module,
        "old-needle",
        "session:000-needle",
        "thread:DataNeedle 数据库迁移方案",
        None,
        1,
    );
    for index in 0..105 {
        create_session_thread(
            module,
            &format!("new-{index}"),
            &format!("session:new-{index:03}"),
            &format!("thread:new-{index:03}"),
            None,
            index + 2,
        );
    }
    send(module, "search", "Continue the needle discussion");
    let ProjectWorkspaceReadValue::InboxDispatchContext { context: relevant } = read_host(
        module,
        ProjectWorkspaceRead::InboxDispatchContext {
            page_ids: vec!["page:search".into()],
        },
    ) else {
        panic!("context")
    };
    assert!(
        relevant
            .sessions
            .iter()
            .any(|chat| chat.session_id == "session:000-needle")
    );
    assert!(relevant.sessions.len() <= 30);
    let query = |query: &str, after: Option<String>| ProjectWorkspaceRead::InboxChatTargets {
        scope: ProjectWorkspaceInboxScope::Library,
        query: query.into(),
        window: CollectionWindowRequest {
            first: Some(1),
            after,
        },
    };
    let ProjectWorkspaceReadValue::InboxChatTargets { window: found } =
        read_host(module, query("Ｎｅｅｄｌｅ 迁移", None))
    else {
        panic!("targets")
    };
    assert_eq!(found.items[0].session_id, "session:000-needle");
    let ProjectWorkspaceReadValue::InboxChatTargets { window: first } =
        read_host(module, query("", None))
    else {
        panic!("targets")
    };
    assert!(first.next_cursor.is_some());
    assert!(
        module
            .read(
                &host(),
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read: query("other", first.next_cursor)
                }
            )
            .is_err()
    );
}

#[test]
fn project_chat_targets_prefer_the_owning_project_across_search_and_cursor_pages() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    super::test_support::create_project(module, "create:other", "project:other");
    let chats = [
        ("a-other-prefix", "graphing abroad", Some("project:other")),
        ("b-own-prefix", "graphing here", Some(PROJECT)),
        ("c-other-exact", "graph abroad", Some("project:other")),
        ("d-own-exact", "graph here", Some(PROJECT)),
        ("e-projectless", "loose conversation", None),
    ];
    for (id, title, project) in chats {
        create_session_thread(module, id, id, title, project, 1);
    }
    let targets = |scope: ProjectWorkspaceInboxScope, query: &str| {
        let mut ids = Vec::new();
        let mut after = None;
        for _ in 0..chats.len() {
            let ProjectWorkspaceReadValue::InboxChatTargets { window } = read_host(
                module,
                ProjectWorkspaceRead::InboxChatTargets {
                    scope: scope.clone(),
                    query: query.into(),
                    window: CollectionWindowRequest {
                        first: Some(1),
                        after,
                    },
                },
            ) else {
                panic!("chat targets");
            };
            ids.extend(window.items.into_iter().map(|chat| chat.session_id));
            after = window.next_cursor;
            if after.is_none() {
                return ids;
            }
        }
        panic!("the final chat target page still has a cursor");
    };
    assert_eq!(
        targets(project_scope(), ""),
        [
            "b-own-prefix",
            "d-own-exact",
            "a-other-prefix",
            "c-other-exact",
            "e-projectless"
        ],
    );
    assert_eq!(
        targets(project_scope(), "graph"),
        [
            "d-own-exact",
            "b-own-prefix",
            "c-other-exact",
            "a-other-prefix"
        ],
    );
    for scope in [
        ProjectWorkspaceInboxScope::Library,
        ProjectWorkspaceInboxScope::All,
    ] {
        assert_eq!(
            targets(scope.clone(), ""),
            [
                "a-other-prefix",
                "b-own-prefix",
                "c-other-exact",
                "d-own-exact",
                "e-projectless"
            ],
        );
        assert_eq!(
            targets(scope, "graph"),
            [
                "c-other-exact",
                "d-own-exact",
                "a-other-prefix",
                "b-own-prefix"
            ],
        );
    }
}

#[test]
fn edits_during_or_after_a_failed_request_never_request_advice_automatically() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "a", "Original message");
    grouped_request(module, "request:old", vec!["page:a".into()]);
    let old = requests(module).remove(0);
    let edit = prepare_edit(
        module,
        "page:a",
        "Original message",
        "Changed in the Page editor",
    )
    .unwrap();
    write_message(&workspace, &edit, "Changed in the Page editor");
    apply_host(
        module,
        "settle:old-failure",
        keep_request(&old, Some("Provider unavailable")),
    );
    apply_host(
        module,
        "prepare:after-failure",
        ProjectWorkspaceIntent::PrepareInboxSuggestions {
            automatic: true,
            request_id: "request:unused".into(),
            limit: 8,
        },
    );
    assert!(requests(module).is_empty());
    assert_eq!(
        item(module, "page:a").suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Failed
    );
    let edit = prepare_edit(
        module,
        "page:a",
        "Changed in the Page editor",
        "Changed again after the failure",
    )
    .unwrap();
    write_message(&workspace, &edit, "Changed again after the failure");
    apply_host(
        module,
        "prepare:later-edit",
        ProjectWorkspaceIntent::PrepareInboxSuggestions {
            automatic: true,
            request_id: "request:unused-again".into(),
            limit: 8,
        },
    );
    assert!(requests(module).is_empty());
    assert_eq!(
        item(module, "page:a").suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Failed
    );
}

fn change_message_lifecycle(workspace: &TestWorkspace, page_id: &str, change: &str) {
    use nodex_core_contracts::LIBRARY_CONTRACT_VERSION;
    use nodex_core_contracts::library::{
        LibraryIntent, LibraryPageLifecycleMutation, LibraryRead, LibraryReadValue,
    };

    let library = crate::library::LibraryModule::new("profile-1", "library-1", &workspace.kernel);
    let LibraryReadValue::PageLifecyclePreflight { value } = library
        .read(
            &host(),
            ModuleReadRequest {
                contract_version: LIBRARY_CONTRACT_VERSION,
                read: LibraryRead::PageLifecyclePreflight {
                    page_id: page_id.into(),
                },
            },
        )
        .expect("Page lifecycle preflight")
        .value
    else {
        panic!("Page lifecycle preflight")
    };
    let page = value.page.expect("message Page");
    let mutation = match change {
        "archive" => LibraryPageLifecycleMutation::ArchivePage {
            page_id: page_id.into(),
            expected_metadata_revision: page.metadata_revision,
        },
        "unarchive" => LibraryPageLifecycleMutation::UnarchivePage {
            page_id: page_id.into(),
            expected_metadata_revision: page.metadata_revision,
        },
        "delete" => LibraryPageLifecycleMutation::DeletePage {
            page_id: page_id.into(),
            expected_metadata_revision: page.metadata_revision,
            expected_parent_revision: page.parent_revision,
            parent_document_head: None,
        },
        _ => panic!("unsupported lifecycle change"),
    };
    library
        .apply(
            &host(),
            ModuleApplyRequest {
                contract_version: LIBRARY_CONTRACT_VERSION,
                operation_id: format!("{change}:{page_id}"),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent: LibraryIntent::ApplyPageLifecycle {
                    mutation: Box::new(mutation),
                },
            },
        )
        .expect("change message Page lifecycle");
}

fn reopen_inbox_workspace(workspace: TestWorkspace) -> TestWorkspace {
    let TestWorkspace {
        _directory,
        kernel,
        module,
    } = workspace;
    drop(module);
    drop(kernel);
    let kernel = crate::infrastructure::store::SqliteStoreKernel::open_test(_directory.path())
        .expect("reopen Profile");
    let module =
        ProjectWorkspaceModule::new("profile-1", "library-1", &kernel).expect("reopen Workspace");
    TestWorkspace {
        _directory,
        kernel,
        module,
    }
}

fn keep_request(
    request: &nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionRequest,
    error: Option<&str>,
) -> ProjectWorkspaceIntent {
    use nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestedDispatch;
    ProjectWorkspaceIntent::SettleInboxSuggestion {
        batches: vec![],
        turn_advice: vec![],
        decision_session_id: None,
        automatic_dispatch: false,
        request_id: request.request_id.clone(),
        generation: request.generation,
        titles: vec![],
        suggestions: if error.is_some() {
            vec![]
        } else {
            vec![ProjectWorkspaceInboxSuggestedDispatch {
                explicit_request: false,
                proposal_id: format!("proposal:{}", request.request_id),
                page_ids: request.page_ids.clone(),
                action: ProjectWorkspaceInboxDispatchAction::Keep,
                entry_kind: None,
                summary: "Keep these messages as notes".into(),
                rationale: None,
            }]
        },
        produced_by: None,
        error: error.map(str::to_owned),
    }
}

fn stop_suggestion(module: &ProjectWorkspaceModule, operation: &str, page_id: &str) {
    apply_host(
        module,
        operation,
        ProjectWorkspaceIntent::StopInboxSuggestion {
            page_id: page_id.into(),
        },
    );
}

fn pending_request_ids(module: &ProjectWorkspaceModule, ids: &[&str]) -> Vec<String> {
    let ProjectWorkspaceReadValue::InboxPendingSuggestionRequestIds { request_ids, .. } = read_host(
        module,
        ProjectWorkspaceRead::InboxPendingSuggestionRequestIds {
            request_ids: ids.iter().map(|id| (*id).into()).collect(),
        },
    ) else {
        panic!("pending suggestion request IDs")
    };
    request_ids
}

fn prepare_stop_test_batch(module: &ProjectWorkspaceModule, id: &str) {
    apply_host(
        module,
        &format!("prepare:{id}"),
        ProjectWorkspaceIntent::PrepareInboxSuggestions {
            automatic: true,
            request_id: id.into(),
            limit: 8,
        },
    );
}

#[test]
fn a_member_stops_a_waiting_message_without_it_being_asked_automatically() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "waiting", "Stop before a request is made");
    assert_eq!(
        item(module, "page:waiting").suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Waiting
    );
    let member = enroll_remote_member(&workspace, "Member");
    module
        .apply(
            &member,
            request(
                "stop:waiting",
                ProjectWorkspaceIntent::StopInboxSuggestion {
                    page_id: "page:waiting".into(),
                },
            ),
        )
        .expect("a Member may stop a live Inbox suggestion");
    prepare_stop_test_batch(module, "request:unused");
    let message = item(module, "page:waiting");
    assert_eq!(
        message.suggestion_state,
        ProjectWorkspaceInboxSuggestionState::None
    );
    assert!(message.proposal.is_none());
    assert!(requests(module).is_empty());
}

#[test]
fn stopping_a_sole_member_restores_prior_advice_if_present_and_fences_late_results() {
    use nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionMode;

    for refresh in [false, true] {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        send(module, "one", "Stop advice for this message");
        if refresh {
            prepare_stop_test_batch(module, "request:original");
            apply_host(
                module,
                "settle:original",
                keep_request(&requests(module)[0], None),
            );
        }
        let before = item(module, "page:one");
        apply_host(
            module,
            "ask:one",
            ProjectWorkspaceIntent::RequestInboxSuggestion {
                request_id: "request:one".into(),
                mode: ProjectWorkspaceInboxSuggestionMode::Auto,
                page_ids: vec!["page:one".into()],
                basis: vec![before.basis],
                proposal_id: None,
                expected_revision: None,
                correction: None,
            },
        );
        let running = requests(module).remove(0);
        assert_eq!(
            pending_request_ids(module, &["request:one"]),
            ["request:one"]
        );
        stop_suggestion(module, "stop:one", "page:one");
        let stopped = item(module, "page:one");
        assert_eq!(
            stopped.suggestion_state,
            before
                .proposal
                .as_ref()
                .map_or(ProjectWorkspaceInboxSuggestionState::None, |_| {
                    ProjectWorkspaceInboxSuggestionState::Settled
                },)
        );
        assert_eq!(stopped.proposal, before.proposal);
        assert!(pending_request_ids(module, &["request:one"]).is_empty());
        assert_eq!(
            apply_host_error(module, "late:one", keep_request(&running, None)),
            CoreErrorCode::Conflict,
        );
        prepare_stop_test_batch(module, "request:unused");
        assert!(requests(module).is_empty());
    }
}

#[test]
fn stopping_one_automatic_member_returns_only_its_neighbours_to_waiting() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    for id in ["first", "stop", "last"] {
        send(module, id, &format!("Message {id}"));
    }
    prepare_stop_test_batch(module, "request:batch");
    let old = requests(module).remove(0);
    stop_suggestion(module, "stop:batch", "page:stop");
    assert_eq!(
        item(module, "page:stop").suggestion_state,
        ProjectWorkspaceInboxSuggestionState::None
    );
    for page in ["page:first", "page:last"] {
        assert_eq!(
            item(module, page).suggestion_state,
            ProjectWorkspaceInboxSuggestionState::Waiting
        );
    }
    assert!(requests(module).is_empty());
    assert_eq!(
        apply_host_error(module, "late:batch", keep_request(&old, None)),
        CoreErrorCode::Conflict
    );
    prepare_stop_test_batch(module, "request:neighbours");
    assert_eq!(requests(module)[0].page_ids, ["page:first", "page:last"]);
}

#[test]
fn stopping_a_grouped_or_refined_decision_stops_every_member() {
    use nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionMode;

    for refine in [false, true] {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        send(module, "a", "One grouped message");
        send(module, "b", "Another grouped message");
        let pages = vec!["page:a".into(), "page:b".into()];
        grouped_request(module, "request:group", pages.clone());
        let original = requests(module).remove(0);
        let prior = if refine {
            apply_host(module, "settle:group", keep_request(&original, None));
            let proposal = item(module, "page:a").proposal.unwrap();
            apply_host(
                module,
                "refine:group",
                ProjectWorkspaceIntent::RequestInboxSuggestion {
                    request_id: "request:refine".into(),
                    mode: ProjectWorkspaceInboxSuggestionMode::Refine,
                    basis: pages_basis(module, pages.clone()),
                    page_ids: pages.clone(),
                    proposal_id: Some(proposal.proposal_id.clone()),
                    expected_revision: Some(proposal.revision),
                    correction: Some("Try a different decision".into()),
                },
            );
            Some(proposal)
        } else {
            None
        };
        let running = requests(module).remove(0);
        stop_suggestion(module, "stop:group", "page:b");
        for page in pages {
            let stopped = item(module, &page);
            assert_eq!(
                stopped.suggestion_state,
                if refine {
                    ProjectWorkspaceInboxSuggestionState::Settled
                } else {
                    ProjectWorkspaceInboxSuggestionState::None
                }
            );
            assert_eq!(stopped.proposal, prior);
        }
        assert_eq!(
            apply_host_error(module, "late:group", keep_request(&running, None)),
            CoreErrorCode::Conflict,
        );
        prepare_stop_test_batch(module, "request:unused");
        assert!(requests(module).is_empty());
    }
}

#[test]
fn stopping_after_advice_landed_is_a_no_op() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "done", "Advice already landed");
    prepare_stop_test_batch(module, "request:done");
    apply_host(
        module,
        "settle:done",
        keep_request(&requests(module)[0], None),
    );
    let before = item(module, "page:done");
    stop_suggestion(module, "stop:done", "page:done");
    stop_suggestion(module, "stop:done-again", "page:done");
    assert_eq!(item(module, "page:done"), before);
}

#[test]
fn unavailable_suggestion_members_never_block_later_requests_even_across_restart() {
    for change in ["archive", "delete"] {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        send(module, "a", "First grouped message");
        send(module, "b", "Still needs a suggestion");
        grouped_request(
            module,
            "request:old",
            vec!["page:a".into(), "page:b".into()],
        );
        let old = requests(module).remove(0);
        send(module, "c", "Later independent message");
        grouped_request(module, "request:later", vec!["page:c".into()]);

        // The Page changes after the Agent received its request, outside the Inbox.
        change_message_lifecycle(&workspace, "page:a", change);
        assert_eq!(
            pending_request_ids(module, &["request:old", "request:later", "request:unknown"]),
            ["request:later"],
        );
        for (operation, error) in [
            ("late-success", None),
            ("late-failure", Some("Unavailable")),
        ] {
            assert_eq!(
                apply_host_error(module, operation, keep_request(&old, error)),
                CoreErrorCode::Conflict,
            );
        }
        let first_request = |module: &ProjectWorkspaceModule| {
            let ProjectWorkspaceReadValue::InboxSuggestionRequests { requests } = read_host(
                module,
                ProjectWorkspaceRead::InboxSuggestionRequests { limit: 1 },
            ) else {
                panic!("suggestion requests")
            };
            requests.into_iter().next().expect("next eligible request")
        };
        // Filtering precedes LIMIT and does not depend on a preparation mutation.
        assert_eq!(first_request(module).request_id, "request:later");
        let workspace = reopen_inbox_workspace(workspace);
        let module = &workspace.module;
        let later = first_request(module);
        assert_eq!(later.request_id, "request:later");
        apply_host(module, "settle:later", keep_request(&later, None));
        apply_host(
            module,
            "prepare:survivor",
            ProjectWorkspaceIntent::PrepareInboxSuggestions {
                automatic: true,
                request_id: "request:survivor".into(),
                limit: 8,
            },
        );
        assert!(requests(module).is_empty());
        assert_eq!(
            item(module, "page:b").suggestion_state,
            ProjectWorkspaceInboxSuggestionState::None
        );
        assert_eq!(
            count(
                &workspace,
                "SELECT count(*) FROM inbox_suggestion_requests WHERE request_id='request:old' AND state='superseded' AND generation=2"
            ),
            1,
        );

        if change != "archive" {
            continue;
        }
        change_message_lifecycle(&workspace, "page:a", "unarchive");
        apply_host(
            module,
            "prepare:restored",
            ProjectWorkspaceIntent::PrepareInboxSuggestions {
                automatic: true,
                request_id: "request:restored".into(),
                limit: 8,
            },
        );
        assert!(requests(module).is_empty());
        assert_eq!(
            item(module, "page:a").suggestion_state,
            ProjectWorkspaceInboxSuggestionState::None
        );
        assert_eq!(
            apply_host_error(module, "late:after-restore", keep_request(&old, None)),
            CoreErrorCode::Conflict,
        );
    }
}

#[test]
fn unavailable_members_retire_failed_requests_and_settled_group_advice() {
    for (failed, automatic) in [(false, false), (false, true), (true, false), (true, true)] {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        send(module, "a", "Archive this message");
        send(module, "b", "Keep this message available");
        grouped_request(
            module,
            "request:group",
            vec!["page:a".into(), "page:b".into()],
        );
        let group = requests(module).remove(0);
        apply_host(
            module,
            "settle:group",
            keep_request(&group, failed.then_some("Unavailable")),
        );
        change_message_lifecycle(&workspace, "page:a", "archive");
        apply_host(
            module,
            "prepare:remaining",
            ProjectWorkspaceIntent::PrepareInboxSuggestions {
                automatic,
                request_id: "request:remaining".into(),
                limit: 8,
            },
        );
        assert!(requests(module).is_empty());
        let b = item(module, "page:b");
        assert!(b.proposal.is_none());
        assert_eq!(
            b.suggestion_state,
            ProjectWorkspaceInboxSuggestionState::None
        );
        assert!(requests(module).is_empty());
    }
}

#[test]
fn collected_pages_retire_empty_and_partial_suggestion_groups_once() {
    for (settled, remaining) in [(false, false), (false, true), (true, false), (true, true)] {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        send(module, "a", "Delete and collect this message");
        let mut pages = vec!["page:a".into()];
        if remaining {
            send(module, "b", "This member still needs advice");
            pages.push("page:b".into());
        }
        grouped_request(module, "request:group", pages);
        let group = requests(module).remove(0);
        if settled {
            apply_host(module, "settle:group", keep_request(&group, None));
        }
        change_message_lifecycle(&workspace, "page:a", "delete");
        workspace
            .kernel
            .writer()
            .call(|connection| {
                crate::document::run_block_retention_pass(connection, 0)?;
                Ok(())
            })
            .expect("collect deleted Page");
        assert_eq!(
            count(
                &workspace,
                "SELECT count(*) FROM inbox_entries WHERE page_id='page:a'"
            ),
            0
        );
        assert!(requests(module).is_empty());
        apply_host(
            module,
            "prepare:collected",
            ProjectWorkspaceIntent::PrepareInboxSuggestions {
                automatic: true,
                request_id: "request:remaining".into(),
                limit: 8,
            },
        );
        let current = requests(module);
        assert!(current.is_empty());
        if remaining {
            assert_eq!(
                item(module, "page:b").suggestion_state,
                ProjectWorkspaceInboxSuggestionState::None
            );
        }
        let next = module
            .apply(
                &host(),
                request(
                    "prepare:no-more-reconciliation",
                    ProjectWorkspaceIntent::PrepareInboxSuggestions {
                        automatic: true,
                        request_id: "request:unused".into(),
                        limit: 8,
                    },
                ),
            )
            .expect("reconciled groups need no further preparation");
        assert!(next.event.is_none());
    }
}

#[test]
fn outbox_byte_budget_never_splits_a_frozen_handoff() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    for id in ["a", "b"] {
        send(module, id, "Dispatch this complete message");
        let pages = vec![format!("page:{id}")];
        apply_host(
            module,
            &format!("dispatch:{id}"),
            ProjectWorkspaceIntent::DispatchInboxEntries {
                expected_store_epoch: "epoch-1".into(),
                basis: pages_basis(module, pages.clone()),
                execution_selection: Some(selection()),
                proposal_id: format!("proposal:{id}"),
                page_ids: pages,
                action: ProjectWorkspaceInboxDispatchAction::NewChat {
                    skills: vec![],
                    additions: vec![],
                    project_id: None,
                    prompt: "Discuss".into(),
                    agent: None,
                },
                session_id: Some(format!("session:{id}")),
            },
        );
    }
    // Storage pressure fixture: JSON escaping expands each valid persisted payload sixfold.
    workspace
        .kernel
        .writer()
        .call(|connection| {
            connection.execute(
                "UPDATE inbox_handoffs SET final_text=?1",
                ["\u{1}".repeat(1_179_000)],
            )?;
            Ok(())
        })
        .expect("install pressure payloads");
    let work = outbox(module);
    assert_eq!(work.len(), 1);
    assert_eq!(work[0].final_text.as_ref().unwrap().len(), 1_179_000);
    assert!(serde_json::to_vec(&work).unwrap().len() < 16 * 1024 * 1024);
}

#[test]
fn erasing_a_dispatch_member_preserves_unknown_receipts_without_payload() {
    use nodex_core_contracts::inbox::ProjectWorkspaceInboxFailureKind;
    for remote_begun in [false, true] {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        send(module, "secret", "secret-to-erase");
        send(module, "remaining", "Keep this message visible");
        let pages = vec!["page:secret".into(), "page:remaining".into()];
        apply_host(
            module,
            "dispatch:group",
            ProjectWorkspaceIntent::DispatchInboxEntries {
                expected_store_epoch: "epoch-1".into(),
                basis: pages_basis(module, pages.clone()),
                execution_selection: Some(selection()),
                proposal_id: "proposal:group".into(),
                page_ids: pages,
                action: ProjectWorkspaceInboxDispatchAction::NewChat {
                    skills: vec![],
                    additions: vec![],
                    project_id: None,
                    prompt: "Discuss secret-to-erase".into(),
                    agent: None,
                },
                session_id: Some("session:group".into()),
            },
        );
        let delivery = outbox(module).remove(0);
        if remote_begun {
            apply_host(
                module,
                "begin:group",
                ProjectWorkspaceIntent::BeginInboxDispatch {
                    proposal_id: delivery.proposal_id.clone(),
                    expected_revision: delivery.revision,
                    message_id: delivery.message_id.clone(),
                },
            );
        }
        apply_host(
            module,
            "delete:secret",
            ProjectWorkspaceIntent::DeleteInboxMessages {
                page_ids: vec!["page:secret".into()],
            },
        );
        let remaining = item(module, "page:remaining");
        let proposal = remaining.proposal.unwrap();
        assert_eq!(proposal.page_ids, vec!["page:remaining"]);
        assert_eq!(
            proposal.failure_kind,
            Some(ProjectWorkspaceInboxFailureKind::Unknown)
        );
        assert_eq!(
            remaining.suggestion_state,
            ProjectWorkspaceInboxSuggestionState::Settled
        );
        assert!(outbox(module).is_empty());
        assert!(window(module, ProjectWorkspaceInboxWindowFilter::Processed).is_empty());
        let (action, text, message): (String, String, String) = workspace.kernel.readers().read_default(|connection| {
            Ok(connection.query_row("SELECT proposal.action_json,handoff.final_text,handoff.message_id FROM inbox_proposals proposal JOIN inbox_handoffs handoff USING(proposal_id)", [], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)))?)
        }).unwrap();
        assert!(!action.contains("secret-to-erase"));
        assert!(text.is_empty());
        assert_eq!(message, delivery.message_id);
        assert_eq!(
            apply_host_error(
                module,
                "late:complete",
                ProjectWorkspaceIntent::CompleteInboxDispatch {
                    proposal_id: delivery.proposal_id,
                    expected_revision: delivery.revision + i64::from(remote_begun),
                    message_id: delivery.message_id,
                    unavailable_skill_names: vec![],
                    dispatched_thread_id: Some("thread:late".into()),
                }
            ),
            CoreErrorCode::RevisionConflict
        );
    }
}

fn send_error(module: &ProjectWorkspaceModule, id: &str, body: &str) -> CoreErrorCode {
    apply_host_error(
        module,
        &format!("send:{id}"),
        ProjectWorkspaceIntent::SendInboxMessage {
            require_confirmation: false,
            suggest_on_request: false,
            agent: None,
            start: None,
            reply_to_page_id: None,
            expected_store_epoch: None,
            page_id: format!("page:{id}"),
            document_id: format!("document:{id}"),
            body: body.to_owned(),
            title: None,
            project_id: None,
        },
    )
}

#[test]
fn a_message_is_written_as_markdown_and_everyday_text_stays_literal() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(
        module,
        "written",
        "**Ship** the changelog\n* check the links\n  * in the footer\n* tag the release\n\nAs typed: https://example.com/notes.\nKeep a < b and [draft\n\nThen tell people",
    );
    let written = item(module, "page:written");
    // Typed GitHub Flavored Markdown is real structure, written lines stay together until a
    // blank line, and text that forms no markup stays as written.
    assert_eq!(
        written.body,
        "**Ship** the changelog\n\n- check the links\n  - in the footer\n- tag the release\n\nAs typed: https://example.com/notes.\nKeep a < b and [draft\n\nThen tell people"
    );
    assert!(written.body_editable);
    assert_eq!(written.title, "Ship the changelog");
}

#[test]
fn a_message_keeps_its_images_after_its_text() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    super::test_support::create_library_image(&workspace, "shot");
    send(
        module,
        "pictured",
        "The banner is cut off\n\n![Banner](nodex://files/shot)",
    );
    let pictured = item(module, "page:pictured");
    assert_eq!(
        pictured.body,
        "The banner is cut off\n\n![Banner](nodex://files/shot)"
    );
    assert!(pictured.body_editable);

    send(module, "picture", "![Banner](nodex://files/shot)");
    // A message of images alone is labeled by its first caption.
    assert_eq!(item(module, "page:picture").title, "Banner");

    send(
        module,
        "leading-image",
        "![Banner](nodex://files/shot)\n\nThe banner is cut off",
    );
    assert!(item(module, "page:leading-image").body_editable);
    // An attachment is a Library File, so an image from elsewhere is Page content, not a message.
    assert_eq!(
        send_error(
            module,
            "external",
            "The banner is cut off\n\n![Banner](https://example.com/shot.png)",
        ),
        CoreErrorCode::InvalidInput
    );
    assert_eq!(
        send_error(module, "empty", "\n  \n"),
        CoreErrorCode::InvalidInput
    );
}

#[test]
fn a_long_message_streams_with_its_picture_and_keeps_its_fold_closed() {
    let workspace = seeded_workspace();
    super::test_support::create_library_image(&workspace, "shot");
    let module = &workspace.module;
    let line = "A line of a window that holds far more text than a message shows.";
    let text = vec![line; 400].join("\n");
    send(
        module,
        "window",
        &format!(
            "![](nodex://files/shot)\n\nFrom a browser\n\n:::toggle[Window text]\n```text\n{text}\n```\n:::"
        ),
    );
    let window = item(module, "page:window");
    assert!(window.body_truncated);
    assert!(window.body.starts_with(&format!(
        "![](nodex://files/shot)\n\nFrom a browser\n\n:::toggle[Window text]\n  ```\n  {line}\n  {line}\n"
    )));
    assert!(window.body.ends_with("…\n  ```\n:::"));
    assert!(window.body.len() <= 9 * 1024);

    // Only the stream is short: the chat it goes to gets every line.
    dispatch(
        module,
        "window",
        &["page:window"],
        ProjectWorkspaceInboxDispatchAction::NewChat {
            skills: vec![],
            additions: vec![],
            project_id: None,
            prompt: "Summarize it".into(),
            agent: None,
        },
        Some("session:window"),
    );
    let handoff = outbox(module).remove(0).final_text.expect("handoff text");
    assert_eq!(handoff.matches(line).count(), 400);
}

#[test]
fn a_long_message_streams_its_opening_text_and_is_edited_whole() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    let line = "A sentence that keeps the message long enough to pass the stream budget.";
    send(module, "long", &vec![line; 200].join("\n"));
    let long = item(module, "page:long");
    assert!(long.body_truncated);
    assert!(long.body_editable);
    // Past the budget the stream shows the opening of the message's text.
    assert!(long.body.starts_with(&format!("{line}\n{line}")));
    assert!(long.body.len() <= 8 * 1024 + 64);
    let edit = |id: &str, original_body: String, body: String| {
        module.apply(
            &host(),
            request(
                id,
                ProjectWorkspaceIntent::EditInboxMessage {
                    page_id: "page:long".into(),
                    basis: long.basis.clone(),
                    original_body,
                    body,
                },
            ),
        )
    };
    // The opening is not the message, so an edit that started from it would drop the rest.
    assert_eq!(
        edit("edit:opening", long.body.clone(), "Shorter".into())
            .unwrap_err()
            .code,
        CoreErrorCode::RevisionConflict
    );
    let rewritten = vec![line; 201].join("\n");
    edit("edit:whole", vec![line; 200].join("\n"), rewritten.clone())
        .expect("a long message is rewritten whole");
    let snapshot = module
        .read(
            &host(),
            ModuleReadRequest {
                contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                read: ProjectWorkspaceRead::InboxMessage {
                    page_id: "page:long".into(),
                },
            },
        )
        .expect("read the whole message");
    let ProjectWorkspaceReadValue::InboxMessage { item: whole } = snapshot.value else {
        panic!("expected the message");
    };
    assert_eq!(whole.body, rewritten);
}

fn linked_chats(workspace: &TestWorkspace, page_id: &str) -> Vec<String> {
    let page_id = page_id.to_owned();
    workspace
        .kernel
        .readers()
        .read_default(move |connection| {
            Ok(connection
                .prepare(
                    "SELECT session_id FROM project_session_pages WHERE page_id = ?1 \
                     ORDER BY session_id",
                )?
                .query_map([&page_id], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?)
        })
        .expect("Linked chats")
}

fn dispatch(
    module: &ProjectWorkspaceModule,
    id: &str,
    page_ids: &[&str],
    action: ProjectWorkspaceInboxDispatchAction,
    session_id: Option<&str>,
) -> Vec<String> {
    let page_ids = page_ids
        .iter()
        .map(|id| (*id).to_owned())
        .collect::<Vec<_>>();
    module
        .apply(
            &host(),
            request(
                &format!("dispatch:{id}"),
                ProjectWorkspaceIntent::DispatchInboxEntries {
                    expected_store_epoch: "epoch-1".into(),
                    basis: pages_basis(module, page_ids.clone()),
                    execution_selection: Some(selection()),
                    proposal_id: format!("proposal:{id}"),
                    page_ids,
                    action,
                    session_id: session_id.map(str::to_owned),
                },
            ),
        )
        .unwrap_or_else(|error| panic!("dispatch {id}: {}", error.message))
        .committed
        .value
        .affected_session_ids
}

fn read_inbox_entry(module: &ProjectWorkspaceModule, page_id: &str) -> ProjectWorkspaceInboxItem {
    let ProjectWorkspaceReadValue::InboxEntry { item: Some(entry) } = read_host(
        module,
        ProjectWorkspaceRead::InboxEntry {
            page_id: page_id.into(),
        },
    ) else {
        panic!("Inbox entry {page_id}");
    };
    *entry
}

#[test]
fn a_person_starts_a_cross_project_chat_and_files_every_message_under_the_target_key() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    apply_host(
        module,
        "create:work",
        ProjectWorkspaceIntent::CreateProject {
            project_id: "project:work".into(),
            name: "Work".into(),
            description: String::new(),
            appearance: None,
            source_roots: vec![],
            page_key_prefix: Some("WORK".into()),
        },
    );
    send_to(module, "first", "Draft the release notes", Some(PROJECT));
    send_to(module, "second", "Include the Inbox changes", Some(PROJECT));

    dispatch(
        module,
        "across-projects",
        &["page:first", "page:second"],
        ProjectWorkspaceInboxDispatchAction::NewChat {
            project_id: Some("project:work".into()),
            prompt: "Draft the release notes".into(),
            agent: None,
            additions: vec![],
            skills: vec![],
        },
        Some("session:work"),
    );

    let work = outbox(module).remove(0);
    assert_eq!(work.project_id.as_deref(), Some("project:work"));
    assert_eq!(work.page_ids, ["page:first", "page:second"]);
    for page in &work.page_ids {
        let handled = read_inbox_entry(module, page);
        assert!(matches!(
            handled.location,
            ProjectWorkspaceInboxLocation::Database { project_id: Some(id), .. }
                if id == "project:work"
        ));
        assert_eq!(status_of(&workspace, page).as_deref(), Some("doing"));
        let key = handled.page_key.unwrap();
        assert!(key.starts_with("WORK-"));
        assert!(work.final_text.as_deref().unwrap().contains(&key));
    }
}

#[test]
fn an_agent_suggestion_keeps_a_project_message_in_its_project() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    super::test_support::create_project(module, "create:other", "project:other");
    send_to(module, "idea", "Follow up on the experiment", Some(PROJECT));
    let entry = pending(module).remove(0);
    let suggest = |op: &str, project_id: Option<&str>| {
        apply_proposal_error(
            module,
            op,
            TestProposal {
                proposal_id: format!("proposal:{op}"),
                page_ids: vec![entry.page_id.clone()],
                basis: vec![entry.basis.clone()],
                action: ProjectWorkspaceInboxDispatchAction::NewChat {
                    project_id: project_id.map(Into::into),
                    prompt: "Follow up on the experiment".into(),
                    agent: None,
                    additions: vec![],
                    skills: vec![],
                },
                entry_kind: None,
                summary: "Follow up".into(),
                rationale: None,
                produced_by: Some("Test".into()),
            },
        )
    };
    // Only a person takes a Project's message elsewhere.
    assert_eq!(
        suggest("other", Some("project:other")),
        CoreErrorCode::InvalidInput
    );
    assert_eq!(suggest("projectless", None), CoreErrorCode::InvalidInput);
}

#[test]
fn a_project_message_started_without_a_project_is_filed_in_the_library_inbox() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send_to(module, "idea", "Outline a new experiment", Some(PROJECT));
    send(module, "loose", "A separate idea");

    dispatch(
        module,
        "projectless",
        &["page:idea"],
        ProjectWorkspaceInboxDispatchAction::NewChat {
            project_id: None,
            prompt: "Outline the experiment".into(),
            agent: None,
            additions: vec![],
            skills: vec![],
        },
        Some("session:projectless"),
    );

    assert_eq!(
        page_parent(&workspace, "page:idea"),
        page_parent(&workspace, "page:loose"),
    );
    let handled = read_inbox_entry(module, "page:idea");
    assert_eq!(handled.scope, ProjectWorkspaceInboxScope::Library);
    assert!(handled.page_key.unwrap().starts_with("IN-"));
    assert_eq!(status_of(&workspace, "page:idea").as_deref(), Some("doing"));
    assert_eq!(outbox(module)[0].project_id, None);
}

#[test]
fn editing_a_suggestion_can_send_a_project_message_to_another_projects_chat() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    super::test_support::create_project(module, "create:other", "project:other");
    create_session_thread(
        module,
        "other",
        "session:other",
        "thread:other",
        Some("project:other"),
        1,
    );
    send_to(module, "idea", "Follow up on the experiment", Some(PROJECT));
    let original = read_inbox_entry(module, "page:idea");
    propose(
        module,
        "proposal:local",
        &pending(module).remove(0),
        ProjectWorkspaceInboxDispatchAction::NewChat {
            project_id: Some(PROJECT.into()),
            prompt: "Follow up on the experiment".into(),
            agent: None,
            additions: vec![],
            skills: vec![],
        },
    );
    apply_host(
        module,
        "confirm:edited",
        ProjectWorkspaceIntent::ConfirmInboxDispatch {
            confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::User,
            expected_store_epoch: "epoch-1".into(),
            proposal_id: "proposal:local".into(),
            expected_revision: 1,
            action: Some(ProjectWorkspaceInboxDispatchAction::SendToChat {
                session_id: "session:other".into(),
                prompt: "Follow up on the experiment".into(),
                additions: vec![],
                skills: vec![],
            }),
            basis: proposal_basis(module, "proposal:local"),
            session_id: None,
            execution_selection: None,
            skill_invocations: vec![],
        },
    );

    let handled = read_inbox_entry(module, "page:idea");
    assert!(matches!(
        handled.location,
        ProjectWorkspaceInboxLocation::Database { project_id: Some(id), .. }
            if id == "project:other"
    ));
    assert_ne!(handled.page_key, original.page_key);
    assert_eq!(linked_chats(&workspace, "page:idea"), ["session:other"]);
    assert_eq!(outbox(module)[0].session_id, "session:other");
}

#[test]
fn dispatched_messages_become_linked_pages_of_their_chat() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    create_session_thread(
        module,
        "target",
        "session:target",
        "thread:target",
        Some(PROJECT),
        1,
    );
    send(module, "first", "Draft the release notes");
    send(module, "second", "Include the Inbox changes");
    send(module, "follow-up", "Also mention the Board");

    // A new chat for a group links every message to it in the same decision.
    dispatch(
        module,
        "new",
        &["page:first", "page:second"],
        ProjectWorkspaceInboxDispatchAction::NewChat {
            skills: vec![],
            additions: vec![],
            project_id: Some(PROJECT.into()),
            prompt: "Draft the release notes".into(),
            agent: None,
        },
        Some("session:new"),
    );
    assert_eq!(linked_chats(&workspace, "page:first"), vec!["session:new"]);
    assert_eq!(linked_chats(&workspace, "page:second"), vec!["session:new"]);
    let ProjectWorkspaceReadValue::PageChatActivitySummaries { summaries, .. } = read_host(
        module,
        ProjectWorkspaceRead::PageChatActivitySummaries {
            page_ids: vec!["page:first".into()],
        },
    ) else {
        panic!("Page Chat activity");
    };
    assert_eq!(summaries[0].related_count, 1);
    assert_eq!(summaries[0].sole_session_id.as_deref(), Some("session:new"));

    // Sending to a chat the Page is already linked to keeps the one edge, and the commit
    // names the chat so its Pages' activity refreshes.
    apply_host(
        module,
        "link:follow-up",
        ProjectWorkspaceIntent::MutateSession {
            session_id: "session:target".into(),
            intent: ProjectSessionIntent::LinkPage {
                page_id: "page:follow-up".into(),
            },
        },
    );
    let sessions = dispatch(
        module,
        "send",
        &["page:follow-up"],
        ProjectWorkspaceInboxDispatchAction::SendToChat {
            skills: vec![],
            additions: vec![],
            session_id: "session:target".into(),
            prompt: "Also mention the Board".into(),
        },
        None,
    );
    assert_eq!(sessions, vec!["session:target"]);
    assert_eq!(
        linked_chats(&workspace, "page:follow-up"),
        vec!["session:target"]
    );
}

fn status_of(workspace: &TestWorkspace, page_id: &str) -> Option<String> {
    let page_id = page_id.to_owned();
    workspace
        .kernel
        .readers()
        .read_default(move |connection| {
            Ok(connection
                .query_row(
                    "SELECT json_extract(value.value_json, '$') FROM pages page \
                     JOIN data_source_page_memberships membership \
                       ON membership.page_block_id = page.block_id \
                      AND membership.data_source_id = page.parent_id \
                      AND membership.removed_at IS NULL \
                     JOIN data_source_property_values value \
                       ON value.membership_id = membership.id AND value.property_id = 'status' \
                     WHERE page.block_id = ?1",
                    [&page_id],
                    |row| row.get::<_, Option<String>>(0),
                )
                .optional()?
                .flatten())
        })
        .expect("workflow status")
}

fn set_status_by_hand(
    workspace: &TestWorkspace,
    page_id: &str,
    option_id: &str,
) -> crate::database::DatabaseApplyOutcome {
    set_status_in_context(workspace, &host(), page_id, option_id)
}

fn set_status_in_context(
    workspace: &TestWorkspace,
    context: &BoundModuleContext,
    page_id: &str,
    option_id: &str,
) -> crate::database::DatabaseApplyOutcome {
    let revision = {
        let page_id = page_id.to_owned();
        workspace
            .kernel
            .readers()
            .read_default(move |connection| {
                Ok(connection.query_row(
                    "SELECT value.revision FROM data_source_property_values value \
                     JOIN data_source_page_memberships membership \
                       ON membership.id = value.membership_id \
                     WHERE membership.page_block_id = ?1 AND membership.removed_at IS NULL \
                       AND value.property_id = 'status'",
                    [&page_id],
                    |row| row.get::<_, i64>(0),
                )?)
            })
            .expect("status revision")
    };
    crate::database::DatabaseModule::new("profile-1", "library-1", &workspace.kernel)
        .apply(
            context,
            ModuleApplyRequest {
                contract_version: DATABASE_CONTRACT_VERSION,
                operation_id: format!("status-{page_id}-{revision}-{option_id}"),
                store_epoch: StoreEpoch("epoch-1".to_owned()),
                intent: vec![DatabaseIntent::EditPropertyValues {
                    edits: vec![DatabasePropertyValueMutation {
                        expected_membership_revision: None,
                        address: DatabasePagePropertyAddress {
                            page_id: page_id.to_owned(),
                            data_source_id: page_parent(workspace, page_id),
                            property_id: "status".to_owned(),
                        },
                        edit: DatabasePropertyValueEdit::Replace {
                            expected_value_revision: revision,
                            value: DatabasePropertyValueInput::Select {
                                option_id: option_id.to_owned(),
                            },
                        },
                    }],
                }],
            },
        )
        .expect("set status by hand")
}

fn assert_inbox_invalidated(workspace: &TestWorkspace, commit_seq: i64) {
    let packet = crate::infrastructure::event_log::CoreEventLog::new(workspace.kernel.readers())
        .authorized_packet(commit_seq, &host(), None, false)
        .expect("authorized mutation packet")
        .expect("mutation packet");
    assert!(
        packet.atoms.iter().any(|atom| matches!(
            &atom.payload,
            nodex_core_contracts::events::DeliveryAtomPayload::ProjectWorkspace { event, .. }
                if event.inbox_changed
        )),
        "Inbox must refresh after a message Page's Status changes"
    );
}

#[test]
fn inbox_page_status_uses_the_current_option_name_and_refreshes_on_rename() {
    let workspace = seeded_workspace();
    send(
        &workspace.module,
        "renamed-status",
        "A message with a renamed status",
    );
    let data_source_id = page_parent(&workspace, "page:renamed-status");
    let revision_source_id = data_source_id.clone();
    let revision = workspace.kernel.readers().read_default(move |connection| {
        Ok(connection.query_row(
            "SELECT schema_revision FROM data_source_properties WHERE data_source_id = ?1 AND id = 'status'",
            [&revision_source_id],
            |row| row.get(0),
        )?)
    }).expect("Status property revision");
    let renamed = crate::database::DatabaseModule::new("profile-1", "library-1", &workspace.kernel)
        .apply(
            &host(),
            ModuleApplyRequest {
                contract_version: DATABASE_CONTRACT_VERSION,
                operation_id: "status:rename".into(),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent: vec![DatabaseIntent::PutOption {
                    data_source_id,
                    property_id: "status".into(),
                    option_id: "triage".into(),
                    name: "Ready to review".into(),
                    color: None,
                    expected_property_revision: revision,
                }],
            },
        )
        .expect("rename Status option");
    let status = item(&workspace.module, "page:renamed-status")
        .page_status
        .expect("Page status");
    assert_eq!(
        (status.id.as_str(), status.label.as_str()),
        ("triage", "Ready to review")
    );
    assert_inbox_invalidated(&workspace, renamed.committed.commit_seq);
}

fn keep(module: &ProjectWorkspaceModule, page_id: &str) {
    apply_host(
        module,
        &format!("keep:{page_id}"),
        ProjectWorkspaceIntent::KeepInboxEntries {
            page_ids: vec![page_id.into()],
        },
    );
}

#[test]
fn board_status_routes_intake_and_return_creates_a_new_episode() {
    let w = seeded_workspace();
    let m = &w.module;
    send_to(m, "board-intake", "Review the navigation", Some(PROJECT));
    let page = "page:board-intake";
    propose(
        m,
        "proposal:board-intake",
        &pending(m).remove(0),
        ProjectWorkspaceInboxDispatchAction::Keep,
    );
    let episode = || {
        w.kernel
            .readers()
            .read_default(|c| {
                Ok(c.query_row(
                    "SELECT episode FROM page_turn_episodes WHERE page_id=?1",
                    [page],
                    |r| r.get::<_, String>(0),
                )?)
            })
            .unwrap()
    };
    let before = episode();
    set_status_by_hand(&w, page, "plan");
    assert!(window_in(m, project_scope(), ProjectWorkspaceInboxWindowFilter::Inbox).is_empty());
    assert_eq!(summary(m).inbox_count, 0);
    assert_eq!(
        count(
            &w,
            "SELECT count(*) FROM inbox_proposals WHERE proposal_id='proposal:board-intake' AND state='superseded'"
        ),
        1
    );
    assert_eq!(
        count(
            &w,
            "SELECT count(*) FROM intake_dispositions WHERE page_id='page:board-intake' AND disposition='kept'"
        ),
        1
    );
    set_status_by_hand(&w, page, "triage");
    let rows = window_in(m, project_scope(), ProjectWorkspaceInboxWindowFilter::Inbox);
    assert_eq!(rows.len(), 1);
    assert_eq!(
        rows[0].row_kind,
        nodex_core_contracts::inbox::InboxRowKind::Intake
    );
    assert_eq!(rows[0].page_id, page);
    assert_ne!(episode(), before);
}

#[test]
fn an_agent_property_edit_routes_intake_for_its_requesting_member() {
    let w = seeded_workspace();
    let module = &w.module;
    send_to(
        module,
        "agent-routed",
        "A reference for later work",
        Some(PROJECT),
    );
    create_session_thread(
        module,
        "agent-route",
        "session:agent-route",
        "thread:agent-route",
        Some(PROJECT),
        1,
    );
    let agent = BoundModuleContext {
        adapter: AdapterKind::Agent,
        agent_attribution: Some(nodex_core_contracts::BoundAgentAttribution {
            session_id: "session:agent-route".into(),
            run_id: None,
            driver: "codex".into(),
        }),
        ..host()
    };
    let page = "page:agent-routed";
    set_status_in_context(&w, &agent, page, "plan");
    assert!(
        window_in(
            module,
            project_scope(),
            ProjectWorkspaceInboxWindowFilter::Inbox
        )
        .is_empty()
    );
    set_status_in_context(&w, &agent, page, "triage");
    let rows = window_in(
        module,
        project_scope(),
        ProjectWorkspaceInboxWindowFilter::Inbox,
    );
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].page_id, page);
    assert_eq!(count(&w, "SELECT count(*) FROM intake_dispositions
        WHERE page_id='page:agent-routed' AND json_extract(actor_json,'$.type')='agent'
          AND json_extract(actor_json,'$.on_behalf_of')=(SELECT member_id FROM local_profile_members WHERE library_id='library-1')"), 2);
}

mod scheduled {
    use super::*;
    use crate::automation::AutomationModule;
    use nodex_core_contracts::automation::*;

    pub(super) fn task_input() -> AutomationInput {
        AutomationInput {
            initial_status: None,
            import_origin: None,
            import_runbook_markdown: None,
            trigger: AutomationTriggerInput::Clock {
                rrule: "FREQ=MINUTELY;INTERVAL=5".into(),
                timezone: None,
            },
            scope: None,
            owner_member_id: None,
            condition_text: None,
            kind: AutomationExecutionKind::Cron,
            project_id: None,
            target_session_id: None,
            notification_policy: None,
            mode: Some(AutomationMode::AskFirst),
            runbook_page_id: None,
            maintained_page_id: None,
            name: "Daily report".into(),
            prompt: Some("Prepare the report".into()),
            model: None,
            reasoning_effort: None,
            service_tier: None,
            backend_binding: nodex_core_contracts::agent::AgentBackendBinding::default(),
            cwds: None,
            execution_environment: None,
            local_environment_config_path: None,
        }
    }
    fn automation(
        workspace: &TestWorkspace,
        op: &str,
        intent: AutomationIntent,
    ) -> crate::automation::AutomationApplyOutcome {
        AutomationModule::new("profile-1", "library-1", &workspace.kernel)
            .apply(
                &host(),
                ModuleApplyRequest {
                    contract_version: nodex_core_contracts::AUTOMATION_CONTRACT_VERSION,
                    operation_id: op.into(),
                    store_epoch: StoreEpoch("epoch-1".into()),
                    intent,
                },
            )
            .unwrap_or_else(|e| panic!("{op}: {}", e.message))
    }

    #[test]
    fn held_decisions_belong_to_the_automation_owner_and_other_people_cannot_confirm_them() {
        let workspace = seeded_workspace();
        workspace.kernel.writer().call(|c|{c.execute("UPDATE libraries SET space_kind='team'",[])?;c.execute("INSERT INTO members(id,library_id,display_name,lifecycle,role) VALUES('remote-owner','library-1','Remote Owner','active','owner')",[])?;Ok(())}).unwrap();
        let mut input = task_input();
        input.owner_member_id = Some("remote-owner".into());
        setup(&workspace, input);
        workspace.kernel.writer().call(|c|{assert_eq!(c.query_row("SELECT json_extract(value_json,'$.owner') FROM block_properties WHERE block_id='page:firing' AND property_key='work'",[],|r|r.get::<_,String>(0))?,"remote-owner");Ok(())}).unwrap();
        assert!(
            window(&workspace.module, ProjectWorkspaceInboxWindowFilter::Inbox)
                .iter()
                .all(|item| item.page_id != "page:firing")
        );
        workspace.kernel.writer().call(|c| {c.execute_batch("INSERT INTO member_devices(id,library_id,member_id,label,credential_hash,created_at,last_seen) VALUES('remote-owner','library-1','remote-owner','Device','remote-owner',unixepoch(),unixepoch()); INSERT INTO member_sessions(id,device_id,token_hash,created_at,expires_at) VALUES('remote-owner','remote-owner','remote-owner',unixepoch(),unixepoch()+3600)")?;Ok(())}).unwrap();
        let owner = BoundModuleContext {
            adapter: AdapterKind::RemoteMember,
            principal: Some(nodex_core_contracts::RemotePrincipal {
                space_id: "library-1".into(),
                member_id: "remote-owner".into(),
                device_id: "remote-owner".into(),
                session_id: "remote-owner".into(),
                role: nodex_core_contracts::library::MemberRole::Owner,
            }),
            ..host()
        };
        let value = workspace
            .module
            .read(
                &owner,
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read: ProjectWorkspaceRead::InboxEntry {
                        page_id: "page:firing".into(),
                    },
                },
            )
            .unwrap()
            .value;
        let ProjectWorkspaceReadValue::InboxEntry { item: Some(item) } = value else {
            panic!("Owner's decision")
        };
        // Exact phone reads share the Member-qualified Inbox audience, including Automation intake.
        for read in [
            ProjectWorkspaceRead::InboxMessage {
                page_id: "page:firing".into(),
            },
            ProjectWorkspaceRead::InboxDispatchContext {
                page_ids: vec!["page:firing".into()],
            },
        ] {
            workspace
                .module
                .read(
                    &owner,
                    ModuleReadRequest {
                        contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                        read: read.clone(),
                    },
                )
                .expect("The Automation owner can review its intake");
            assert_eq!(
                workspace
                    .module
                    .read(
                        &host(),
                        ModuleReadRequest {
                            contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                            read,
                        }
                    )
                    .expect_err("Another Member cannot review the Automation's intake")
                    .code,
                CoreErrorCode::NotFound
            );
        }
        send(
            &workspace.module,
            "shared-review",
            "A shared intake message",
        );
        let context_read = ProjectWorkspaceRead::InboxDispatchContext {
            page_ids: vec!["page:shared-review".into()],
        };
        let ProjectWorkspaceReadValue::InboxDispatchContext { context: other } =
            read_host(&workspace.module, context_read.clone())
        else {
            panic!("Shared intake context");
        };
        assert!(
            other
                .open_proposals
                .iter()
                .all(|proposal| !proposal.page_ids.contains(&"page:firing".to_owned()))
        );
        let ProjectWorkspaceReadValue::InboxDispatchContext { context: own } = workspace
            .module
            .read(
                &owner,
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read: ProjectWorkspaceRead::InboxDispatchContext {
                        page_ids: vec!["page:firing".into()],
                    },
                },
            )
            .unwrap()
            .value
        else {
            panic!("Automation owner's shared intake context");
        };
        assert!(
            own.open_proposals
                .iter()
                .any(|proposal| proposal.page_ids.contains(&"page:firing".to_owned()))
        );
        let proposal = item.proposal.unwrap();
        let error = workspace
            .module
            .apply(
                &host(),
                request(
                    "wrong-owner",
                    ProjectWorkspaceIntent::ConfirmInboxDispatch {
                        skill_invocations: vec![],
                        confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::User,
                        expected_store_epoch: "epoch-1".into(),
                        proposal_id: proposal.proposal_id,
                        expected_revision: proposal.revision,
                        action: None,
                        session_id: None,
                        basis: vec![item.basis],
                        execution_selection: None,
                    },
                ),
            )
            .unwrap_err();
        assert_eq!(error.code, CoreErrorCode::Unauthorized);
        assert_eq!(
            count(
                &workspace,
                "SELECT count(*) FROM automation_decisions WHERE status='held'"
            ),
            1
        );
    }
    #[test]
    fn an_agent_for_the_owner_settles_its_decision_but_never_produces_decisions() {
        let workspace = seeded_workspace();
        let lease = setup(&workspace, task_input());
        create_session_thread(
            &workspace.module,
            "automation-author",
            "session:automation-author",
            "thread:automation-author",
            None,
            1,
        );
        super::super::test_support::apply(
            &workspace.module,
            "automation-authority",
            ProjectWorkspaceIntent::AdmitTurnAuthority {
                thread_id: "thread:automation-author".into(),
                turn_id: "turn:automation-author".into(),
                root_thread_id: "thread:automation-author".into(),
                actor_project_id: None,
            },
        );
        let provenance = AgentTurnProvenance {
            profile_id: "profile-1".into(),
            authority: ProjectWorkspaceTurnAuthority {
                thread_id: "thread:automation-author".into(),
                turn_id: "turn:automation-author".into(),
                root_thread_id: "thread:automation-author".into(),
                actor_project_id: None,
                library_id: "library-1".into(),
                store_epoch: "epoch-1".into(),
                runtime: None,
            },
        };
        let held = item(&workspace);
        let proposal = held.proposal.unwrap();
        let agent = |operation: &str, intent| {
            workspace.module.apply(
                &host(),
                request(
                    operation,
                    ProjectWorkspaceIntent::AgentCommand {
                        provenance: Box::new(provenance.clone()),
                        intent: Box::new(intent),
                    },
                ),
            )
        };
        // Holding and refreshing decisions remain the Automation producer's own work.
        for (operation, intent) in [
            (
                "automation-agent-hold",
                ProjectWorkspaceIntent::HoldAutomationDecision {
                    lease_id: lease.lease_id,
                    page_id: "another-page".into(),
                    document_id: "another-document".into(),
                    title: "Another decision".into(),
                },
            ),
            (
                "automation-agent-refresh",
                ProjectWorkspaceIntent::RefreshAutomationDecision {
                    dispatch_id: held.automation_decision.unwrap().dispatch_id,
                },
            ),
        ] {
            assert_eq!(
                agent(operation, intent).unwrap_err().code,
                CoreErrorCode::Unauthorized
            );
        }
        // An Agent acting for the Owner passes the Owner check; only a failed decision retries.
        assert_eq!(
            agent(
                "automation-agent-retry",
                ProjectWorkspaceIntent::RetryInboxDispatch {
                    proposal_id: proposal.proposal_id.clone(),
                },
            )
            .unwrap_err()
            .code,
            CoreErrorCode::Conflict
        );
        agent(
            "automation-agent-confirm",
            ProjectWorkspaceIntent::ConfirmInboxDispatch {
                skill_invocations: vec![],
                confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::User,
                expected_store_epoch: "epoch-1".into(),
                proposal_id: proposal.proposal_id.clone(),
                expected_revision: proposal.revision,
                action: None,
                session_id: None,
                basis: vec![held.basis],
                execution_selection: None,
            },
        )
        .unwrap();
        assert_eq!(
            count(
                &workspace,
                "SELECT count(*) FROM automation_decisions WHERE status='held'"
            ),
            0
        );
        let member = super::super::test_support::local_member(&workspace);
        let id = proposal.proposal_id.clone();
        let actor: String = workspace
            .kernel
            .readers()
            .read_default(move |c| {
                Ok(c.query_row("SELECT json_extract(confirmed_actor_json,'$.type')||':'||json_extract(confirmed_actor_json,'$.on_behalf_of') FROM inbox_proposals WHERE proposal_id=?1", [id], |r| r.get(0))?)
            })
            .unwrap();
        assert_eq!(actor, format!("agent:{member}"));
    }

    #[test]
    fn admitted_decision_retries_keep_the_reviewed_automation_revision_after_edits() {
        let workspace = seeded_workspace();
        setup(&workspace, task_input());
        confirm(&workspace);
        let first = claim(&workspace, "frozen-first");
        automation(
            &workspace,
            "frozen-fail",
            AutomationIntent::FailLease {
                lease_id: first.lease_id.clone(),
                retry_delay_ms: Some(0),
                failure: nodex_core_contracts::automation::AutomationFailure {
                    stage: nodex_core_contracts::automation::AutomationFailureStage::Admission,
                    code: nodex_core_contracts::automation::AutomationFailureCode::Unknown,
                    params: Default::default(),
                    detail: Some("temporarily_unavailable".into()),
                },
            },
        );
        let mut input = task_input();
        input.prompt = Some("Instructions for future occurrences".into());
        automation(
            &workspace,
            "edit-future",
            AutomationIntent::UpdateAutomation {
                automation_id: "task".into(),
                expected_revision: 1,
                status: AutomationStatus::Active,
                automation: input,
            },
        );
        let retried = claim(&workspace, "frozen-retry");
        assert_eq!(retried.dispatch_id, first.dispatch_id);
        assert_eq!(retried.automation_revision, 1);
        assert_eq!(
            retried
                .execution_automation
                .as_ref()
                .unwrap()
                .automation_revision,
            1
        );
        assert_eq!(
            retried.execution_automation.as_ref().unwrap().prompt,
            "Prepare the report"
        );
        assert_eq!(
            retried.admission.unwrap().agent.unwrap().model.as_deref(),
            Some("model:chosen")
        );
    }

    #[test]
    fn later_refuses_an_automation_run_decision_without_handling_other_messages() {
        let workspace = seeded_workspace();
        setup(&workspace, task_input());
        let held = item(&workspace);
        send(
            &workspace.module,
            "ordinary",
            "Review the report next week.",
        );
        let error = apply_host_error(
            &workspace.module,
            "later-automation",
            ProjectWorkspaceIntent::SetInboxSnooze {
                page_ids: vec!["page:ordinary".into(), held.page_id],
                until: "2099-01-01T00:00:00Z".into(),
            },
        );
        assert_eq!(error, CoreErrorCode::InvalidInput);
        assert_eq!(summary(&workspace.module).snoozed_count, 0);
        assert_eq!(
            count(
                &workspace,
                "SELECT count(*) FROM automation_decisions WHERE status='held'"
            ),
            1
        );
    }

    #[test]
    fn run_now_confirms_the_reviewed_held_decision_once_through_one_receipt() {
        let workspace = seeded_workspace();
        setup(&workspace, task_input());
        let before = item(&workspace);
        apply_host(
            &workspace.module,
            "edit-run-now",
            ProjectWorkspaceIntent::EditInboxMessage {
                page_id: before.page_id.clone(),
                basis: before.basis,
                original_body: before.body,
                body: "Only report regression fixes".into(),
            },
        );
        let command = AutomationIntent::DispatchNow {
            automation_id: "task".into(),
        };
        automation(&workspace, "run-now-one-receipt", command.clone());
        let replay = automation(&workspace, "run-now-one-receipt", command);
        assert!(replay.committed.receipt.mutation.duplicate);
        assert_eq!(
            count(&workspace, "SELECT count(*) FROM automation_decisions"),
            1
        );
        assert_eq!(
            count(
                &workspace,
                "SELECT count(*) FROM automation_decisions WHERE status='admitted'"
            ),
            1
        );
        assert!(pending(&workspace.module).is_empty());
        let lease = claim(&workspace, "run-now-claim");
        assert_eq!(
            lease.dispatch_id,
            before.automation_decision.unwrap().dispatch_id
        );
        assert_eq!(
            lease.admission.unwrap().prompt,
            "Only report regression fixes"
        );
    }
    fn due(workspace: &TestWorkspace) {
        workspace.kernel.writer().call(|c|{c.execute("UPDATE automations SET next_run_at=(SELECT COALESCE(MAX(scheduled_for_ms)+1,0) FROM automation_execution_leases WHERE automation_id='task') WHERE automation_id='task'",[])?;Ok(())}).unwrap();
    }
    fn claim(workspace: &TestWorkspace, op: &str) -> AutomationLease {
        let module = AutomationModule::new("profile-1", "library-1", &workspace.kernel);
        let snapshot = module
            .read(
                &host(),
                ModuleReadRequest {
                    contract_version: nodex_core_contracts::AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::DueWork {
                        lane: AutomationDueWorkLane::Automations,
                    },
                },
            )
            .unwrap();
        let AutomationReadValue::DueWork { plan } = snapshot.value else {
            panic!("due work")
        };
        assert!(plan.due_now);
        automation(
            workspace,
            op,
            AutomationIntent::ClaimDue {
                work_token: plan.work_token.unwrap(),
                limit: 10,
                lease_duration_ms: 60_000,
            },
        )
        .committed
        .value
        .claimed_leases
        .remove(0)
    }
    fn hold(workspace: &TestWorkspace, op: &str, lease: &AutomationLease) {
        apply_host(
            &workspace.module,
            op,
            ProjectWorkspaceIntent::HoldAutomationDecision {
                lease_id: lease.lease_id.clone(),
                page_id: "page:firing".into(),
                document_id: "document:firing".into(),
                title: "Daily report · today".into(),
            },
        );
    }
    fn setup(workspace: &TestWorkspace, input: AutomationInput) -> AutomationLease {
        automation(
            workspace,
            "create-task",
            AutomationIntent::CreateAutomation {
                automation_id: "task".into(),
                automation: input,
            },
        );
        due(workspace);
        let lease = claim(workspace, "claim-hold");
        assert_eq!(lease.purpose, AutomationLeasePurpose::Hold);
        hold(workspace, "hold", &lease);
        lease
    }
    fn item(workspace: &TestWorkspace) -> ProjectWorkspaceInboxItem {
        window(&workspace.module, ProjectWorkspaceInboxWindowFilter::Inbox)
            .into_iter()
            .chain(window(
                &workspace.module,
                ProjectWorkspaceInboxWindowFilter::Processed,
            ))
            .find(|item| item.page_id == "page:firing")
            .unwrap()
    }
    fn confirm(workspace: &TestWorkspace) {
        confirm_item(workspace, item(workspace));
    }
    fn confirm_item(workspace: &TestWorkspace, item: ProjectWorkspaceInboxItem) {
        let proposal = item.proposal.unwrap();
        apply_host(
            &workspace.module,
            "confirm-task",
            ProjectWorkspaceIntent::ConfirmInboxDispatch {
                skill_invocations: vec![],
                confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::User,
                expected_store_epoch: "epoch-1".into(),
                proposal_id: proposal.proposal_id,
                expected_revision: proposal.revision,
                action: Some(ProjectWorkspaceInboxDispatchAction::ExecuteDecision {
                    decision_id: item.automation_decision.unwrap().dispatch_id,
                    agent: Some(
                        nodex_core_contracts::inbox::ProjectWorkspaceInboxChatAgent {
                            instance_id: "agent:chosen".into(),
                            model: Some("model:chosen".into()),
                            reasoning_effort: None,
                            service_tier: None,
                        },
                    ),
                }),
                session_id: None,
                basis: vec![item.basis],
                execution_selection: None,
            },
        );
    }
    fn next_run(workspace: &TestWorkspace) -> i64 {
        count(
            workspace,
            "SELECT next_run_at FROM automations WHERE automation_id='task'",
        )
    }

    fn fail_before_chat(workspace: &TestWorkspace, lease: &AutomationLease) {
        automation(
            workspace,
            "fail-before-chat",
            AutomationIntent::FailLease {
                lease_id: lease.lease_id.clone(),
                retry_delay_ms: None,
                failure: nodex_core_contracts::automation::AutomationFailure {
                    stage: nodex_core_contracts::automation::AutomationFailureStage::Admission,
                    code: nodex_core_contracts::automation::AutomationFailureCode::Unknown,
                    params: Default::default(),
                    detail: Some("model_unavailable".into()),
                },
            },
        );
    }

    fn hold_successor(workspace: &TestWorkspace, lease: &AutomationLease) {
        apply_host(
            &workspace.module,
            "hold-successor",
            ProjectWorkspaceIntent::HoldAutomationDecision {
                lease_id: lease.lease_id.clone(),
                page_id: "page:successor".into(),
                document_id: "document:successor".into(),
                title: "Next report".into(),
            },
        );
    }

    #[test]
    fn ordinary_page_lifecycle_withdraws_waiting_firings_and_next_due_creates_a_message() {
        for change in ["archive", "delete"] {
            for failed in [false, true] {
                let workspace = seeded_workspace();
                setup(&workspace, task_input());
                if failed {
                    confirm(&workspace);
                    let lease = claim(&workspace, "claim-to-fail");
                    fail_before_chat(&workspace, &lease);
                }
                change_message_lifecycle(&workspace, "page:firing", change);
                let operation = format!("{change}:page:firing");
                workspace.kernel.writer().call(move |c| {
                    let events: i64 = c.query_row("SELECT count(*) FROM change_log WHERE operation_id=?1 AND kind='automation.changed'", [&operation], |row| row.get(0))?;
                    assert_eq!(events, 1);
                    let commits: i64 = c.query_row("SELECT count(DISTINCT commit_seq) FROM local_commit_effects WHERE change_log_seq IN (SELECT seq FROM change_log WHERE operation_id=?1)", [&operation], |row| row.get(0))?;
                    assert_eq!(commits, 1);
                    Ok(())
                }).unwrap();
                assert_eq!(
                    count(
                        &workspace,
                        "SELECT count(*) FROM automation_decisions WHERE page_id='page:firing' AND status='withdrawn'"
                    ),
                    1,
                    "{change}, failed={failed}"
                );
                due(&workspace);
                let next = claim(&workspace, "claim-successor");
                hold_successor(&workspace, &next);
                let waiting = window(&workspace.module, ProjectWorkspaceInboxWindowFilter::Inbox);
                assert_eq!(waiting.len(), if failed { 2 } else { 1 });
                let successor = waiting
                    .iter()
                    .find(|item| item.page_id == "page:successor")
                    .unwrap();
                assert_eq!(
                    successor.automation_decision.as_ref().unwrap().missed_count,
                    0
                );
            }
        }
    }

    #[test]
    fn terminal_status_preserves_admission_and_allows_the_next_folder_to_begin() {
        for terminal in ["done", "canceled"] {
            let workspace = seeded_workspace();
            apply_host(
                &workspace.module,
                "create-folder-project",
                ProjectWorkspaceIntent::CreateProject {
                    project_id: "project:folders".into(),
                    name: "Folders".into(),
                    description: String::new(),
                    appearance: None,
                    source_roots: vec![
                        nodex_platform::fixture_path!("/workspace/first").into(),
                        nodex_platform::fixture_path!("/workspace/second").into(),
                    ],
                    page_key_prefix: None,
                },
            );
            let mut input = task_input();
            input.project_id = Some("project:folders".into());
            input.cwds = Some(vec![
                nodex_platform::fixture_path!("/workspace/first").into(),
                nodex_platform::fixture_path!("/workspace/second").into(),
            ]);
            setup(&workspace, input);
            let scope = ProjectWorkspaceInboxScope::Project {
                project_id: "project:folders".into(),
            };
            confirm_item(
                &workspace,
                window_in(
                    &workspace.module,
                    scope.clone(),
                    ProjectWorkspaceInboxWindowFilter::Inbox,
                )
                .remove(0),
            );
            let lease = claim(&workspace, "claim-folders");
            automation(
                &workspace,
                "begin-first",
                AutomationIntent::BeginRun {
                    agent_selection: None,
                    message_id: None,
                    notification_policy: Default::default(),
                    run_id: "run:first".into(),
                    automation_id: "task".into(),
                    dispatch_id: Some(lease.dispatch_id.clone()),
                    session_id: None,
                    session_title: None,
                    source_cwd: Some(nodex_platform::fixture_path!("/workspace/first").into()),
                },
            );
            create_session_thread(
                &workspace.module,
                "first",
                "session:first",
                "thread:first",
                Some("project:folders"),
                1,
            );
            automation(
                &workspace,
                "bind-first",
                AutomationIntent::BindRunSession {
                    run_id: "run:first".into(),
                    session_id: "session:first".into(),
                    expected_revision: 1,
                },
            );
            set_status_by_hand(&workspace, "page:firing", terminal);
            assert_eq!(
                window_in(
                    &workspace.module,
                    scope,
                    ProjectWorkspaceInboxWindowFilter::Processed
                )[0]
                .automation_decision
                .as_ref()
                .unwrap()
                .status,
                AutomationDecisionStatus::Admitted
            );
            automation(
                &workspace,
                "begin-second",
                AutomationIntent::BeginRun {
                    agent_selection: None,
                    message_id: None,
                    notification_policy: Default::default(),
                    run_id: "run:second".into(),
                    automation_id: "task".into(),
                    dispatch_id: Some(lease.dispatch_id),
                    session_id: None,
                    session_title: None,
                    source_cwd: Some(nodex_platform::fixture_path!("/workspace/second").into()),
                },
            );
            assert_eq!(
                count(&workspace, "SELECT count(*) FROM automation_execution_runs"),
                2
            );
            assert_eq!(summary(&workspace.module).inbox_count, 0);
            workspace.kernel.writer().call(|c|{
                let slots=c.prepare("SELECT page_id,source_cwd FROM automation_execution_runs WHERE run_id IN('run:first','run:second') ORDER BY run_id")?.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
                assert_eq!(slots[0].0,"page:firing");assert_ne!(slots[0].0,slots[1].0);
                assert_eq!(slots[0].1,nodex_platform::fixture_path!("/workspace/first"));assert_eq!(slots[1].1,nodex_platform::fixture_path!("/workspace/second"));
                let work:String=c.query_row("SELECT value_json FROM block_properties WHERE block_id=?1 AND property_key='work'",[&slots[1].0],|r|r.get(0))?;
                let work:serde_json::Value=serde_json::from_str(&work).unwrap();assert_eq!(work["assignee"]["model"],"model:chosen");assert_eq!(work["auto_start"],false);Ok(())
            }).unwrap();
        }
    }

    #[test]
    fn deleting_a_claimed_but_unstarted_admission_withdraws_and_cancels_its_lease() {
        let workspace = seeded_workspace();
        setup(&workspace, task_input());
        confirm(&workspace);
        let lease = claim(&workspace, "claim-unstarted");
        automation(
            &workspace,
            "delete-claimed",
            AutomationIntent::DeleteAutomation {
                automation_id: "task".into(),
                expected_revision: 1,
            },
        );
        assert_eq!(
            item(&workspace).automation_decision.unwrap().status,
            AutomationDecisionStatus::Withdrawn
        );
        assert_eq!(
            count(
                &workspace,
                "SELECT count(*) FROM automation_execution_leases WHERE purpose='run' AND status='cancelled'"
            ),
            1
        );
        assert_eq!(
            count(&workspace, "SELECT count(*) FROM automation_execution_runs"),
            0
        );
        let error = workspace
            .kernel
            .writer()
            .call(move |c| crate::automation::firing::require_admitted(c, &lease.dispatch_id))
            .unwrap_err();
        assert_eq!(
            error.code,
            crate::infrastructure::sqlite::StoreErrorCode::Conflict
        );
    }

    #[test]
    fn failed_waiting_firing_folds_due_times_and_retries_the_same_admission() {
        for hold_first in [false, true] {
            let workspace = seeded_workspace();
            setup(&workspace, task_input());
            confirm(&workspace);
            let admitted = claim(&workspace, "claim-admitted");
            due(&workspace);
            let successor = claim(&workspace, "claim-successor");
            assert_eq!(successor.purpose, AutomationLeasePurpose::Hold);
            if hold_first {
                hold_successor(&workspace, &successor);
            }
            fail_before_chat(&workspace, &admitted);
            if !hold_first {
                hold_successor(&workspace, &successor);
            }
            let waiting = window(&workspace.module, ProjectWorkspaceInboxWindowFilter::Inbox);
            assert_eq!(waiting.len(), 2, "hold_first={hold_first}");
            let message = waiting
                .iter()
                .find(|item| item.page_id == "page:firing")
                .unwrap();
            let firing = message.automation_decision.as_ref().unwrap();
            assert_eq!(message.page_id, "page:firing");
            assert_eq!(firing.status, AutomationDecisionStatus::Failed);
            assert_eq!(firing.missed_count, 1);
            assert_eq!(
                firing.last_scheduled_for_ms,
                successor.scheduled_for_ms.max(admitted.scheduled_for_ms)
            );
            due(&workspace);
            let another = claim(&workspace, "claim-another");
            apply_host(
                &workspace.module,
                "fold-another",
                ProjectWorkspaceIntent::HoldAutomationDecision {
                    lease_id: another.lease_id,
                    page_id: "page:another".into(),
                    document_id: "document:another".into(),
                    title: "Another report".into(),
                },
            );
            assert_eq!(
                item(&workspace).automation_decision.unwrap().missed_count,
                2
            );
            assert_eq!(summary(&workspace.module).inbox_count, 2);
            if hold_first {
                // The partial unique index must include a failed run waiting for Retry.
                assert!(workspace.kernel.writer().call(|c| {
                    c.execute("UPDATE automation_decisions SET status='held',waiting_in_inbox=1 WHERE page_id='page:successor'", [])?;
                    Ok(())
                }).is_err());
            }
            apply_host(
                &workspace.module,
                "retry-failed",
                ProjectWorkspaceIntent::RetryInboxDispatch {
                    proposal_id: message.proposal.as_ref().unwrap().proposal_id.clone(),
                },
            );
            let retried = claim(&workspace, "claim-retry");
            assert_eq!(retried.dispatch_id, admitted.dispatch_id);
            assert_eq!(retried.admission, admitted.admission);
            assert_eq!(summary(&workspace.module).inbox_count, 1);
        }
    }

    #[test]
    fn scheduled_messages_reject_explicit_suggestions_with_the_task_decision_reason() {
        let workspace = seeded_workspace();
        setup(&workspace, task_input());
        let message = item(&workspace);
        let proposal = message.proposal.as_ref().unwrap();
        assert_eq!(
            apply_host_error(
                &workspace.module,
                "auto-confirm-task",
                ProjectWorkspaceIntent::ConfirmInboxDispatch {
                    skill_invocations: vec![],
                    confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::Nodex,
                    expected_store_epoch: "epoch-1".into(),
                    proposal_id: proposal.proposal_id.clone(),
                    expected_revision: proposal.revision,
                    action: Some(proposal.action.clone()),
                    session_id: None,
                    basis: vec![message.basis.clone()],
                    execution_selection: None,
                }
            ),
            CoreErrorCode::Unauthorized
        );
        let error = workspace.module.apply(&host(), request("suggest-firing", ProjectWorkspaceIntent::RequestInboxSuggestion {
            request_id: "suggest:task".into(), mode: nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionMode::Grouped,
            page_ids: vec![message.page_id], basis: vec![message.basis], proposal_id: None, expected_revision: None, correction: None,
        })).unwrap_err();
        assert_eq!(
            error.message,
            "An Automation decision uses its saved action."
        );
        assert!(requests(&workspace.module).is_empty());
        assert!(pending(&workspace.module).is_empty());
    }

    #[test]
    fn inbox_scheduled_admission_preserves_a_seventy_kib_prompt() {
        let workspace = seeded_workspace();
        let prompt = "x".repeat(70 * 1024);
        let mut input = task_input();
        input.prompt = Some(prompt.clone());
        let hold = setup(&workspace, input);
        assert!(item(&workspace).body_truncated);
        confirm(&workspace);
        let run = claim(&workspace, "claim-large-prompt");
        assert_eq!(run.dispatch_id, hold.dispatch_id);
        assert_eq!(run.purpose, AutomationLeasePurpose::Run);
        assert_eq!(run.admission.unwrap().prompt, prompt);
    }

    #[test]
    fn hold_folds_and_edited_confirmation_admits_only_the_reviewed_text() {
        let workspace = seeded_workspace();
        let lease = setup(&workspace, task_input());
        let first = item(&workspace);
        assert_eq!(first.title, "Daily report · today");
        assert_eq!(first.proposal.as_ref().unwrap().target_project_name, None);
        assert!(first.proposal.as_ref().unwrap().chat.is_none());
        assert_eq!(first.kind, Some(ProjectWorkspaceInboxEntryKind::Todo));
        assert_eq!(
            first.suggestion_state,
            ProjectWorkspaceInboxSuggestionState::Settled
        );
        assert_eq!(
            first.proposal.as_ref().unwrap().origin,
            ProjectWorkspaceInboxProposalOrigin::Automation
        );
        assert!(
            matches!(first.source,ProjectWorkspaceInboxSource::Automation {ref label,..} if label=="Daily report")
        );
        assert!(next_run(&workspace) > 0);
        assert_eq!(
            status_of(&workspace, "page:firing").as_deref(),
            Some("triage")
        );
        assert!(pending(&workspace.module).is_empty());
        hold(&workspace, "hold-lost-reply", &lease);
        assert_eq!(count(&workspace, "SELECT count(*) FROM inbox_entries"), 1);
        due(&workspace);
        let second = claim(&workspace, "claim-fold");
        hold(&workspace, "fold", &second);
        assert_eq!(count(&workspace, "SELECT count(*) FROM inbox_entries"), 1);
        assert_eq!(count(&workspace, "SELECT count(*) FROM inbox_proposals"), 1);
        assert_eq!(
            item(&workspace).automation_decision.unwrap().missed_count,
            1
        );
        let before = item(&workspace);
        apply_host(
            &workspace.module,
            "edit-firing",
            ProjectWorkspaceIntent::EditInboxMessage {
                page_id: before.page_id.clone(),
                basis: before.basis.clone(),
                original_body: before.body,
                body: "Report only the regression fixes".into(),
            },
        );
        let after = item(&workspace);
        assert_eq!(
            after.proposal.as_ref().unwrap().basis,
            vec![after.basis.clone()]
        );
        assert_eq!(
            after.proposal.as_ref().unwrap().proposal_id,
            first.proposal.unwrap().proposal_id
        );
        assert_eq!(after.title, "Daily report · today");
        confirm(&workspace);
        assert_eq!(
            status_of(&workspace, "page:firing").as_deref(),
            Some("doing")
        );
        assert_eq!(
            count(
                &workspace,
                "SELECT count(*) FROM change_log WHERE operation_id='confirm-task' AND kind='automation.changed'"
            ),
            1
        );
        assert_eq!(
            count(
                &workspace,
                "SELECT count(DISTINCT commit_seq) FROM local_commit_effects WHERE change_log_seq IN (SELECT seq FROM change_log WHERE operation_id='confirm-task')"
            ),
            1
        );
        assert_eq!(summary(&workspace.module).inbox_count, 0);
        assert_eq!(count(&workspace, "SELECT count(*) FROM inbox_handoffs"), 0);
        assert_eq!(
            count(&workspace, "SELECT count(*) FROM project_sessions"),
            0
        );
        let scheduled = next_run(&workspace);
        let run = claim(&workspace, "claim-run");
        assert_eq!(run.dispatch_id, lease.dispatch_id);
        assert_eq!(run.purpose, AutomationLeasePurpose::Run);
        let admission = run.admission.unwrap();
        assert_eq!(admission.prompt, "Report only the regression fixes");
        assert_eq!(
            admission.agent.unwrap().model.as_deref(),
            Some("model:chosen")
        );
        automation(
            &workspace,
            "complete",
            AutomationIntent::CompleteLease {
                lease_id: run.lease_id,
            },
        );
        assert_eq!(
            item(&workspace).automation_decision.unwrap().status,
            AutomationDecisionStatus::Completed
        );
        assert_eq!(next_run(&workspace), scheduled);
    }

    #[test]
    fn cron_proposal_names_its_project_before_a_run_has_a_chat() {
        let workspace = seeded_workspace();
        super::super::test_support::create_project(
            &workspace.module,
            "project-for-task",
            "project:scheduled",
        );
        let mut input = task_input();
        input.project_id = Some("project:scheduled".into());
        input.cwds = Some(vec![
            nodex_platform::fixture_path!("/workspace/project:scheduled").into(),
        ]);
        setup(&workspace, input);
        let held = window_in(
            &workspace.module,
            ProjectWorkspaceInboxScope::Project {
                project_id: "project:scheduled".into(),
            },
            ProjectWorkspaceInboxWindowFilter::Inbox,
        )
        .remove(0);
        let proposal = held.proposal.as_ref().unwrap();
        assert_eq!(
            proposal.target_project_name.as_deref(),
            Some("project:scheduled")
        );
        assert!(proposal.chat.is_none());
        confirm_item(&workspace, held);
        let confirmed = window_in(
            &workspace.module,
            ProjectWorkspaceInboxScope::Project {
                project_id: "project:scheduled".into(),
            },
            ProjectWorkspaceInboxWindowFilter::Processed,
        )
        .remove(0);
        let proposal = confirmed.proposal.unwrap();
        assert_eq!(
            proposal.target_project_name.as_deref(),
            Some("project:scheduled")
        );
        assert!(proposal.chat.is_none());
    }

    #[test]
    fn heartbeat_proposal_links_its_destination_without_an_automation_run() {
        let workspace = seeded_workspace();
        super::super::test_support::create_project(
            &workspace.module,
            "heartbeat-project",
            "project:heartbeat",
        );
        create_session_thread(
            &workspace.module,
            "heartbeat-chat",
            "session:heartbeat",
            "thread:heartbeat",
            Some("project:heartbeat"),
            1,
        );
        let mut input = task_input();
        input.kind = AutomationExecutionKind::Heartbeat;
        input.target_session_id = Some("session:heartbeat".into());
        setup(&workspace, input);
        let scope = ProjectWorkspaceInboxScope::Project {
            project_id: "project:heartbeat".into(),
        };
        let held = window_in(
            &workspace.module,
            scope.clone(),
            ProjectWorkspaceInboxWindowFilter::Inbox,
        )
        .remove(0);
        let proposal = held.proposal.as_ref().unwrap();
        assert_eq!(proposal.target_project_name, None);
        assert_eq!(
            proposal.chat.as_ref().unwrap().session_id,
            "session:heartbeat"
        );
        confirm_item(&workspace, held);
        let confirmed = window_in(
            &workspace.module,
            scope.clone(),
            ProjectWorkspaceInboxWindowFilter::Processed,
        )
        .remove(0);
        let proposal = confirmed.proposal.unwrap();
        assert_eq!(proposal.target_project_name, None);
        assert_eq!(proposal.chat.unwrap().session_id, "session:heartbeat");
        let lease = claim(&workspace, "heartbeat-run");
        automation(
            &workspace,
            "complete-heartbeat",
            AutomationIntent::CompleteLease {
                lease_id: lease.lease_id,
            },
        );
        let completed = window_in(
            &workspace.module,
            scope,
            ProjectWorkspaceInboxWindowFilter::Processed,
        )
        .remove(0);
        assert_eq!(
            completed.proposal.unwrap().chat.unwrap().session_id,
            "session:heartbeat"
        );
        assert_eq!(
            count(&workspace, "SELECT count(*) FROM automation_execution_runs"),
            0
        );
    }

    #[test]
    fn closing_admitted_work_does_not_revoke_admission_on_a_late_failure() {
        let workspace = seeded_workspace();
        setup(&workspace, task_input());
        confirm(&workspace);
        let lease = claim(&workspace, "claim-before-skip");
        set_status_by_hand(&workspace, "page:firing", "done");
        automation(
            &workspace,
            "fail-after-skip",
            AutomationIntent::FailLease {
                lease_id: lease.lease_id,
                retry_delay_ms: None,
                failure: nodex_core_contracts::automation::AutomationFailure {
                    stage: nodex_core_contracts::automation::AutomationFailureStage::Admission,
                    code: nodex_core_contracts::automation::AutomationFailureCode::Unknown,
                    params: Default::default(),
                    detail: Some("runtime_unavailable".into()),
                },
            },
        );
        let skipped = item(&workspace);
        assert_eq!(
            skipped.automation_decision.unwrap().status,
            AutomationDecisionStatus::Failed
        );
        assert_eq!(
            skipped.proposal.unwrap().state,
            ProjectWorkspaceInboxProposalState::Completed
        );
        assert_eq!(summary(&workspace.module).inbox_count, 1);
    }

    #[test]
    fn retryable_and_terminal_failures_keep_the_schedule_and_retry_the_same_admission() {
        let workspace = seeded_workspace();
        setup(&workspace, task_input());
        confirm(&workspace);
        let scheduled = next_run(&workspace);
        let first = claim(&workspace, "run:1");
        automation(
            &workspace,
            "retry-delay",
            AutomationIntent::FailLease {
                lease_id: first.lease_id,
                retry_delay_ms: Some(0),
                failure: nodex_core_contracts::automation::AutomationFailure {
                    stage: nodex_core_contracts::automation::AutomationFailureStage::Admission,
                    code: nodex_core_contracts::automation::AutomationFailureCode::Unknown,
                    params: Default::default(),
                    detail: Some("runtime_unavailable".into()),
                },
            },
        );
        assert_eq!(
            item(&workspace).automation_decision.unwrap().status,
            AutomationDecisionStatus::Admitted
        );
        let second = claim(&workspace, "run:2");
        assert_eq!(second.attempt, first.attempt + 1);
        assert_eq!(second.dispatch_id, first.dispatch_id);
        automation(
            &workspace,
            "fail-terminal",
            AutomationIntent::FailLease {
                lease_id: second.lease_id,
                retry_delay_ms: None,
                failure: nodex_core_contracts::automation::AutomationFailure {
                    stage: nodex_core_contracts::automation::AutomationFailureStage::Admission,
                    code: nodex_core_contracts::automation::AutomationFailureCode::Unknown,
                    params: Default::default(),
                    detail: Some("runtime_unavailable".into()),
                },
            },
        );
        let failed = item(&workspace);
        let firing = failed.automation_decision.unwrap();
        assert_eq!(firing.status, AutomationDecisionStatus::Failed);
        assert_eq!(
            firing.failure_message.as_deref(),
            Some("runtime_unavailable")
        );
        assert_eq!(summary(&workspace.module).inbox_count, 2);
        assert_eq!(next_run(&workspace), scheduled);
        let proposal = failed.proposal.unwrap();
        assert_eq!(proposal.state, ProjectWorkspaceInboxProposalState::Failed);
        assert_eq!(
            proposal.failure_kind,
            Some(nodex_core_contracts::inbox::ProjectWorkspaceInboxFailureKind::Rejected)
        );
        assert_eq!(
            proposal.failure_message.as_deref(),
            Some("runtime_unavailable")
        );
        apply_host(
            &workspace.module,
            "retry-inbox",
            ProjectWorkspaceIntent::RetryInboxDispatch {
                proposal_id: proposal.proposal_id,
            },
        );
        assert_eq!(summary(&workspace.module).inbox_count, 1);
        let retried = item(&workspace);
        assert_eq!(
            retried.automation_decision.unwrap().status,
            AutomationDecisionStatus::Admitted
        );
        let proposal = retried.proposal.unwrap();
        assert_eq!(
            proposal.state,
            ProjectWorkspaceInboxProposalState::Completed
        );
        assert_eq!(proposal.failure_kind, None);
        assert_eq!(proposal.failure_message, None);
        let third = claim(&workspace, "run:3");
        assert_eq!(third.attempt, second.attempt + 1);
        assert_eq!(third.admission, second.admission);
        // Expiry reclaims the same dispatch without re-reading the current definition.
        let id = third.lease_id.clone();
        workspace.kernel.writer().call(move |c|{c.execute("UPDATE automation_execution_leases SET claimed_at_ms=0,expires_at_ms=1 WHERE lease_id=?1",[id])?;Ok(())}).unwrap();
        let fourth = claim(&workspace, "run:4");
        assert_eq!(fourth.attempt, third.attempt + 1);
        assert_eq!(fourth.admission, third.admission);
        automation(
            &workspace,
            "retry-success",
            AutomationIntent::CompleteLease {
                lease_id: fourth.lease_id,
            },
        );
        assert_eq!(summary(&workspace.module).inbox_count, 0);
    }

    #[test]
    fn skip_reopen_and_task_deletion_fence_future_admission() {
        let workspace = seeded_workspace();
        setup(&workspace, task_input());
        apply_host(
            &workspace.module,
            "skip",
            ProjectWorkspaceIntent::MarkInboxMessagesDone {
                page_ids: vec!["page:firing".into()],
            },
        );
        assert_eq!(
            item(&workspace).automation_decision.unwrap().status,
            AutomationDecisionStatus::Skipped
        );
        assert_eq!(item(&workspace).page_status.unwrap().id, "done");
        apply_host(
            &workspace.module,
            "reopen",
            ProjectWorkspaceIntent::ReturnInboxMessages {
                page_ids: vec!["page:firing".into()],
            },
        );
        assert_eq!(
            item(&workspace).automation_decision.unwrap().status,
            AutomationDecisionStatus::Held
        );
        automation(
            &workspace,
            "delete-task",
            AutomationIntent::DeleteAutomation {
                automation_id: "task".into(),
                expected_revision: 1,
            },
        );
        let withdrawn = item(&workspace);
        assert_eq!(
            withdrawn.automation_decision.unwrap().status,
            AutomationDecisionStatus::Withdrawn
        );
        let proposal = withdrawn.proposal.unwrap();
        let error = workspace
            .module
            .apply(
                &host(),
                request(
                    "confirm-deleted",
                    ProjectWorkspaceIntent::ConfirmInboxDispatch {
                        skill_invocations: vec![],
                        confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::User,
                        expected_store_epoch: "epoch-1".into(),
                        proposal_id: proposal.proposal_id,
                        expected_revision: proposal.revision,
                        action: None,
                        session_id: None,
                        basis: vec![withdrawn.basis],
                        execution_selection: None,
                    },
                ),
            )
            .unwrap_err();
        assert_eq!(error.code, CoreErrorCode::Conflict);
        assert!(error.message.contains("no longer exists"));
    }

    #[test]
    fn deleting_an_unclaimed_admission_withdraws_it_without_creating_a_run() {
        let workspace = seeded_workspace();
        setup(&workspace, task_input());
        confirm(&workspace);
        automation(
            &workspace,
            "delete-admitted",
            AutomationIntent::DeleteAutomation {
                automation_id: "task".into(),
                expected_revision: 1,
            },
        );
        assert_eq!(
            item(&workspace).automation_decision.unwrap().status,
            AutomationDecisionStatus::Withdrawn
        );
        assert_eq!(
            count(&workspace, "SELECT count(*) FROM automation_execution_runs"),
            0
        );
        let module = AutomationModule::new("profile-1", "library-1", &workspace.kernel);
        let snapshot = module
            .read(
                &host(),
                ModuleReadRequest {
                    contract_version: nodex_core_contracts::AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::DueWork {
                        lane: AutomationDueWorkLane::Automations,
                    },
                },
            )
            .unwrap();
        let AutomationReadValue::DueWork { plan } = snapshot.value else {
            panic!("due work")
        };
        assert!(!plan.due_now);
        assert_eq!(plan.next_wake_at_ms, None);
    }

    #[test]
    fn reopening_a_skip_refuses_a_second_held_decision_and_deleting_withdraws_the_message() {
        let workspace = seeded_workspace();
        setup(&workspace, task_input());
        apply_host(
            &workspace.module,
            "skip-first",
            ProjectWorkspaceIntent::MarkInboxMessagesDone {
                page_ids: vec!["page:firing".into()],
            },
        );
        assert_eq!(
            item(&workspace).automation_decision.unwrap().status,
            AutomationDecisionStatus::Skipped
        );
        assert_eq!(item(&workspace).page_status.unwrap().id, "done");
        due(&workspace);
        let second = claim(&workspace, "second-hold");
        apply_host(
            &workspace.module,
            "hold-second",
            ProjectWorkspaceIntent::HoldAutomationDecision {
                lease_id: second.lease_id,
                page_id: "page:second".into(),
                document_id: "document:second".into(),
                title: "Next report".into(),
            },
        );
        let code = apply_host_error(
            &workspace.module,
            "reopen-conflict",
            ProjectWorkspaceIntent::ReturnInboxMessages {
                page_ids: vec!["page:firing".into()],
            },
        );
        assert_eq!(code, CoreErrorCode::Conflict);
        assert_eq!(
            item(&workspace).automation_decision.unwrap().status,
            AutomationDecisionStatus::Skipped
        );
        apply_host(
            &workspace.module,
            "delete-message",
            ProjectWorkspaceIntent::DeleteInboxMessages {
                page_ids: vec!["page:second".into()],
            },
        );
        assert_eq!(
            count(
                &workspace,
                "SELECT count(*) FROM automation_decisions WHERE page_id='page:second' AND status='withdrawn'"
            ),
            1
        );
        assert_eq!(
            count(
                &workspace,
                "SELECT count(*) FROM inbox_entries WHERE page_id='page:second'"
            ),
            0
        );
    }

    #[test]
    fn deleting_an_admitted_message_erases_its_frozen_prompt_and_fences_pending_runs() {
        let workspace = seeded_workspace();
        setup(&workspace, task_input());
        confirm(&workspace);
        let lease = claim(&workspace, "claim-before-delete");
        let scheduled = next_run(&workspace);
        automation(
            &workspace,
            "begin-pending",
            AutomationIntent::BeginRun {
                agent_selection: None,
                message_id: None,
                notification_policy: Default::default(),
                run_id: "pending-run".into(),
                automation_id: "task".into(),
                dispatch_id: Some(lease.dispatch_id),
                session_id: None,
                session_title: None,
                source_cwd: None,
            },
        );
        apply_host(
            &workspace.module,
            "erase-admission",
            ProjectWorkspaceIntent::DeleteInboxMessages {
                page_ids: vec!["page:firing".into()],
            },
        );
        assert_eq!(
            count(
                &workspace,
                "SELECT count(*) FROM automation_decisions WHERE admission_prompt IS NOT NULL OR admission_agent_json IS NOT NULL OR admitted_at_ms IS NOT NULL OR frozen_action_json<>'{}'"
            ),
            0
        );
        automation(
            &workspace,
            "settle-erased",
            AutomationIntent::FailLease {
                lease_id: lease.lease_id,
                retry_delay_ms: None,
                failure: nodex_core_contracts::automation::AutomationFailure {
                    stage: nodex_core_contracts::automation::AutomationFailureStage::Admission,
                    code: nodex_core_contracts::automation::AutomationFailureCode::Unknown,
                    params: Default::default(),
                    detail: Some("message_deleted".into()),
                },
            },
        );
        assert_eq!(next_run(&workspace), scheduled);
        create_session_thread(
            &workspace.module,
            "late",
            "session:late",
            "thread:late",
            None,
            1,
        );
        let error = AutomationModule::new("profile-1", "library-1", &workspace.kernel)
            .apply(
                &host(),
                ModuleApplyRequest {
                    contract_version: nodex_core_contracts::AUTOMATION_CONTRACT_VERSION,
                    operation_id: "late-bind".into(),
                    store_epoch: StoreEpoch("epoch-1".into()),
                    intent: AutomationIntent::BindRunSession {
                        run_id: "pending-run".into(),
                        session_id: "session:late".into(),
                        expected_revision: 1,
                    },
                },
            )
            .unwrap_err();
        assert_eq!(error.code, CoreErrorCode::Conflict);
    }

    #[test]
    fn hold_is_atomic_with_its_receipt_and_reclaimed_leases_keep_the_dispatch() {
        let workspace = seeded_workspace();
        automation(
            &workspace,
            "create-task",
            AutomationIntent::CreateAutomation {
                automation_id: "task".into(),
                automation: task_input(),
            },
        );
        due(&workspace);
        let lease = claim(&workspace, "claim-expiring");
        let id = lease.lease_id.clone();
        workspace.kernel.writer().call(move |c| {
            c.execute("UPDATE automation_execution_leases SET claimed_at_ms=0,expires_at_ms=1 WHERE lease_id=?1",[id])?;
            c.execute_batch("CREATE TEMP TRIGGER reject_hold_receipt BEFORE INSERT ON core_module_receipts WHEN NEW.operation_id='hold-fails' BEGIN SELECT RAISE(ABORT,'receipt fault'); END;")?;
            Ok(())
        }).unwrap();
        let reclaimed = claim(&workspace, "reclaim-hold");
        assert_eq!(reclaimed.dispatch_id, lease.dispatch_id);
        assert_eq!(reclaimed.attempt, lease.attempt + 1);
        let intent = ProjectWorkspaceIntent::HoldAutomationDecision {
            lease_id: reclaimed.lease_id,
            page_id: "page:firing".into(),
            document_id: "document:firing".into(),
            title: "Daily report".into(),
        };
        assert!(
            workspace
                .module
                .apply(&host(), request("hold-fails", intent.clone()))
                .is_err()
        );
        assert_eq!(
            count(&workspace, "SELECT count(*) FROM automation_decisions"),
            0
        );
        assert_eq!(count(&workspace, "SELECT count(*) FROM inbox_entries"), 0);
        assert_eq!(next_run(&workspace), 0);
        workspace
            .kernel
            .writer()
            .call(|c| {
                c.execute_batch("DROP TRIGGER reject_hold_receipt")?;
                Ok(())
            })
            .unwrap();
        apply_host(&workspace.module, "hold-fails", intent.clone());
        apply_host(&workspace.module, "hold-fails", intent);
        assert_eq!(count(&workspace, "SELECT count(*) FROM inbox_entries"), 1);
    }

    #[test]
    fn prompt_refresh_only_rewrites_the_original_message() {
        let workspace = seeded_workspace();
        let lease = setup(&workspace, task_input());
        let mut input = task_input();
        input.prompt = Some("Updated instructions".into());
        automation(
            &workspace,
            "update-prompt",
            AutomationIntent::UpdateAutomation {
                automation_id: "task".into(),
                expected_revision: 1,
                status: AutomationStatus::Active,
                automation: input.clone(),
            },
        );
        apply_host(
            &workspace.module,
            "refresh",
            ProjectWorkspaceIntent::RefreshAutomationDecision {
                dispatch_id: lease.dispatch_id.clone(),
            },
        );
        let refreshed = item(&workspace);
        apply_host(
            &workspace.module,
            "refresh-unchanged",
            ProjectWorkspaceIntent::RefreshAutomationDecision {
                dispatch_id: lease.dispatch_id.clone(),
            },
        );
        assert_eq!(item(&workspace).basis, refreshed.basis);
        assert_eq!(refreshed.body, "Updated instructions");
        assert_eq!(
            refreshed.proposal.unwrap().basis,
            vec![refreshed.basis.clone()]
        );
        apply_host(
            &workspace.module,
            "edit",
            ProjectWorkspaceIntent::EditInboxMessage {
                page_id: refreshed.page_id,
                basis: refreshed.basis,
                original_body: refreshed.body,
                body: "My instructions".into(),
            },
        );
        input.prompt = Some("Further definition change".into());
        automation(
            &workspace,
            "update-again",
            AutomationIntent::UpdateAutomation {
                automation_id: "task".into(),
                expected_revision: 2,
                status: AutomationStatus::Active,
                automation: input,
            },
        );
        apply_host(
            &workspace.module,
            "refresh-edited",
            ProjectWorkspaceIntent::RefreshAutomationDecision {
                dispatch_id: lease.dispatch_id,
            },
        );
        assert_eq!(item(&workspace).body, "My instructions");
    }

    #[test]
    fn definition_runbook_title_follows_renames_and_clears_for_inactive_pages() {
        use nodex_core_contracts::document::{DocumentBlockOperation, OwnedDocumentIntent};
        let workspace = seeded_workspace();
        super::super::test_support::create_library_page(&workspace, "page:runbook", PROJECT);
        let mut input = task_input();
        input.runbook_page_id = Some("page:runbook".into());
        setup(&workspace, input);
        let read_title = || {
            let result = AutomationModule::new("profile-1", "library-1", &workspace.kernel)
                .read(
                    &host(),
                    ModuleReadRequest {
                        contract_version: nodex_core_contracts::AUTOMATION_CONTRACT_VERSION,
                        read: AutomationRead::Automation {
                            automation_id: "task".into(),
                        },
                    },
                )
                .unwrap();
            let AutomationReadValue::Automation { item } = result.value else {
                panic!("definition");
            };
            item.unwrap().runbook_title
        };
        assert_eq!(read_title().as_deref(), Some("page:runbook"));
        let head = workspace
            .kernel
            .readers()
            .read_default(|c| crate::document::read_document_authority(c, "document:page:runbook"))
            .unwrap()
            .unwrap()
            .head;
        crate::document::OwnedDocumentModule::new("profile-1", "library-1", &workspace.kernel)
            .apply(
                &host(),
                ModuleApplyRequest {
                    contract_version: nodex_core_contracts::OWNED_DOCUMENT_CONTRACT_VERSION,
                    operation_id: "rename-runbook".into(),
                    store_epoch: StoreEpoch("epoch-1".into()),
                    intent: OwnedDocumentIntent::ApplyOperationBatch {
                        document_id: head.id,
                        generation: head.generation,
                        expected_head_seq: head.head_seq,
                        operations: vec![DocumentBlockOperation::SetTitle {
                            title: "Current runbook".into(),
                        }],
                        actor: serde_json::json!({"kind":"user"}),
                    },
                },
            )
            .unwrap();
        assert_eq!(read_title().as_deref(), Some("Current runbook"));
        change_message_lifecycle(&workspace, "page:runbook", "archive");
        assert_eq!(read_title(), None);
        change_message_lifecycle(&workspace, "page:runbook", "unarchive");
        assert_eq!(read_title().as_deref(), Some("Current runbook"));
        change_message_lifecycle(&workspace, "page:runbook", "delete");
        assert_eq!(read_title(), None);
    }

    #[test]
    fn automation_settlement_follows_the_work_page_and_respects_person_status() {
        for (state, manual, expected) in [
            (AutomationRunState::Quiet, false, "done"),
            (AutomationRunState::Reported, false, "review"),
            (AutomationRunState::Quiet, true, "canceled"),
        ] {
            let workspace = seeded_workspace();
            let mut input = task_input();
            let policy = if state == AutomationRunState::Reported {
                AutomationNotificationPolicy::EveryRun
            } else {
                AutomationNotificationPolicy::WhenReported
            };
            input.notification_policy = Some(policy);
            setup(&workspace, input);
            confirm(&workspace);
            let lease = claim(&workspace, "claim-execution");
            automation(
                &workspace,
                "begin",
                AutomationIntent::BeginRun {
                    agent_selection: None,
                    message_id: None,
                    notification_policy: policy,
                    run_id: "run:task".into(),
                    automation_id: "task".into(),
                    dispatch_id: Some(lease.dispatch_id),
                    session_id: None,
                    session_title: None,
                    source_cwd: None,
                },
            );
            create_session_thread(
                &workspace.module,
                "execution",
                "session:task",
                "thread:task",
                None,
                1,
            );
            automation(
                &workspace,
                "bind",
                AutomationIntent::BindRunSession {
                    run_id: "run:task".into(),
                    session_id: "session:task".into(),
                    expected_revision: 1,
                },
            );

            if manual {
                set_status_by_hand(&workspace, "page:firing", "canceled");
            }
            automation(
                &workspace,
                "settle",
                AutomationIntent::SettleRun {
                    run_id: "run:task".into(),
                    expected_revision: 2,
                    state,
                    summary: Some("Report prepared".into()),
                },
            );
            automation(
                &workspace,
                "complete",
                AutomationIntent::CompleteLease {
                    lease_id: lease.lease_id,
                },
            );
            assert_eq!(
                status_of(&workspace, "page:firing").as_deref(),
                Some(expected)
            );
            if state == AutomationRunState::Reported {
                workspace.kernel.readers().read_default(|c| {
                    let report:String=c.query_row("SELECT report_summary FROM project_session_pages WHERE page_id='page:firing' AND session_id='session:task' AND report_outcome='ready'",[],|row|row.get(0))?;
                    assert_eq!(report,"Report prepared");
                    Ok(())
                }).unwrap();
            }
        }
    }

    /// Moves a Page into the Database that holds `sibling`, where it gets a Status.
    fn place_beside(workspace: &TestWorkspace, page_id: &str, sibling: &str) {
        crate::database::DatabaseModule::new("profile-1", "library-1", &workspace.kernel)
            .apply(
                &host(),
                ModuleApplyRequest {
                    contract_version: DATABASE_CONTRACT_VERSION,
                    operation_id: format!("place-{page_id}"),
                    store_epoch: StoreEpoch("epoch-1".into()),
                    intent: vec![DatabaseIntent::TransferPage {
                        page_id: page_id.into(),
                        expected_parent_revision: 1,
                        expected_active_membership_revision: 0,
                        target:
                            nodex_core_contracts::database::DatabaseTransferTarget::DataSource {
                                data_source_id: page_parent(workspace, sibling),
                            },
                    }],
                },
            )
            .unwrap();
    }

    #[test]
    fn a_run_that_maintains_a_page_reports_there_without_a_work_page_or_a_status_change() {
        let workspace = seeded_workspace();
        send(
            &workspace.module,
            "sibling",
            "Gives the maintained Page a Status",
        );
        for page in ["page:brief", "page:runbook"] {
            super::super::test_support::create_library_page(&workspace, page, PROJECT);
        }
        place_beside(&workspace, "page:brief", "page:sibling");
        let status = status_of(&workspace, "page:brief");
        assert!(status.is_some());
        let mut input = task_input();
        input.mode = Some(AutomationMode::Run);
        input.model = Some("model:chosen".into());
        input.runbook_page_id = Some("page:runbook".into());
        input.maintained_page_id = Some("page:brief".into());
        let created = automation(
            &workspace,
            "create",
            AutomationIntent::CreateAutomation {
                automation_id: "task".into(),
                automation: input.clone(),
            },
        );
        let definition = &created.committed.value.automations[0];
        assert_eq!(
            definition.maintained_page_title.as_deref(),
            Some("page:brief")
        );
        automation(
            &workspace,
            "run-now",
            AutomationIntent::DispatchNow {
                automation_id: "task".into(),
            },
        );
        let lease = claim(&workspace, "claim-execution");
        // The Page a run maintains was frozen with its decision.
        input.maintained_page_id = None;
        automation(
            &workspace,
            "edit",
            AutomationIntent::UpdateAutomation {
                automation_id: "task".into(),
                expected_revision: created.committed.value.automations[0].automation_revision,
                status: AutomationStatus::Active,
                automation: input.clone(),
            },
        );
        let pages = count(&workspace, "SELECT count(*) FROM pages");
        let begun = automation(
            &workspace,
            "begin",
            AutomationIntent::BeginRun {
                agent_selection: None,
                message_id: None,
                notification_policy: Default::default(),
                run_id: "run:task".into(),
                automation_id: "task".into(),
                dispatch_id: Some(lease.dispatch_id),
                session_id: None,
                session_title: None,
                source_cwd: None,
            },
        );
        let run = &begun.committed.value.runs[0];
        assert_eq!(run.page_id, None);
        assert_eq!(run.maintained_page_id.as_deref(), Some("page:brief"));
        assert_eq!(count(&workspace, "SELECT count(*) FROM pages"), pages);
        create_session_thread(
            &workspace.module,
            "execution",
            "session:task",
            "thread:task",
            None,
            1,
        );
        automation(
            &workspace,
            "bind",
            AutomationIntent::BindRunSession {
                run_id: "run:task".into(),
                session_id: "session:task".into(),
                expected_revision: run.run_revision,
            },
        );
        super::super::test_support::apply(
            &workspace.module,
            "admit-report",
            ProjectWorkspaceIntent::AdmitTurnAuthority {
                thread_id: "thread:task".into(),
                turn_id: "turn:report".into(),
                root_thread_id: "thread:task".into(),
                actor_project_id: None,
            },
        );
        // It names no Page: the chat also links the runbook, and only the maintained Page is its own.
        apply_host(
            &workspace.module,
            "report",
            ProjectWorkspaceIntent::AgentCommand {
                provenance: Box::new(AgentTurnProvenance {
                    profile_id: "profile-1".into(),
                    authority: ProjectWorkspaceTurnAuthority {
                        thread_id: "thread:task".into(),
                        turn_id: "turn:report".into(),
                        root_thread_id: "thread:task".into(),
                        actor_project_id: None,
                        library_id: "library-1".into(),
                        store_epoch: "epoch-1".into(),
                        runtime: None,
                    },
                }),
                intent: Box::new(ProjectWorkspaceIntent::ReportPageWork {
                    page_id: None,
                    outcome: nodex_core_contracts::workspace::WorkReportOutcome::Ready,
                    summary: "Two releases slipped".into(),
                }),
            },
        );
        assert_eq!(
            count(
                &workspace,
                "SELECT count(*) FROM project_session_pages WHERE session_id='session:task'
                   AND page_id='page:brief' AND report_summary='Two releases slipped'"
            ),
            1
        );
        assert_eq!(status_of(&workspace, "page:brief"), status);
        assert_eq!(
            count(&workspace, "SELECT count(*) FROM page_active_chats"),
            0
        );

        // Losing the Page later leaves the Automation editable; choosing a missing one does not.
        input.maintained_page_id = Some("page:brief".into());
        let restored = automation(
            &workspace,
            "restore",
            AutomationIntent::UpdateAutomation {
                automation_id: "task".into(),
                expected_revision: 2,
                status: AutomationStatus::Active,
                automation: input,
            },
        );
        change_message_lifecycle(&workspace, "page:brief", "delete");
        let paused = automation(
            &workspace,
            "pause",
            AutomationIntent::SetAutomationStatus {
                automation_id: "task".into(),
                expected_revision: restored.committed.value.automations[0].automation_revision,
                status: AutomationStatus::Paused,
            },
        );
        let paused = &paused.committed.value.automations[0];
        assert_eq!(paused.status, AutomationStatus::Paused);
        assert_eq!(paused.maintained_page_id.as_deref(), Some("page:brief"));
        assert_eq!(paused.maintained_page_title, None);
    }

    #[test]
    fn run_session_links_the_message_and_runbook_and_attributes_reports_to_the_task() {
        let workspace = seeded_workspace();
        super::super::test_support::create_library_page(&workspace, "page:runbook", PROJECT);
        let mut input = task_input();
        input.runbook_page_id = Some("page:runbook".into());
        setup(&workspace, input);
        place_beside(&workspace, "page:runbook", "page:firing");
        let runbook_status = status_of(&workspace, "page:runbook");
        assert_eq!(runbook_status.as_deref(), Some("triage"));

        confirm(&workspace);
        let lease = claim(&workspace, "claim-execution");
        automation(
            &workspace,
            "begin",
            AutomationIntent::BeginRun {
                agent_selection: None,
                message_id: None,
                notification_policy: Default::default(),
                run_id: "run:task".into(),
                automation_id: "task".into(),
                dispatch_id: Some(lease.dispatch_id),
                session_id: None,
                session_title: None,
                source_cwd: None,
            },
        );
        create_session_thread(
            &workspace.module,
            "execution",
            "session:task",
            "thread:task",
            None,
            1,
        );
        automation(
            &workspace,
            "bind",
            AutomationIntent::BindRunSession {
                run_id: "run:task".into(),
                session_id: "session:task".into(),
                expected_revision: 1,
            },
        );
        assert_eq!(status_of(&workspace, "page:runbook"), runbook_status);
        assert_eq!(
            count(
                &workspace,
                "SELECT count(*) FROM project_session_pages WHERE session_id='session:task' AND page_id IN ('page:runbook','page:firing')"
            ),
            2
        );
        assert_eq!(
            item(&workspace).proposal.unwrap().chat.unwrap().session_id,
            "session:task"
        );
        super::super::test_support::apply(
            &workspace.module,
            "admit-report",
            ProjectWorkspaceIntent::AdmitTurnAuthority {
                thread_id: "thread:task".into(),
                turn_id: "turn:report".into(),
                root_thread_id: "thread:task".into(),
                actor_project_id: None,
            },
        );
        apply_host(
            &workspace.module,
            "send-report",
            ProjectWorkspaceIntent::AgentCommand {
                provenance: Box::new(AgentTurnProvenance {
                    profile_id: "profile-1".into(),
                    authority: ProjectWorkspaceTurnAuthority {
                        thread_id: "thread:task".into(),
                        turn_id: "turn:report".into(),
                        root_thread_id: "thread:task".into(),
                        actor_project_id: None,
                        library_id: "library-1".into(),
                        store_epoch: "epoch-1".into(),
                        runtime: None,
                    },
                }),
                intent: Box::new(ProjectWorkspaceIntent::SendInboxMessage {
                    require_confirmation: false,
                    suggest_on_request: false,
                    agent: None,
                    start: None,
                    reply_to_page_id: None,
                    expected_store_epoch: None,
                    page_id: "page:report".into(),
                    document_id: "document:report".into(),
                    body: "The report is ready".into(),
                    title: Some("Report ready".into()),
                    project_id: None,
                }),
            },
        );
        let report = window(&workspace.module, ProjectWorkspaceInboxWindowFilter::Inbox)
            .into_iter()
            .find(|i| i.page_id == "page:report")
            .unwrap();
        assert!(
            matches!(report.source,ProjectWorkspaceInboxSource::Agent {ref label,..} if label=="Daily report")
        );
    }
}

#[test]
fn scheduled_launch_defaults_and_agents_manage_automations_for_their_member() {
    use crate::automation::AutomationModule;
    use nodex_core_contracts::automation::*;
    let workspace = seeded_workspace();
    create_session_thread(
        &workspace.module,
        "scheduler-author",
        "session:author",
        "thread:author",
        None,
        1,
    );
    super::test_support::apply(
        &workspace.module,
        "task-authority",
        ProjectWorkspaceIntent::AdmitTurnAuthority {
            thread_id: "thread:author".into(),
            turn_id: "turn:author".into(),
            root_thread_id: "thread:author".into(),
            actor_project_id: None,
        },
    );
    let provenance = AgentTurnProvenance {
        profile_id: "profile-1".into(),
        authority: ProjectWorkspaceTurnAuthority {
            thread_id: "thread:author".into(),
            turn_id: "turn:author".into(),
            root_thread_id: "thread:author".into(),
            actor_project_id: None,
            library_id: "library-1".into(),
            store_epoch: "epoch-1".into(),
            runtime: None,
        },
    };
    let module = AutomationModule::new("profile-1", "library-1", &workspace.kernel);
    let apply = |op: &str, intent: AutomationIntent, agent: bool| {
        module.apply(
            &host(),
            ModuleApplyRequest {
                contract_version: nodex_core_contracts::AUTOMATION_CONTRACT_VERSION,
                operation_id: op.into(),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent: if agent {
                    AutomationIntent::AgentCommand {
                        provenance: Box::new(provenance.clone()),
                        intent: Box::new(intent),
                    }
                } else {
                    intent
                },
            },
        )
    };
    let mut input = scheduled::task_input();
    input.mode = None;
    let host_created = apply(
        "host-task",
        AutomationIntent::CreateAutomation {
            automation_id: "host-task".into(),
            automation: input.clone(),
        },
        false,
    )
    .unwrap();
    assert_eq!(
        host_created.committed.value.automations[0].mode,
        AutomationMode::Run
    );
    let agent_created = apply(
        "agent-task",
        AutomationIntent::CreateAutomation {
            automation_id: "agent-task".into(),
            automation: input.clone(),
        },
        true,
    )
    .unwrap();
    assert_eq!(
        agent_created.committed.value.automations[0].mode,
        AutomationMode::AskFirst
    );
    // An Agent carries its Member's authority: it keeps, escalates, edits and runs Automations
    // as that person could. Its instructions, not Core, say when to choose Run.
    let member = super::test_support::local_member(&workspace);
    let mode = |outcome: &crate::automation::AutomationApplyOutcome| {
        outcome.committed.value.automations[0].mode
    };
    let kept = apply(
        "agent-preserves-launch",
        AutomationIntent::UpdateAutomation {
            automation_id: "agent-task".into(),
            expected_revision: 1,
            status: AutomationStatus::Active,
            automation: input.clone(),
        },
        true,
    )
    .unwrap();
    assert_eq!(mode(&kept), AutomationMode::AskFirst);
    input.mode = Some(AutomationMode::Run);
    let created = apply(
        "agent-run",
        AutomationIntent::CreateAutomation {
            automation_id: "agent-run-task".into(),
            automation: input.clone(),
        },
        true,
    )
    .unwrap();
    assert_eq!(mode(&created), AutomationMode::Run);
    assert_eq!(
        created.committed.value.automations[0].owner_member_id,
        member
    );
    let escalated = apply(
        "agent-escalates",
        AutomationIntent::UpdateAutomation {
            automation_id: "agent-task".into(),
            expected_revision: 2,
            status: AutomationStatus::Active,
            automation: input.clone(),
        },
        true,
    )
    .unwrap();
    assert_eq!(mode(&escalated), AutomationMode::Run);
    apply(
        "agent-edits-run",
        AutomationIntent::UpdateAutomation {
            automation_id: "host-task".into(),
            expected_revision: 1,
            status: AutomationStatus::Active,
            automation: input.clone(),
        },
        true,
    )
    .unwrap();
    apply(
        "agent-run-now",
        AutomationIntent::DispatchNow {
            automation_id: "agent-task".into(),
        },
        true,
    )
    .unwrap();
    let actor: serde_json::Value = serde_json::from_str(
        &workspace
            .kernel
            .readers()
            .read_default(|c| {
                Ok(c.query_row(
                    "SELECT actor_json FROM automation_decisions WHERE automation_id='agent-task'",
                    [],
                    |r| r.get::<_, String>(0),
                )?)
            })
            .unwrap(),
    )
    .unwrap();
    assert_eq!(actor["type"], "agent");
    assert_eq!(actor["on_behalf_of"], member.as_str());
    input.runbook_page_id = Some("missing-page".into());
    let invalid = apply(
        "invalid-runbook",
        AutomationIntent::CreateAutomation {
            automation_id: "runbook-task".into(),
            automation: input,
        },
        false,
    )
    .unwrap_err();
    assert_eq!(invalid.code, CoreErrorCode::NotFound);
}

#[test]
fn metadata_and_head_only_writes_keep_advice_current_without_queueing() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "stable", "Compare the onboarding flows.");
    let input = pending(module).remove(0);
    assert_eq!(
        input.basis.content_hash,
        super::inbox_content::MessageContent {
            markdown: input.body.clone(),
            images: input.images.clone()
        }
        .fingerprint()
    );
    propose(
        module,
        "proposal:stable",
        &input,
        ProjectWorkspaceInboxDispatchAction::Keep,
    );
    workspace.kernel.writer().call(|connection| {
        connection.execute("UPDATE documents SET head_seq=head_seq+1 WHERE id='document:stable'",[])?;
        connection.execute("UPDATE document_materializations SET title='Onboarding research' WHERE document_id='document:stable'",[])?;
        connection.execute("UPDATE blocks SET placement_revision=placement_revision+1 WHERE id='page:stable'",[])?;
        Ok(())
    }).unwrap();
    let current = item(module, "page:stable");
    assert_eq!(current.basis, input.basis);
    assert!(!current.proposal.unwrap().outdated);
    assert_eq!(
        current.suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Settled
    );
    apply_host(
        module,
        "prepare:stable",
        ProjectWorkspaceIntent::PrepareInboxSuggestions {
            automatic: true,
            request_id: "request:unused".into(),
            limit: 8,
        },
    );
    assert!(requests(module).is_empty());
    assert!(pending(module).is_empty());
}

#[test]
fn outdated_advice_confirms_the_current_content_and_rejects_a_stale_review() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "review", "Compare onboarding flows.");
    let input = pending(module).remove(0);
    propose(
        module,
        "proposal:review",
        &input,
        ProjectWorkspaceInboxDispatchAction::Keep,
    );
    apply_host(
        module,
        "edit:review",
        ProjectWorkspaceIntent::EditInboxMessage {
            page_id: "page:review".into(),
            basis: input.basis.clone(),
            original_body: "Compare onboarding flows.".into(),
            body: "Compare five onboarding flows.".into(),
        },
    );
    let reviewed = item(module, "page:review").proposal.unwrap();
    assert!(reviewed.outdated);
    let confirm = |basis| ProjectWorkspaceIntent::ConfirmInboxDispatch {
        skill_invocations: vec![],
        confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::User,
        expected_store_epoch: "epoch-1".into(),
        proposal_id: reviewed.proposal_id.clone(),
        expected_revision: reviewed.revision,
        basis,
        action: None,
        session_id: None,
        execution_selection: None,
    };
    assert_eq!(
        apply_host_error(module, "confirm:stale", confirm(vec![input.basis])),
        CoreErrorCode::Conflict
    );
    apply_host(module, "confirm:reviewed", confirm(reviewed.basis.clone()));
    assert!(!window(module, ProjectWorkspaceInboxWindowFilter::Processed)[0].waiting);
}

#[test]
fn in_flight_results_keep_their_written_basis_and_name_only_unchanged_members() {
    use nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionTitle;
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "changed", "Compare onboarding flows.");
    send(module, "unchanged", "Review the empty states.");
    grouped_request(
        module,
        "request:flight",
        vec!["page:changed".into(), "page:unchanged".into()],
    );
    let request = requests(module).remove(0);
    let edit = prepare_edit(
        module,
        "page:changed",
        "Compare onboarding flows.",
        "Compare five onboarding flows.",
    )
    .unwrap();
    write_message(&workspace, &edit, "Compare five onboarding flows.");
    assert_eq!(requests(module)[0].request_id, request.request_id);
    let mut result = keep_request(&request, None);
    let ProjectWorkspaceIntent::SettleInboxSuggestion { titles, .. } = &mut result else {
        unreachable!()
    };
    *titles = vec![
        ProjectWorkspaceInboxSuggestionTitle {
            page_id: "page:changed".into(),
            title: "Old onboarding plan".into(),
        },
        ProjectWorkspaceInboxSuggestionTitle {
            page_id: "page:unchanged".into(),
            title: "Empty state review".into(),
        },
    ];
    apply_host(module, "settle:flight", result);
    assert_eq!(
        item(module, "page:changed").title,
        "Compare five onboarding flows."
    );
    assert_eq!(item(module, "page:unchanged").title, "Empty state review");
    let current = item(module, "page:changed");
    assert_eq!(
        current.suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Settled
    );
    assert!(current.proposal.unwrap().outdated);
    let edit = prepare_edit(
        module,
        "page:changed",
        "Compare five onboarding flows.",
        "Compare onboarding flows.",
    )
    .unwrap();
    write_message(&workspace, &edit, "Compare onboarding flows.");
    assert!(!item(module, "page:changed").proposal.unwrap().outdated);
    assert!(requests(module).is_empty());
}

#[test]
fn sends_and_saved_stream_rewrites_wait_while_disabled_preparation_and_reopen_do_not_spend() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "rewrite", "Review the homepage copy.");
    let initial = item(module, "page:rewrite");
    assert_eq!(
        initial.suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Waiting
    );
    assert_eq!(summary(module).pending_suggestion_count, 1);
    apply_host(
        module,
        "prepare:disabled",
        ProjectWorkspaceIntent::PrepareInboxSuggestions {
            automatic: false,
            request_id: "request:disabled".into(),
            limit: 8,
        },
    );
    assert_eq!(
        item(module, "page:rewrite").suggestion_state,
        ProjectWorkspaceInboxSuggestionState::None
    );
    assert!(requests(module).is_empty());
    let context = read_host(
        module,
        ProjectWorkspaceRead::InboxDispatchContext {
            page_ids: vec!["page:rewrite".into()],
        },
    );
    let ProjectWorkspaceReadValue::InboxDispatchContext { context } = context else {
        panic!("context")
    };
    propose(
        module,
        "proposal:rewrite",
        &context.entries[0],
        ProjectWorkspaceInboxDispatchAction::Keep,
    );
    let before = item(module, "page:rewrite");
    apply_host(
        module,
        "edit:stream",
        ProjectWorkspaceIntent::EditInboxMessage {
            page_id: before.page_id,
            basis: before.basis,
            original_body: before.body,
            body: "Review homepage copy for new teams.".into(),
        },
    );
    let edited = item(module, "page:rewrite");
    assert_eq!(
        edited.suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Waiting
    );
    assert!(edited.proposal.as_ref().unwrap().outdated);
    assert_eq!(
        edited.proposal.as_ref().unwrap().proposal_id,
        "proposal:rewrite"
    );
    apply_host(
        module,
        "prepare:rewrite-disabled",
        ProjectWorkspaceIntent::PrepareInboxSuggestions {
            automatic: false,
            request_id: "request:unused".into(),
            limit: 8,
        },
    );
    let disabled = item(module, "page:rewrite");
    assert_eq!(
        disabled.suggestion_state,
        ProjectWorkspaceInboxSuggestionState::None
    );
    assert_eq!(disabled.proposal, edited.proposal);
    apply_host(
        module,
        "keep:rewrite",
        ProjectWorkspaceIntent::KeepInboxEntries {
            page_ids: vec!["page:rewrite".into()],
        },
    );
    apply_host(
        module,
        "reopen:rewrite",
        ProjectWorkspaceIntent::ReturnInboxMessages {
            page_ids: vec!["page:rewrite".into()],
        },
    );
    assert_eq!(
        item(module, "page:rewrite").suggestion_state,
        ProjectWorkspaceInboxSuggestionState::None
    );
    assert!(requests(module).is_empty());
}

#[test]
fn a_failed_explicit_retry_keeps_the_previous_outdated_proposal() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "retry", "Review the homepage copy.");
    let input = pending(module).remove(0);
    propose(
        module,
        "proposal:retry",
        &input,
        ProjectWorkspaceInboxDispatchAction::Keep,
    );
    let edit = prepare_edit(
        module,
        "page:retry",
        "Review the homepage copy.",
        "Review the homepage and pricing copy.",
    )
    .unwrap();
    write_message(&workspace, &edit, "Review the homepage and pricing copy.");
    let before = item(module, "page:retry").proposal.unwrap();
    grouped_request(module, "request:retry", vec!["page:retry".into()]);
    let active = item(module, "page:retry");
    assert_eq!(
        active.suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Pending
    );
    assert_eq!(active.proposal, Some(before.clone()));
    let request = requests(module).remove(0);
    apply_host(
        module,
        "settle:rate-limit",
        keep_request(&request, Some("Rate limit reached. Try again later.")),
    );
    let failed = item(module, "page:retry");
    assert_eq!(
        failed.suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Failed
    );
    assert_eq!(failed.proposal, Some(before));
}

#[test]
fn every_suggestion_request_freezes_exact_inputs_before_pickup() {
    use nodex_core_contracts::inbox::{
        ProjectWorkspaceInboxSuggestionMode, ProjectWorkspaceInboxSuggestionTitle,
    };
    for mode in [
        ProjectWorkspaceInboxSuggestionMode::Auto,
        ProjectWorkspaceInboxSuggestionMode::Grouped,
        ProjectWorkspaceInboxSuggestionMode::Refine,
    ] {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        send(module, "frozen", "Review the onboarding copy.");
        let mut expected = pending(module).remove(0);
        if mode == ProjectWorkspaceInboxSuggestionMode::Refine {
            propose(
                module,
                "proposal:previous",
                &expected,
                ProjectWorkspaceInboxDispatchAction::Keep,
            );
            let ProjectWorkspaceReadValue::InboxDispatchContext { mut context } = read_host(
                module,
                ProjectWorkspaceRead::InboxDispatchContext {
                    page_ids: vec![expected.page_id.clone()],
                },
            ) else {
                panic!("context")
            };
            expected = context.entries.remove(0);
        }
        if mode == ProjectWorkspaceInboxSuggestionMode::Auto {
            apply_host(
                module,
                "prepare:frozen",
                ProjectWorkspaceIntent::PrepareInboxSuggestions {
                    automatic: true,
                    request_id: "request:frozen".into(),
                    limit: 8,
                },
            );
        } else {
            apply_host(
                module,
                "request:frozen",
                ProjectWorkspaceIntent::RequestInboxSuggestion {
                    request_id: "request:frozen".into(),
                    mode,
                    page_ids: vec![expected.page_id.clone()],
                    basis: vec![expected.basis.clone()],
                    proposal_id: (mode == ProjectWorkspaceInboxSuggestionMode::Refine)
                        .then(|| "proposal:previous".into()),
                    expected_revision: (mode == ProjectWorkspaceInboxSuggestionMode::Refine)
                        .then_some(1),
                    correction: (mode == ProjectWorkspaceInboxSuggestionMode::Refine)
                        .then(|| "Suggest a concrete next step".into()),
                },
            );
        }
        apply_host(
            module,
            "edit:before-pickup",
            ProjectWorkspaceIntent::EditInboxMessage {
                page_id: expected.page_id.clone(),
                basis: expected.basis.clone(),
                original_body: "Review the onboarding copy.".into(),
                body: "Review the pricing copy instead.".into(),
            },
        );
        let request = requests(module).remove(0);
        assert_eq!(request.context.entries, vec![expected.clone()]);
        assert_eq!(request.basis, vec![expected.basis.clone()]);
        assert_eq!(
            request.basis[0].content_hash,
            super::inbox_content::MessageContent {
                markdown: request.context.entries[0].body.clone(),
                images: request.context.entries[0].images.clone()
            }
            .fingerprint()
        );
        let mut settlement = keep_request(&request, None);
        let ProjectWorkspaceIntent::SettleInboxSuggestion { titles, .. } = &mut settlement else {
            unreachable!()
        };
        *titles = vec![ProjectWorkspaceInboxSuggestionTitle {
            page_id: expected.page_id.clone(),
            title: "Onboarding review".into(),
        }];
        apply_host(module, "settle:frozen", settlement);
        let current = item(module, &expected.page_id);
        assert_eq!(current.title, "Review the pricing copy instead.");
        assert!(current.proposal.as_ref().unwrap().outdated);
        apply_host(
            module,
            "edit:revert",
            ProjectWorkspaceIntent::EditInboxMessage {
                page_id: expected.page_id.clone(),
                basis: current.basis,
                original_body: current.body,
                body: "Review the onboarding copy.".into(),
            },
        );
        assert!(!item(module, &expected.page_id).proposal.unwrap().outdated);
    }
}

#[test]
fn enlarging_a_page_before_pickup_keeps_its_frozen_request_and_the_later_queue_readable() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "a", "Compare the onboarding flows.");
    grouped_request(module, "request:a", vec!["page:a".into()]);
    send(module, "b", "Review the empty states.");
    grouped_request(module, "request:b", vec!["page:b".into()]);
    // The Page-size boundary is the subject: a captured message can grow past Agent limits.
    workspace.kernel.writer().call(|connection| {
        let large="Detailed research notes. ".repeat(4000);
        connection.execute("UPDATE document_materializations SET markdown=?1,plain_text=?1 WHERE document_id='document:a'",[large])?;
        connection.execute("UPDATE documents SET head_seq=head_seq+1 WHERE id='document:a'",[])?;
        Ok(())
    }).unwrap();
    apply_host(
        module,
        "prepare:grown",
        ProjectWorkspaceIntent::PrepareInboxSuggestions {
            automatic: true,
            request_id: "request:unused".into(),
            limit: 8,
        },
    );
    let eligible = requests(module);
    assert_eq!(eligible.len(), 2);
    let first = eligible
        .iter()
        .find(|request| request.request_id == "request:a")
        .unwrap();
    assert_eq!(
        first.context.entries[0].body,
        "Compare the onboarding flows."
    );
    apply_host(module, "settle:grown", keep_request(first, None));
    let later = requests(module).remove(0);
    assert_eq!(later.request_id, "request:b");
    apply_host(module, "settle:later", keep_request(&later, None));
    assert!(requests(module).is_empty());
    assert!(item(module, "page:a").proposal.unwrap().outdated);
}

#[test]
fn unreadable_saved_inputs_fail_individually_and_keep_prior_advice() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send(module, "a", "Review the onboarding copy.");
    let original = pending(module).remove(0);
    propose(
        module,
        "proposal:previous",
        &original,
        ProjectWorkspaceInboxDispatchAction::Keep,
    );
    let previous = item(module, "page:a").proposal;
    grouped_request(module, "request:a", vec!["page:a".into()]);
    send(module, "b", "Review the empty states.");
    grouped_request(module, "request:b", vec!["page:b".into()]);
    // Corrupt persistence is the subject; the row is valid JSON but no longer a saved input.
    workspace.kernel.writer().call(|connection| {
        connection.execute("UPDATE inbox_suggestion_requests SET inputs_json='[{}]' WHERE request_id='request:a'",[])?;
        Ok(())
    }).unwrap();
    let ProjectWorkspaceReadValue::InboxSuggestionRequests { requests: eligible } = read_host(
        module,
        ProjectWorkspaceRead::InboxSuggestionRequests { limit: 1 },
    ) else {
        panic!("requests")
    };
    assert_eq!(eligible[0].request_id, "request:b");
    apply_host(
        module,
        "prepare:unreadable",
        ProjectWorkspaceIntent::PrepareInboxSuggestions {
            automatic: false,
            request_id: "request:unused".into(),
            limit: 8,
        },
    );
    let failed = item(module, "page:a");
    assert_eq!(
        failed.suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Failed
    );
    assert!(
        failed
            .suggestion_error
            .as_deref()
            .unwrap()
            .contains("Saved suggestion inputs are unreadable")
    );
    assert_eq!(failed.proposal, previous);
    assert_eq!(
        count(
            &workspace,
            "SELECT count(*) FROM inbox_suggestion_requests WHERE request_id='request:a' AND state='failed'"
        ),
        1
    );
    assert_eq!(requests(module)[0].request_id, "request:b");
}

#[test]
fn a_sixteen_member_window_computes_each_content_fingerprint_once() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    for index in 0..16 {
        send(
            module,
            &format!("member-{index}"),
            &format!(
                "Research area {index}. {}",
                "Keep the original evidence. ".repeat(300)
            ),
        );
    }
    let page_ids = (0..16)
        .map(|index| format!("page:member-{index}"))
        .collect::<Vec<_>>();
    grouped_request(module, "request:group", page_ids);
    let request = requests(module).remove(0);
    apply_host(module, "settle:group", keep_request(&request, None));
    workspace
        .kernel
        .readers()
        .read_default(|connection| {
            super::inbox_read::take_message_basis_computations();
            let window = super::inbox_read::read_window(
                connection,
                &host(),
                "library-1",
                0,
                &ProjectWorkspaceInboxScope::Library,
                ProjectWorkspaceInboxWindowFilter::Inbox,
                &CollectionWindowRequest {
                    first: Some(16),
                    after: None,
                },
            )?;
            assert_eq!(window.items.len(), 16);
            assert_eq!(super::inbox_read::take_message_basis_computations(), 16);
            assert!(
                window
                    .items
                    .iter()
                    .all(|item| !item.proposal.as_ref().unwrap().outdated)
            );
            super::inbox_read::read_summary(
                connection,
                &host(),
                "library-1",
                &ProjectWorkspaceInboxScope::Library,
            )?;
            assert_eq!(super::inbox_read::take_message_basis_computations(), 0);
            Ok(())
        })
        .unwrap();
}

#[test]
fn inbox_image_fingerprints_track_body_order_and_library_bytes_without_metadata() {
    use nodex_core_contracts::LIBRARY_CONTRACT_VERSION;
    use nodex_core_contracts::library::{LibraryFileChange, LibraryIntent};
    let workspace = seeded_workspace();
    let module = &workspace.module;
    for id in ["first", "second", "replacement"] {
        super::test_support::create_library_image(&workspace, id);
    }
    send(module, "images", "Can you look at this?");
    let original = item(module, "page:images").basis;
    let edit = |operation: &str, body: &str| {
        let current = item(module, "page:images");
        apply_host(
            module,
            operation,
            ProjectWorkspaceIntent::EditInboxMessage {
                page_id: current.page_id,
                basis: current.basis,
                original_body: current.body,
                body: body.into(),
            },
        );
        item(module, "page:images").basis
    };
    let one = edit(
        "image:add",
        "![](nodex://files/first)\n\nCan you look at this?",
    );
    assert_ne!(one, original);
    let two = edit(
        "image:add-second",
        "![](nodex://files/first)\n\n![](nodex://files/second)\n\nCan you look at this?",
    );
    assert_ne!(two, one);
    let reordered = edit(
        "image:reorder",
        "![](nodex://files/second)\n\n![](nodex://files/first)\n\nCan you look at this?",
    );
    assert_ne!(reordered, two);
    assert_eq!(
        edit(
            "image:remove",
            "![](nodex://files/first)\n\nCan you look at this?"
        ),
        one
    );

    let library = crate::library::LibraryModule::new("profile-1", "library-1", &workspace.kernel);
    let change = |operation: &str, change| {
        library
            .apply(
                &host(),
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: operation.into(),
                    store_epoch: StoreEpoch("epoch-1".into()),
                    intent: LibraryIntent::ApplyFileChange {
                        change,
                        turn_id: None,
                    },
                },
            )
            .expect("File change");
    };
    change(
        "image:rename",
        LibraryFileChange::Rename {
            file_id: "first".into(),
            expected_revision: 1,
            default_name: "Renamed screenshot.png".into(),
        },
    );
    assert_eq!(item(module, "page:images").basis, one);
    let bytes = b"image bytes for replacement";
    let hash = crate::document::sha256(bytes);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    library
        .register_prepared_file_blob(
            &host(),
            "epoch-1",
            "image:replace",
            "receipt:replace",
            &hash,
            &format!("{hash}.blob"),
            bytes.len() as u64,
            now + 60_000,
        )
        .unwrap();
    change(
        "image:replace",
        LibraryFileChange::ReplaceContent {
            file_id: "first".into(),
            expected_revision: 2,
            expected_head_version: 1,
            mime_type: "image/png".into(),
            prepared_blob_receipt_id: "receipt:replace".into(),
        },
    );
    let replaced = item(module, "page:images").basis;
    assert_ne!(replaced, one);
    let input = pending(module).remove(0);
    assert_eq!(input.images[0].content_hash, hash);
    // Replacing a File with identical bytes advances metadata but preserves message meaning.
    library
        .register_prepared_file_blob(
            &host(),
            "epoch-1",
            "image:replace-same",
            "receipt:replace-same",
            &hash,
            &format!("{hash}.blob"),
            bytes.len() as u64,
            now + 60_000,
        )
        .unwrap();
    change(
        "image:replace-same",
        LibraryFileChange::ReplaceContent {
            file_id: "first".into(),
            expected_revision: 3,
            expected_head_version: 2,
            mime_type: "image/png".into(),
            prepared_blob_receipt_id: "receipt:replace-same".into(),
        },
    );
    assert_eq!(item(module, "page:images").basis, replaced);
    apply_host(
        module,
        "image:move",
        ProjectWorkspaceIntent::DispatchInboxEntries {
            expected_store_epoch: "epoch-1".into(),
            proposal_id: "proposal:image-move".into(),
            page_ids: vec!["page:images".into()],
            basis: vec![replaced.clone()],
            action: ProjectWorkspaceInboxDispatchAction::MoveToProject {
                project_id: PROJECT.into(),
            },
            session_id: None,
            execution_selection: None,
        },
    );
    assert_eq!(
        window_in(
            module,
            project_scope(),
            ProjectWorkspaceInboxWindowFilter::Processed
        )[0]
        .basis,
        replaced
    );
}

#[test]
fn inbox_suggestions_freeze_markdown_and_number_images_across_members() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    for id in ["one", "two", "three"] {
        super::test_support::create_library_image(&workspace, id);
    }
    send(
        module,
        "first",
        "![Overview](nodex://files/one)\n\n![](nodex://files/two)\n\n- **First** finding\n- Second finding",
    );
    send(
        module,
        "second",
        "Check [this link](https://example.com).\n\n![Detail](nodex://files/three)",
    );
    grouped_request(
        module,
        "request:images",
        vec!["page:first".into(), "page:second".into()],
    );
    let request = requests(module).remove(0);
    assert_eq!(
        request.context.entries[0].body,
        "[Image #1] (caption: Overview)\n\n[Image #2]\n\n- **First** finding\n- Second finding"
    );
    assert_eq!(
        request.context.entries[1].body,
        "Check [this link](https://example.com).\n\n[Image #3] (caption: Detail)"
    );
    let images = request
        .context
        .entries
        .iter()
        .flat_map(|entry| &entry.images)
        .collect::<Vec<_>>();
    assert_eq!(
        images
            .iter()
            .map(|image| image.source.as_str())
            .collect::<Vec<_>>(),
        vec![
            "nodex://files/one",
            "nodex://files/two",
            "nodex://files/three"
        ]
    );
    for image in images {
        assert_eq!(
            image.content_hash,
            crate::document::sha256(format!("image bytes for {}", image.file_id).as_bytes())
        );
    }
    let before = item(module, "page:first");
    apply_host(
        module,
        "rewrite:after-freeze",
        ProjectWorkspaceIntent::EditInboxMessage {
            page_id: before.page_id,
            basis: before.basis,
            original_body: before.body,
            body: "Different instructions".into(),
        },
    );
    assert_eq!(requests(module)[0], request);
}

fn inbox_picture_body(range: std::ops::Range<usize>) -> String {
    let mut images = range
        .map(|index| format!("![](nodex://files/budget-{index})"))
        .collect::<Vec<_>>();
    images.push("Can you look at this?".into());
    images.join("\n\n")
}

#[test]
fn inbox_automatic_batches_stop_before_exceeding_the_image_budget() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    for index in 0..21 {
        super::test_support::create_library_image(&workspace, &format!("budget-{index}"));
    }
    send(module, "first", &inbox_picture_body(0..12));
    send(module, "second", &inbox_picture_body(12..21));
    for id in ["first", "second"] {
        apply_host(
            module,
            &format!("prepare:{id}"),
            ProjectWorkspaceIntent::PrepareInboxSuggestions {
                automatic: true,
                request_id: format!("request:{id}"),
                limit: 8,
            },
        );
    }
    let requests = requests(module);
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[0].page_ids, vec!["page:first"]);
    assert_eq!(requests[1].page_ids, vec!["page:second"]);
    for request in requests {
        assert!(
            request
                .context
                .entries
                .iter()
                .map(|entry| entry.images.len())
                .sum::<usize>()
                <= 20
        );
    }
}

#[test]
fn inbox_over_budget_suggestions_fail_readably_and_preserve_the_proposal() {
    use nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionMode;
    let workspace = seeded_workspace();
    let module = &workspace.module;
    for index in 0..21 {
        super::test_support::create_library_image(&workspace, &format!("budget-{index}"));
    }
    send(module, "many", &inbox_picture_body(0..1));
    let input = pending(module).remove(0);
    propose(
        module,
        "proposal:keep",
        &input,
        ProjectWorkspaceInboxDispatchAction::Keep,
    );
    let before = item(module, "page:many");
    apply_host(
        module,
        "edit:many",
        ProjectWorkspaceIntent::EditInboxMessage {
            page_id: before.page_id,
            basis: before.basis,
            original_body: before.body,
            body: inbox_picture_body(0..21),
        },
    );
    apply_host(
        module,
        "prepare:many",
        ProjectWorkspaceIntent::PrepareInboxSuggestions {
            automatic: true,
            request_id: "request:many".into(),
            limit: 8,
        },
    );
    let failed = item(module, "page:many");
    assert_eq!(
        failed.suggestion_state,
        ProjectWorkspaceInboxSuggestionState::Failed
    );
    assert_eq!(
        failed.suggestion_error.as_deref(),
        Some("More images than a suggestion can read (20)")
    );
    assert_eq!(failed.proposal.unwrap().proposal_id, "proposal:keep");
    assert!(requests(module).is_empty());
    let error = module
        .apply(
            &host(),
            request(
                "request:too-many",
                ProjectWorkspaceIntent::RequestInboxSuggestion {
                    request_id: "request:too-many".into(),
                    mode: ProjectWorkspaceInboxSuggestionMode::Grouped,
                    page_ids: vec!["page:many".into()],
                    basis: pages_basis(module, vec!["page:many".into()]),
                    proposal_id: None,
                    expected_revision: None,
                    correction: None,
                },
            ),
        )
        .unwrap_err();
    assert_eq!(error.code, CoreErrorCode::Conflict);
    assert_eq!(
        error.message,
        "Select messages with at most 20 images in all"
    );
    assert_eq!(
        item(module, "page:many").proposal.unwrap().proposal_id,
        "proposal:keep"
    );
    // A confirmed chat can still receive its bounded attachment set and name the remainder.
    apply_host(
        module,
        "dispatch:many",
        ProjectWorkspaceIntent::DispatchInboxEntries {
            expected_store_epoch: "epoch-1".into(),
            proposal_id: "proposal:many".into(),
            page_ids: vec!["page:many".into()],
            basis: pages_basis(module, vec!["page:many".into()]),
            action: ProjectWorkspaceInboxDispatchAction::NewChat {
                skills: vec![],
                additions: vec![],
                project_id: None,
                prompt: "Review these screenshots".into(),
                agent: None,
            },
            session_id: Some("session:many".into()),
            execution_selection: Some(selection()),
        },
    );
    let handoff = outbox(module).remove(0);
    assert_eq!(handoff.images.len(), 20);
    assert!(
        handoff
            .final_text
            .unwrap()
            .contains("[Image #21] (stays on the Page)")
    );
}

#[test]
fn inbox_explicit_groups_refuse_a_combined_image_budget_without_starting_work() {
    use nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionMode;
    let workspace = seeded_workspace();
    let module = &workspace.module;
    for index in 0..21 {
        super::test_support::create_library_image(&workspace, &format!("budget-{index}"));
    }
    send(module, "first", &inbox_picture_body(0..12));
    send(module, "second", &inbox_picture_body(12..21));
    let pages = vec!["page:first".into(), "page:second".into()];
    let error = module
        .apply(
            &host(),
            request(
                "request:combined",
                ProjectWorkspaceIntent::RequestInboxSuggestion {
                    request_id: "request:combined".into(),
                    mode: ProjectWorkspaceInboxSuggestionMode::Grouped,
                    basis: pages_basis(module, pages.clone()),
                    page_ids: pages,
                    proposal_id: None,
                    expected_revision: None,
                    correction: None,
                },
            ),
        )
        .unwrap_err();
    assert_eq!(error.code, CoreErrorCode::Conflict);
    assert_eq!(
        error.message,
        "Select messages with at most 20 images in all"
    );
    assert!(requests(module).is_empty());
}

#[test]
fn inbox_message_shape_accepts_one_image_run_at_either_edge_only() {
    for markdown in [
        "![](nodex://files/one)\n\n![](nodex://files/two)\n\nMessage",
        "Message\n\n![](nodex://files/one)\n\n![](nodex://files/two)",
        "![](nodex://files/one)",
        "Message",
    ] {
        let blocks = crate::domain::markdown::parse_markdown(markdown).unwrap();
        assert!(super::inbox::has_message_shape(&blocks), "{markdown}");
    }
    for markdown in [
        "Before\n\n![](nodex://files/one)\n\nAfter",
        "![](nodex://files/one)\n\nMessage\n\n![](nodex://files/two)",
        "Text ![](nodex://files/one)",
        "![](https://example.com/image.png)",
        "- Parent\n  - ![](nodex://files/one)",
    ] {
        let blocks = crate::domain::markdown::parse_markdown(markdown).unwrap();
        assert!(!super::inbox::has_message_shape(&blocks), "{markdown}");
    }
}

#[test]
fn inbox_migration_recovers_historical_markdown_with_proven_image_hashes() {
    for missing_file in [false, true] {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        for id in ["old", "current", "second"] {
            super::test_support::create_library_image(&workspace, id);
        }
        send(
            module,
            "historical",
            "- **First** finding\n- Second finding\n\n![Original](nodex://files/old)",
        );
        send(
            module,
            "second",
            "![](nodex://files/second)\n\nReview this too.",
        );
        grouped_request(
            module,
            "request:historical",
            vec!["page:historical".into(), "page:second".into()],
        );
        let old_basis = workspace.kernel.readers().read_default(|connection| {
            Ok(connection.query_row("SELECT json_group_array(json_object('page_id',member.page_id,'generation',document.generation,'head_seq',document.head_seq)) FROM inbox_suggestion_request_pages member JOIN pages page ON page.block_id=member.page_id JOIN documents document ON document.id=page.document_id WHERE member.request_id='request:historical' ORDER BY member.position", [], |row| row.get::<_, String>(0))?)
        }).unwrap();
        let before = item(module, "page:historical");
        apply_host(
            module,
            "rewrite:historical",
            ProjectWorkspaceIntent::EditInboxMessage {
                page_id: before.page_id,
                basis: before.basis,
                original_body: before.body,
                body: "Changed text\n\n![](nodex://files/current)".into(),
            },
        );
        workspace.kernel.writer().call(move |connection| {
            // Historical storage, including a collected File, is the subject of this fixture.
            // Its Page edits and request membership were authored through public operations.
            if missing_file {
                connection.execute_batch("PRAGMA foreign_keys=OFF; DELETE FROM document_version_file_refs WHERE file_id='old'; INSERT INTO retired_file_ids(file_id,library_id,retired_at) SELECT file_id,library_id,updated_at FROM library_files WHERE file_id='old'; DELETE FROM library_files WHERE file_id='old'; DELETE FROM file_versions WHERE file_id='old'; PRAGMA foreign_keys=ON;")?;
            }
            connection.execute("UPDATE inbox_entries SET suggestion_state='pending' WHERE suggestion_request_id='request:historical'", [])?;
            connection.execute("UPDATE inbox_suggestion_requests SET basis_json=?1,inputs_json='[]' WHERE request_id='request:historical'", [&old_basis])?;
            crate::infrastructure::migration::migrate_current_inbox_content_bases_for_test(connection)?;
            let (state, basis_json, inputs_json): (String, String, String) = connection.query_row("SELECT state,basis_json,inputs_json FROM inbox_suggestion_requests WHERE request_id='request:historical'", [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
            let basis: Vec<nodex_core_contracts::inbox::ProjectWorkspaceInboxPageBasis> = serde_json::from_str(&basis_json).unwrap();
            if missing_file {
                assert_eq!(state, "failed");
                assert_eq!(inputs_json, "[]");
                let legacy: serde_json::Value = serde_json::from_str(&old_basis).unwrap();
                assert_eq!(basis[0].content_hash, crate::document::sha256(format!("unavailable-inbox-content:{}", legacy[0]).as_bytes()));
                return Ok(());
            }
            assert_eq!(state, "pending");
            let frozen: Vec<super::inbox_read::FrozenSuggestionInput> = serde_json::from_str(&inputs_json).unwrap();
            assert_eq!(frozen[0].content.markdown, "- **First** finding\n- Second finding\n\n![Original](nodex://files/old)");
            assert_eq!(frozen[0].input.body, "- **First** finding\n- Second finding\n\n[Image #1] (caption: Original)");
            assert_eq!(frozen[0].input.images[0].file_id, "old");
            assert_eq!(frozen[0].input.images[0].content_hash, crate::document::sha256(b"image bytes for old"));
            assert_eq!(frozen[1].input.body, "[Image #2]\n\nReview this too.");
            assert_eq!(basis, frozen.iter().map(|input| input.input.basis.clone()).collect::<Vec<_>>());
            assert_eq!(basis[0].content_hash, frozen[0].content.fingerprint());
            Ok(())
        }).unwrap();
    }
}

/// Reuses actual prepared Library bytes while replacing a File through its public boundary.
fn replace_inbox_test_image(workspace: &TestWorkspace, file_id: &str, replacement_id: &str) {
    use nodex_core_contracts::library::{LibraryFileChange, LibraryIntent};
    let library = crate::library::LibraryModule::new("profile-1", "library-1", &workspace.kernel);
    let bytes = format!("image bytes for {replacement_id}");
    let hash = crate::document::sha256(bytes.as_bytes());
    let operation = format!("replace:{file_id}");
    let receipt = format!("receipt:replace:{file_id}");
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    library
        .register_prepared_file_blob(
            &host(),
            "epoch-1",
            &operation,
            &receipt,
            &hash,
            &format!("{hash}.blob"),
            bytes.len() as u64,
            now + 60_000,
        )
        .unwrap();
    library
        .apply(
            &host(),
            ModuleApplyRequest {
                contract_version: nodex_core_contracts::LIBRARY_CONTRACT_VERSION,
                operation_id: operation,
                store_epoch: StoreEpoch("epoch-1".into()),
                intent: LibraryIntent::ApplyFileChange {
                    change: LibraryFileChange::ReplaceContent {
                        file_id: file_id.into(),
                        expected_revision: 1,
                        expected_head_version: 1,
                        mime_type: "image/png".into(),
                        prepared_blob_receipt_id: receipt,
                    },
                    turn_id: None,
                },
            },
        )
        .unwrap();
}

#[test]
fn inbox_confirmed_handoff_freezes_reviewed_image_hashes_across_file_replacement() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    for id in ["reviewed", "replacement"] {
        super::test_support::create_library_image(&workspace, id);
    }
    send(
        module,
        "reviewed",
        "![Screenshot](nodex://files/reviewed)\n\nReview this screenshot.",
    );
    let before = item(module, "page:reviewed").basis;
    apply_host(
        module,
        "confirm:reviewed",
        ProjectWorkspaceIntent::DispatchInboxEntries {
            expected_store_epoch: "epoch-1".into(),
            proposal_id: "proposal:reviewed".into(),
            page_ids: vec!["page:reviewed".into()],
            basis: vec![before.clone()],
            action: ProjectWorkspaceInboxDispatchAction::NewChat {
                skills: vec![],
                additions: vec![],
                project_id: None,
                prompt: "Review it".into(),
                agent: None,
            },
            session_id: Some("session:reviewed".into()),
            execution_selection: Some(selection()),
        },
    );
    let confirmed = outbox(module).remove(0);
    assert_eq!(
        confirmed.images,
        vec![
            nodex_core_contracts::inbox::ProjectWorkspaceInboxMessageImage {
                source: "nodex://files/reviewed".into(),
                file_id: "reviewed".into(),
                content_hash: crate::document::sha256(b"image bytes for reviewed"),
            }
        ]
    );
    assert!(
        confirmed
            .final_text
            .as_ref()
            .unwrap()
            .contains("[Image #1] (caption: Screenshot)")
    );
    replace_inbox_test_image(&workspace, "reviewed", "replacement");
    assert_ne!(
        window(module, ProjectWorkspaceInboxWindowFilter::Processed)[0].basis,
        before
    );
    let delivered = outbox(module).remove(0);
    assert_eq!(delivered.images, confirmed.images);
    assert_eq!(delivered.final_text, confirmed.final_text);
    assert_ne!(
        delivered.images[0].content_hash,
        crate::document::sha256(b"image bytes for replacement")
    );
}

#[test]
fn inbox_migration_never_claims_replaced_images_as_reviewed_even_at_the_same_document_head() {
    for edit_document in [false, true] {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        for id in ["reviewed", "replacement"] {
            super::test_support::create_library_image(&workspace, id);
        }
        send(
            module,
            "reviewed",
            "![Original](nodex://files/reviewed)\n\n- **First** finding\n- Second finding",
        );
        let input = pending(module).remove(0);
        propose(
            module,
            "proposal:legacy",
            &input,
            ProjectWorkspaceInboxDispatchAction::Keep,
        );
        grouped_request(module, "request:legacy", vec!["page:reviewed".into()]);
        let legacy = workspace.kernel.readers().read_default(|connection| {
            Ok(connection.query_row("SELECT json_array(json_object('page_id',page.block_id,'generation',document.generation,'head_seq',document.head_seq)) FROM pages page JOIN documents document ON document.id=page.document_id WHERE page.block_id='page:reviewed'", [], |row| row.get::<_, String>(0))?)
        }).unwrap();
        if edit_document {
            let before = item(module, "page:reviewed");
            apply_host(module, "edit:reviewed", ProjectWorkspaceIntent::EditInboxMessage {
                page_id: before.page_id, basis: before.basis, original_body: before.body,
                body: "![Original](nodex://files/reviewed)\n\n- **First** finding\n- Revised second finding".into(),
            });
        }
        replace_inbox_test_image(&workspace, "reviewed", "replacement");
        workspace.kernel.writer().call(move |connection| {
            // The historical advice predates the current routing request that seeded it.
            connection.execute("DELETE FROM inbox_suggestion_requests WHERE request_id='request:proposal:legacy'", [])?;
            connection.execute("UPDATE inbox_proposals SET basis_json=?1 WHERE proposal_id='proposal:legacy'", [&legacy])?;
            connection.execute("UPDATE inbox_suggestion_requests SET basis_json=?1,inputs_json='[]' WHERE request_id='request:legacy'", [&legacy])?;
            connection.execute("UPDATE inbox_entries SET suggestion_state='pending' WHERE page_id='page:reviewed'", [])?;
            crate::infrastructure::migration::migrate_current_inbox_content_bases_for_test(connection)?;
            let (state, inputs): (String, String) = connection.query_row("SELECT state,inputs_json FROM inbox_suggestion_requests WHERE request_id='request:legacy'", [], |row| Ok((row.get(0)?,row.get(1)?)))?;
            assert_eq!(state, "failed");
            assert_eq!(inputs, "[]");
            Ok(())
        }).unwrap();
        let current = item(module, "page:reviewed");
        assert!(current.proposal.unwrap().outdated);
        assert_eq!(
            current.suggestion_state,
            ProjectWorkspaceInboxSuggestionState::Failed
        );
    }
}

#[test]
fn inbox_confirmation_rolls_back_managed_membership_with_a_rejected_handoff() {
    for existing_chat in [false, true] {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        create_session_thread(
            module,
            "target",
            "session:target",
            "thread:target",
            Some(PROJECT),
            1,
        );
        send(module, "work", "Check the build");
        let entry = pending(module).remove(0);
        let action = if existing_chat {
            ProjectWorkspaceInboxDispatchAction::SendToChat {
                session_id: "session:target".into(),
                prompt: "Check the build".into(),
                skills: vec![],
                additions: vec![],
            }
        } else {
            ProjectWorkspaceInboxDispatchAction::NewChat {
                project_id: Some(PROJECT.into()),
                prompt: "Check the build".into(),
                skills: vec![],
                additions: vec![],
                agent: None,
            }
        };
        propose(module, "proposal:atomic", &entry, action);
        let proposal = item(module, "page:work").proposal.unwrap();
        let confirm = ProjectWorkspaceIntent::ConfirmInboxDispatch {
            skill_invocations: vec![],
            confirmed_by: Default::default(),
            expected_store_epoch: "epoch-1".into(),
            basis: proposal_basis(module, "proposal:atomic"),
            execution_selection: Some(selection()),
            proposal_id: "proposal:atomic".into(),
            expected_revision: proposal.revision,
            action: None,
            session_id: (!existing_chat).then(|| "session:new".into()),
        };
        // Reject at the durable outbox boundary, after Session/link/managed changes were staged.
        workspace.kernel.writer().call(|connection| {
            connection.execute_batch("CREATE TRIGGER reject_test_handoff BEFORE INSERT ON inbox_handoffs BEGIN SELECT RAISE(ABORT, 'handoff rejected'); END;")?;
            Ok(())
        }).unwrap();
        assert!(
            module
                .apply(&host(), request("confirm:atomic", confirm.clone()))
                .is_err()
        );
        assert_eq!(count(&workspace, "SELECT count(*) FROM managed_chats"), 0);
        assert!(outbox(module).is_empty());
        assert_eq!(
            item(module, "page:work").proposal.unwrap().revision,
            proposal.revision
        );
        assert_eq!(
            count(
                &workspace,
                "SELECT count(*) FROM project_session_pages WHERE session_id IN ('session:new','session:target')"
            ),
            0
        );
        if !existing_chat {
            assert_eq!(
                count(
                    &workspace,
                    "SELECT count(*) FROM project_sessions WHERE id='session:new'"
                ),
                0
            );
        }
        workspace
            .kernel
            .writer()
            .call(|connection| {
                connection.execute_batch("DROP TRIGGER reject_test_handoff")?;
                Ok(())
            })
            .unwrap();
        apply_host(module, "confirm:atomic", confirm);
        assert_eq!(count(&workspace, "SELECT count(*) FROM managed_chats"), 1);
        assert_eq!(outbox(module).len(), 1);
    }
}

#[path = "inbox_nodex_tests.rs"]
mod nodex_tests;

mod plans {
    use super::*;
    use nodex_core_contracts::inbox::{InboxConfirmedBy, InboxPlanAgent, InboxPlanStep};
    fn plan(second_project: &str) -> ProjectWorkspaceInboxDispatchAction {
        ProjectWorkspaceInboxDispatchAction::Plan {
            summary: "Prepare and implement".into(),
            steps: vec![
                InboxPlanStep {
                    key: "a".into(),
                    project_id: PROJECT.into(),
                    title: "Prepare".into(),
                    body: "Write **a brief**.\n\n- Include tests".into(),
                    agent: Some(InboxPlanAgent {
                        instance_id: "codex".into(),
                        model: "chosen".into(),
                        effort: Some("high".into()),
                    }),
                    blocked_by: vec![],
                },
                InboxPlanStep {
                    key: "b".into(),
                    project_id: second_project.into(),
                    title: "Implement".into(),
                    body: "Use the brief.".into(),
                    agent: None,
                    blocked_by: vec!["a".into()],
                },
            ],
        }
    }
    fn confirmation(
        module: &ProjectWorkspaceModule,
        confirmed_by: InboxConfirmedBy,
    ) -> ProjectWorkspaceIntent {
        ProjectWorkspaceIntent::ConfirmInboxDispatch {
            skill_invocations: vec![],
            confirmed_by,
            expected_store_epoch: "epoch-1".into(),
            proposal_id: "proposal:plan".into(),
            expected_revision: 1,
            action: None,
            session_id: None,
            basis: proposal_basis(module, "proposal:plan"),
            execution_selection: Some(selection()),
        }
    }
    #[test]
    fn plan_confirmation_creates_complete_automatic_graph_atomically_and_replays() {
        let w = seeded_workspace();
        super::super::test_support::create_project(&w.module, "create:other", "project:other");
        send(&w.module, "plan", "Prepare and implement");

        propose(
            &w.module,
            "proposal:plan",
            &pending(&w.module).remove(0),
            plan("project:other"),
        );
        let confirm = confirmation(&w.module, InboxConfirmedBy::User);
        assert!(
            w.module
                .apply(
                    &host(),
                    request(
                        "confirm:nodex",
                        confirmation(&w.module, InboxConfirmedBy::Nodex)
                    )
                )
                .is_err()
        );
        let before = count(&w, "SELECT count(*) FROM pages");
        w.kernel.writer().call(|c| {c.execute_batch("CREATE TRIGGER fail_plan BEFORE INSERT ON inbox_plan_results BEGIN SELECT RAISE(ABORT,'injected plan failure'); END;")?;Ok(())}).unwrap();
        assert!(
            w.module
                .apply(&host(), request("confirm:plan", confirm.clone()))
                .is_err()
        );
        assert_eq!(count(&w, "SELECT count(*) FROM pages"), before);
        assert_eq!(
            count(
                &w,
                "SELECT count(*) FROM block_properties WHERE property_key='work' AND json_extract(value_json,'$.assignee.kind')='agent'"
            ),
            0
        );
        assert_eq!(
            window(&w.module, ProjectWorkspaceInboxWindowFilter::Inbox).len(),
            1
        );
        w.kernel
            .writer()
            .call(|c| {
                c.execute_batch("DROP TRIGGER fail_plan;")?;
                Ok(())
            })
            .unwrap();
        let applied = w
            .module
            .apply(&host(), request("confirm:plan", confirm.clone()))
            .unwrap();
        let ids = applied.committed.value.inbox_created_page_ids.clone();
        assert_eq!(ids.len(), 2);
        assert_eq!(
            count(
                &w,
                "SELECT count(*) FROM block_properties WHERE property_key='work' AND json_extract(value_json,'$.assignee.kind')='agent' AND json_extract(value_json,'$.owner')=(SELECT member_id FROM local_profile_members WHERE library_id='library-1')"
            ),
            2
        );

        assert_eq!(count(&w, "SELECT count(*) FROM pages"), before + 2);
        assert_eq!(
            count(
                &w,
                "SELECT count(*) FROM block_properties WHERE property_key='work' AND json_extract(value_json,'$.auto_start')=1"
            ),
            2
        );
        assert_eq!(
            count(
                &w,
                "SELECT count(*) FROM data_source_relation_edges WHERE property_id='blocked_by'"
            ),
            1
        );
        assert_eq!(count(&w, "SELECT count(*) FROM page_work_launches"), 0);
        assert_eq!(
            count(
                &w,
                "SELECT count(*) FROM data_source_property_values value JOIN data_source_page_memberships member ON member.id=value.membership_id JOIN block_properties work ON work.block_id=member.page_block_id AND work.property_key='work' WHERE value.property_id='status' AND json_extract(value.value_json,'$')='plan'"
            ),
            2
        );
        assert!(window(&w.module, ProjectWorkspaceInboxWindowFilter::Inbox).is_empty());
        let handled = window(&w.module, ProjectWorkspaceInboxWindowFilter::Processed).remove(0);
        assert!(!handled.waiting);
        let proposal = handled.proposal.unwrap();
        assert_eq!(proposal.summary, "Planned 2 cards");
        assert_eq!(proposal.created_page_ids, ids);
        assert_eq!(proposal.confirmed_by, Some(InboxConfirmedBy::User));
        let replay = w
            .module
            .apply(&host(), request("confirm:plan", confirm))
            .unwrap();
        assert!(replay.committed.receipt.mutation.duplicate);
        assert_eq!(replay.committed.value.inbox_created_page_ids, ids);
        assert_eq!(count(&w, "SELECT count(*) FROM pages"), before + 2);
        let database = crate::database::DatabaseModule::new("profile-1", "library-1", &w.kernel);
        let ready = database
            .read(
                &host(),
                ModuleReadRequest {
                    contract_version: DATABASE_CONTRACT_VERSION,
                    read: nodex_core_contracts::database::DatabaseRead::ReadyWork {
                        project_id: None,
                        limit: Some(100),
                        after_page_id: None,
                    },
                },
            )
            .unwrap();
        let nodex_core_contracts::database::DatabaseReadValue::ReadyWork { pages } = ready.value
        else {
            panic!()
        };
        assert_eq!(pages.len(), 1);
        assert_eq!(pages[0].page_id, ids[0]);
        assert_eq!(
            pages[0]
                .page_work
                .assignee
                .as_ref()
                .unwrap()
                .agent_selection()
                .unwrap()
                .model,
            "chosen"
        );
        assert_eq!(
            pages[0]
                .page_work
                .assignee
                .as_ref()
                .unwrap()
                .agent_selection()
                .unwrap()
                .effort
                .as_deref(),
            Some("high")
        );
        let detail = database
            .read(
                &host(),
                ModuleReadRequest {
                    contract_version: DATABASE_CONTRACT_VERSION,
                    read: nodex_core_contracts::database::DatabaseRead::RowDetail {
                        page_id: ids[0].clone(),
                    },
                },
            )
            .unwrap();
        let nodex_core_contracts::database::DatabaseReadValue::RowDetail { value } = detail.value
        else {
            panic!()
        };
        assert_eq!(value.body_markdown, "Write **a brief**.\n\n- Include tests");
        assert_eq!(
            value
                .summary
                .work
                .assignee
                .as_ref()
                .unwrap()
                .agent_selection()
                .unwrap()
                .model,
            "chosen"
        );
        assert!(value.summary.work.auto_start);
        assert_eq!(value.summary.work.unsatisfied_count, 0);

        let context = database
            .read(
                &host(),
                ModuleReadRequest {
                    contract_version: DATABASE_CONTRACT_VERSION,
                    read: nodex_core_contracts::database::DatabaseRead::WorkContext {
                        page_id: ids[1].clone(),
                    },
                },
            )
            .unwrap();
        let nodex_core_contracts::database::DatabaseReadValue::WorkContext { value } =
            context.value
        else {
            panic!()
        };
        assert_eq!(value.prerequisites[0].page.page_id, ids[0]);
        assert_eq!(value.prerequisites[0].page.title, "Prepare");
        assert!(!value.prerequisites[0].satisfied);
    }
    #[test]
    fn grouped_plan_requires_all_members_and_explicit_user_review() {
        use nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestedDispatch;
        let w = seeded_workspace();
        send(&w.module, "first", "Prepare a brief");
        send(&w.module, "second", "Then implement it");
        let pages = vec!["page:first".into(), "page:second".into()];
        grouped_request(&w.module, "request:plan", pages.clone());
        let mut settlement = ProjectWorkspaceIntent::SettleInboxSuggestion {
            batches: vec![],
            turn_advice: vec![],
            decision_session_id: None,
            automatic_dispatch: true,
            request_id: "request:plan".into(),
            generation: 1,
            titles: vec![],
            suggestions: vec![ProjectWorkspaceInboxSuggestedDispatch {
                explicit_request: true,
                proposal_id: "proposal:plan".into(),
                page_ids: pages.clone(),
                action: plan(PROJECT),
                entry_kind: None,
                summary: "Prepare and implement".into(),
                rationale: None,
            }],
            produced_by: None,
            error: None,
        };
        assert_eq!(
            apply_host_error(&w.module, "settle:explicit", settlement.clone()),
            CoreErrorCode::InvalidInput
        );
        let ProjectWorkspaceIntent::SettleInboxSuggestion { suggestions, .. } = &mut settlement
        else {
            panic!()
        };
        suggestions[0].explicit_request = false;
        suggestions[0].page_ids.pop();
        assert_eq!(
            apply_host_error(&w.module, "settle:partial", settlement.clone()),
            CoreErrorCode::InvalidInput
        );
        let ProjectWorkspaceIntent::SettleInboxSuggestion { suggestions, .. } = &mut settlement
        else {
            panic!()
        };
        suggestions[0].page_ids = pages;
        apply_host(&w.module, "settle:plan", settlement);
        assert!(outbox(&w.module).is_empty());
        apply_host(
            &w.module,
            "confirm:group",
            confirmation(&w.module, InboxConfirmedBy::User),
        );
        let history = window(&w.module, ProjectWorkspaceInboxWindowFilter::Processed);
        assert_eq!(history.len(), 2);
        assert_eq!(
            history[0].proposal.as_ref().unwrap().created_page_ids.len(),
            2
        );
        assert_eq!(history[0].proposal, history[1].proposal);
    }
    #[test]
    fn plan_core_validates_graph_bounds_and_project_scope() {
        let w = seeded_workspace();
        send_to(&w.module, "scoped", "Plan in this Project", Some(PROJECT));
        let entry = pending(&w.module).remove(0);
        for (index, kind) in [
            "cycle",
            "unknown",
            "duplicate",
            "self",
            "foreign",
            "title",
            "body",
        ]
        .iter()
        .enumerate()
        {
            let mut action = plan(PROJECT);
            let ProjectWorkspaceInboxDispatchAction::Plan { steps, .. } = &mut action else {
                panic!()
            };
            match *kind {
                "cycle" => steps[0].blocked_by = vec!["b".into()],
                "unknown" => steps[1].blocked_by = vec!["missing".into()],
                "duplicate" => steps[1].key = "a".into(),
                "self" => steps[0].blocked_by = vec!["a".into()],
                "foreign" => steps[1].project_id = "other".into(),
                "title" => steps[0].title = "x".repeat(121),
                "body" => steps[0].body = "x".repeat(4001),
                _ => unreachable!(),
            }
            assert!(
                apply_proposal(
                    &w.module,
                    &format!("invalid:{index}"),
                    TestProposal {
                        proposal_id: format!("invalid:{index}"),
                        page_ids: vec![entry.page_id.clone()],
                        basis: vec![entry.basis.clone()],
                        action,
                        entry_kind: None,
                        summary: "Plan".into(),
                        rationale: None,
                        produced_by: None
                    }
                )
                .is_err(),
                "{kind}"
            );
        }
    }
}

#[test]
fn a_first_inbox_handoff_captures_the_current_person_choice_as_its_attempt_baseline() {
    let w = seeded_workspace();
    let m = &w.module;
    send_to(m, "first-handoff", "Build this", Some(PROJECT));
    set_status_by_hand(&w, "page:first-handoff", "plan");
    set_status_by_hand(&w, "page:first-handoff", "triage");
    dispatch(
        m,
        "first-handoff",
        &["page:first-handoff"],
        ProjectWorkspaceInboxDispatchAction::NewChat {
            skills: vec![],
            additions: vec![],
            project_id: Some(PROJECT.into()),
            prompt: "Build this".into(),
            agent: None,
        },
        Some("session:first-handoff"),
    );
    assert_eq!(
        status_of(&w, "page:first-handoff").as_deref(),
        Some("doing")
    );
    let fence=w.kernel.readers().read_default(|c|Ok(c.query_row("SELECT status_fence FROM project_session_pages WHERE page_id='page:first-handoff' AND session_id='session:first-handoff'",[],|r|r.get::<_,i64>(0))?)).unwrap();
    assert_eq!(fence, 2);
    set_status_by_hand(&w, "page:first-handoff", "done");
    assert_eq!(status_of(&w, "page:first-handoff").as_deref(), Some("done"));
}

#[path = "inbox_snooze_tests.rs"]
mod snooze;

fn notes_title(workspace: &TestWorkspace, page: &str) -> String {
    workspace
        .kernel
        .readers()
        .read_default(|connection| {
            Ok(connection.query_row(
                "SELECT material.title FROM pages page
                 JOIN document_materializations material ON material.document_id=page.document_id
                 WHERE page.block_id=?1",
                [page],
                |row| row.get(0),
            )?)
        })
        .unwrap()
}

#[test]
fn notes_are_bound_to_the_inbox_and_retain_page_identity_when_returned() {
    let workspace = seeded_workspace();
    let m = &workspace.module;
    let read_note = |page: &str| {
        let ProjectWorkspaceReadValue::InboxEntry { item: Some(item) } = read_host(
            m,
            ProjectWorkspaceRead::InboxEntry {
                page_id: page.into(),
            },
        ) else {
            panic!("Missing intake {page}");
        };
        *item
    };
    for (id, project, scope, title) in [
        (
            "library-note",
            None,
            ProjectWorkspaceInboxScope::Library,
            "Notes",
        ),
        (
            "project-note",
            Some(PROJECT),
            project_scope(),
            "Nodex Notes",
        ),
    ] {
        let library_notes = summary_in(m, ProjectWorkspaceInboxScope::All).notes_page_id;
        assert!(summary_in(m, scope.clone()).notes_page_id.is_none());
        send_to(m, id, "Design reference", project);
        let page = format!("page:{id}");
        // The Library Inbox offers decisions on messages from every Project.
        let before = window_in(
            m,
            ProjectWorkspaceInboxScope::All,
            ProjectWorkspaceInboxWindowFilter::Inbox,
        )
        .into_iter()
        .find(|entry| entry.page_id == page)
        .expect("The message is in the combined Inbox");
        assert!(before.page_key.is_some());
        let save = |parent_page_id| ProjectWorkspaceIntent::DispatchInboxEntries {
            expected_store_epoch: "epoch-1".into(),
            proposal_id: format!("proposal:{id}"),
            basis: vec![before.basis.clone()],
            execution_selection: None,
            page_ids: vec![page.clone()],
            action: ProjectWorkspaceInboxDispatchAction::SaveToNotes { parent_page_id },
            session_id: None,
        };
        assert_eq!(
            apply_host_error(m, &format!("{id}:wrong-tree"), save(Some(page.clone()))),
            CoreErrorCode::InvalidInput
        );
        assert!(summary_in(m, scope.clone()).notes_page_id.is_none());
        let saved = m
            .apply(&host(), request(&format!("{id}:save"), save(None)))
            .unwrap();
        assert!(saved.committed.value.inbox_undo_token.is_some());
        let root = summary_in(m, scope.clone()).notes_page_id.unwrap();
        assert_eq!(
            saved.committed.value.inbox_notes.unwrap().notes_page_id,
            root
        );
        if project.is_some() {
            assert_ne!(library_notes.as_deref(), Some(root.as_str()));
            assert_eq!(
                summary_in(m, ProjectWorkspaceInboxScope::All).notes_page_id,
                library_notes
            );
        }
        assert_eq!(notes_title(&workspace, &root), title);
        assert_eq!(page_parent(&workspace, &page), root);
        let note = read_note(&page);
        assert_eq!(note.basis.content_hash, before.basis.content_hash);
        assert_eq!(note.scope, scope);
        assert!(!note.waiting);
        assert!(note.page_status.is_none() && note.page_key.is_none());
        assert!(window_in(m, scope.clone(), ProjectWorkspaceInboxWindowFilter::Inbox).is_empty());
        let turns = workspace
            .kernel
            .readers()
            .read_default(|c| super::page_turn::turns(c, std::slice::from_ref(&page)))
            .unwrap();
        assert!(turns[0].reason.is_none());
        let activity = activity_in(
            m,
            scope.clone(),
            nodex_core_contracts::sources::ActivityFilter::Messages,
        );
        assert_eq!(activity[0].description, "Saved “Design reference” to Notes");
        let root_for_write = root.clone();
        workspace
            .kernel
            .writer()
            .call(move |c| {
                assert!(
                    c.execute(
                        "UPDATE blocks SET lifecycle='archived' WHERE id=?1",
                        [&root_for_write]
                    )
                    .is_err()
                );
                assert!(
                    c.execute("DELETE FROM blocks WHERE id=?1", [&root_for_write])
                        .is_err()
                );
                Ok(())
            })
            .unwrap();
        if project.is_none() {
            apply_host(
                m,
                &format!("{id}:undo"),
                ProjectWorkspaceIntent::UndoInboxDecision {
                    undo_token: saved.committed.value.inbox_undo_token.unwrap(),
                },
            );
        } else {
            apply_host(
                m,
                &format!("{id}:return"),
                ProjectWorkspaceIntent::ReturnInboxMessages {
                    page_ids: vec![page.clone()],
                },
            );
        }
        let returned = read_note(&page);
        assert!(returned.waiting);
        assert_eq!(returned.page_key, before.page_key);
        assert_eq!(returned.page_status.unwrap().id, "triage");
        // Finish this case before examining the other Inbox scope.
        apply_host(
            m,
            &format!("{id}:done"),
            ProjectWorkspaceIntent::MarkInboxMessagesDone {
                page_ids: vec![page],
            },
        );
    }
}

#[test]
fn ensure_notes_reuses_one_binding_for_open_and_save_in_the_same_inbox() {
    let workspace = seeded_workspace();
    let m = &workspace.module;
    let other_project = "project:other";
    super::test_support::create_project(m, "create:other", other_project);
    let other_scope = ProjectWorkspaceInboxScope::Project {
        project_id: other_project.into(),
    };
    let rename_project = |operation, revision, name: &str| {
        apply_host(
            m,
            operation,
            ProjectWorkspaceIntent::UpdateProject {
                project_id: PROJECT.into(),
                expected_binding_revision: revision,
                name: Some(name.into()),
                description: None,
                appearance: None,
                source_roots: None,
            },
        );
    };
    rename_project("rename:before-notes", 1, "Design *System*");
    assert!(summary_in(m, project_scope()).notes_page_id.is_none());
    let ensure = |operation| {
        m.apply(
            &host(),
            request(
                operation,
                ProjectWorkspaceIntent::EnsureInboxNotes {
                    scope: project_scope(),
                },
            ),
        )
        .unwrap()
    };
    let created = ensure("notes:ensure");
    assert!(created.event.is_some());
    let notes = created.committed.value.inbox_notes.unwrap();
    let root = &notes.notes_page_id;
    assert_eq!(
        summary_in(m, project_scope()).notes_page_id.as_ref(),
        Some(root)
    );
    assert!(summary_in(m, other_scope).notes_page_id.is_none());
    assert!(summary(m).notes_page_id.is_none());

    let repeated = ensure("notes:ensure-again");
    assert!(repeated.event.is_none());
    assert_eq!(repeated.committed.commit_seq, created.committed.commit_seq);
    assert_eq!(repeated.committed.value.inbox_notes.as_ref(), Some(&notes));

    rename_project("rename:after-notes", 2, "New name");
    assert_eq!(notes_title(&workspace, root), "Design *System* Notes");
    use nodex_core_contracts::library::{LibraryIntent, LibraryPageWriteDestination};
    let section = crate::library::LibraryModule::new("profile-1", "library-1", &workspace.kernel)
        .apply(
            &host(),
            ModuleApplyRequest {
                contract_version: nodex_core_contracts::LIBRARY_CONTRACT_VERSION,
                operation_id: "notes:create-section".into(),
                store_epoch: StoreEpoch("epoch-1".into()),
                intent: LibraryIntent::CreatePageFromText {
                    title_markdown: "References".into(),
                    markdown: String::new(),
                    destination: LibraryPageWriteDestination::Page {
                        page_id: root.clone(),
                        at: None,
                    },
                    values: vec![],
                },
            },
        )
        .unwrap()
        .committed
        .value
        .page_create
        .unwrap()
        .page_id;
    send_to(m, "after-open", "Design reference", Some(PROJECT));
    let proposal = "proposal:save-after-open";
    propose(
        m,
        proposal,
        &pending(m).remove(0),
        ProjectWorkspaceInboxDispatchAction::SaveToNotes {
            parent_page_id: Some(section.clone()),
        },
    );
    let saved = m
        .apply(
            &host(),
            request(
                "notes:save-after-open",
                ProjectWorkspaceIntent::ConfirmInboxDispatch {
                    skill_invocations: vec![],
                    confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::User,
                    expected_store_epoch: "epoch-1".into(),
                    basis: proposal_basis(m, proposal),
                    execution_selection: None,
                    proposal_id: proposal.into(),
                    expected_revision: 1,
                    action: None,
                    session_id: None,
                },
            ),
        )
        .unwrap();
    assert_eq!(saved.committed.value.inbox_notes.as_ref(), Some(&notes));
    assert_eq!(page_parent(&workspace, "page:after-open"), section);
}

#[test]
fn returning_a_message_requires_the_page_to_have_no_active_chat() {
    let workspace = seeded_workspace();
    let m = &workspace.module;
    send(m, "active", "Check a reference.");
    dispatch(
        m,
        "active-chat",
        &["page:active"],
        ProjectWorkspaceInboxDispatchAction::NewChat {
            project_id: None,
            prompt: "Check this".into(),
            agent: None,
            additions: vec![],
            skills: vec![],
        },
        Some("session:active"),
    );
    assert_eq!(
        apply_host_error(
            m,
            "return-active",
            ProjectWorkspaceIntent::ReturnInboxMessages {
                page_ids: vec!["page:active".into()],
            }
        ),
        CoreErrorCode::Conflict
    );
}

#[test]
fn location_only_moves_keep_the_current_status_and_follow_the_page_project() {
    let workspace = seeded_workspace();
    let module = &workspace.module;
    send_to(module, "moving", "Route this reference", Some(PROJECT));
    send(module, "library-sample", "A Library message");
    let page = "page:moving";
    let project_source = page_parent(&workspace, page);
    let library_source = page_parent(&workspace, "page:library-sample");
    let transfer = |operation: &str, data_source_id: &str| {
        let (placement, membership) = workspace
            .kernel
            .readers()
            .read_default(|c| {
                Ok(c.query_row(
                    "SELECT block.placement_revision,membership.revision
                     FROM blocks block JOIN data_source_page_memberships membership
                       ON membership.page_block_id=block.id AND membership.removed_at IS NULL
                     WHERE block.id=?1",
                    [page],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
                )?)
            })
            .unwrap();
        crate::database::DatabaseModule::new("profile-1", "library-1", &workspace.kernel)
            .apply(
                &host(),
                ModuleApplyRequest {
                    contract_version: DATABASE_CONTRACT_VERSION,
                    operation_id: operation.into(),
                    store_epoch: StoreEpoch("epoch-1".into()),
                    intent: vec![DatabaseIntent::TransferPage {
                        page_id: page.into(),
                        expected_parent_revision: placement,
                        expected_active_membership_revision: membership,
                        target:
                            nodex_core_contracts::database::DatabaseTransferTarget::DataSource {
                                data_source_id: data_source_id.into(),
                            },
                    }],
                },
            )
            .unwrap();
    };
    let waits_in = |scope| {
        window_in(module, scope, ProjectWorkspaceInboxWindowFilter::Inbox)
            .iter()
            .any(|item| item.page_id == page)
    };
    assert!(waits_in(project_scope()));
    transfer("move-to-library", &library_source);
    assert!(waits_in(ProjectWorkspaceInboxScope::Library));
    assert!(!waits_in(project_scope()));
    set_status_by_hand(&workspace, page, "plan");
    transfer("move-to-project", &project_source);
    assert_eq!(status_of(&workspace, page).as_deref(), Some("plan"));
    assert!(!waits_in(project_scope()));
    set_status_by_hand(&workspace, page, "triage");
    transfer("move-back-to-library", &library_source);
    assert_eq!(status_of(&workspace, page).as_deref(), Some("triage"));
    assert!(waits_in(ProjectWorkspaceInboxScope::Library));
    assert!(!waits_in(project_scope()));
}

mod start_requests {
    use super::*;
    use nodex_core_contracts::inbox::{
        InboxConfirmedBy, ProjectWorkspaceInboxFailureKind, ProjectWorkspaceInboxProposal,
        ProjectWorkspaceInboxStartRequest, ProjectWorkspaceInboxSuggestedDispatch,
        ProjectWorkspaceInboxSuggestionTitle,
    };

    const PAGE: &str = "page:capture";
    const BODY: &str = "Compare both homepage drafts.";

    fn capture(
        start: ProjectWorkspaceInboxStartRequest,
        project_id: Option<&str>,
    ) -> ProjectWorkspaceIntent {
        capture_message(start, project_id, BODY)
    }

    fn capture_message(
        start: ProjectWorkspaceInboxStartRequest,
        project_id: Option<&str>,
        body: &str,
    ) -> ProjectWorkspaceIntent {
        ProjectWorkspaceIntent::SendInboxMessage {
            require_confirmation: false,
            suggest_on_request: false,
            agent: None,
            start: Some(Box::new(start)),
            reply_to_page_id: None,
            expected_store_epoch: Some("epoch-1".into()),
            page_id: PAGE.into(),
            document_id: "document:capture".into(),
            body: body.into(),
            title: None,
            project_id: project_id.map(str::to_owned),
        }
    }

    fn routed() -> ProjectWorkspaceInboxStartRequest {
        ProjectWorkspaceInboxStartRequest::Routed {
            suggestions_off: false,
            execution_selection: None,
            preparation_error: None,
        }
    }

    fn candidates(module: &ProjectWorkspaceModule) -> Vec<ProjectWorkspaceInboxProposal> {
        let ProjectWorkspaceReadValue::InboxAutomaticDispatches { proposals, .. } = read_host(
            module,
            ProjectWorkspaceRead::InboxAutomaticDispatches { limit: 16 },
        ) else {
            panic!("automatic dispatch candidates")
        };
        proposals
    }

    fn chat_action(session: Option<&str>) -> ProjectWorkspaceInboxDispatchAction {
        match session {
            Some(session_id) => ProjectWorkspaceInboxDispatchAction::SendToChat {
                session_id: session_id.into(),
                prompt: BODY.into(),
                additions: vec![],
                skills: vec![],
            },
            None => ProjectWorkspaceInboxDispatchAction::NewChat {
                project_id: None,
                agent: None,
                prompt: BODY.into(),
                additions: vec![],
                skills: vec![],
            },
        }
    }

    fn settle(module: &ProjectWorkspaceModule, action: ProjectWorkspaceInboxDispatchAction) {
        let request = requests(module).remove(0);
        let proposal_id = format!("proposal:{}", request.request_id);
        apply_host(
            module,
            &format!("settle:{}", request.request_id),
            ProjectWorkspaceIntent::SettleInboxSuggestion {
                batches: vec![],
                turn_advice: vec![],
                request_id: request.request_id,
                generation: request.generation,
                decision_session_id: None,
                automatic_dispatch: false,
                titles: vec![ProjectWorkspaceInboxSuggestionTitle {
                    page_id: PAGE.into(),
                    title: "Homepage drafts".into(),
                }],
                suggestions: vec![ProjectWorkspaceInboxSuggestedDispatch {
                    proposal_id,
                    page_ids: vec![PAGE.into()],
                    explicit_request: false,
                    entry_kind: None,
                    summary: "Compare drafts".into(),
                    rationale: None,
                    action,
                }],
                produced_by: None,
                error: None,
            },
        );
    }

    #[test]
    fn starts_new_chat_atomically_and_reports_delivery() {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        super::super::test_support::create_library_image(&workspace, "capture-shot");
        let body = format!("{BODY}\n\n![](nodex://files/capture-shot)");
        let start = |execution_selection| {
            capture_message(
                ProjectWorkspaceInboxStartRequest::NewChat {
                    execution_selection,
                    preparation_error: None,
                },
                Some(PROJECT),
                &body,
            )
        };
        let selection = selection();
        let send = start(Some(selection.clone()));
        let result = module
            .apply(&host(), request("capture:send", send))
            .expect("capture and confirm");
        assert_eq!(result.committed.value.affected_session_ids.len(), 1);
        let work = &outbox(module)[0];
        assert_eq!(work.project_id.as_deref(), Some(PROJECT));
        assert_eq!(work.execution_selection.as_ref(), Some(&selection));
        assert_eq!(work.page_ids, [PAGE]);
        let text = work.final_text.as_ref().unwrap();
        assert!(text.starts_with(BODY));
        assert!(text.contains("[Image #1]"));
        assert_eq!(work.images[0].file_id, "capture-shot");

        let replay = module
            .apply(&host(), request("capture:send", start(None)))
            .expect("replay the original decision without a new selection");
        assert!(replay.committed.receipt.mutation.duplicate);
        assert_eq!(outbox(module).len(), 1);

        apply_host(
            module,
            "capture:complete",
            ProjectWorkspaceIntent::CompleteInboxDispatch {
                expected_revision: work.revision,
                message_id: work.message_id.clone(),
                proposal_id: work.proposal_id.clone(),
                unavailable_skill_names: vec![],
                dispatched_thread_id: Some("thread:capture".into()),
            },
        );
        let proposal = window_in(
            module,
            project_scope(),
            ProjectWorkspaceInboxWindowFilter::Processed,
        )
        .into_iter()
        .find(|item| item.page_id == PAGE)
        .unwrap()
        .proposal
        .unwrap();
        assert_eq!(proposal.confirmed_by, Some(InboxConfirmedBy::User));
        assert_eq!(
            proposal.state,
            ProjectWorkspaceInboxProposalState::Completed
        );
        let chat = proposal.chat.unwrap();
        assert_eq!(chat.session_id, work.session_id);
        assert_eq!(chat.project_id.as_deref(), Some(PROJECT));
        assert_eq!(chat.display_title, BODY);
    }

    #[test]
    fn routed_capture_survives_disabled_automatic_preparation_and_retries() {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        apply_host(module, "capture:send", capture(routed(), None));
        apply_host(
            module,
            "capture:prepare",
            ProjectWorkspaceIntent::PrepareInboxSuggestions {
                request_id: "capture:automatic".into(),
                limit: 8,
                automatic: false,
            },
        );
        assert_eq!(
            item(module, PAGE).suggestion_state,
            ProjectWorkspaceInboxSuggestionState::Pending
        );
        let request = requests(module).remove(0);
        assert_eq!(request.page_ids, [PAGE]);

        apply_host(
            module,
            "capture:fail",
            ProjectWorkspaceIntent::SettleInboxSuggestion {
                batches: vec![],
                turn_advice: vec![],
                request_id: request.request_id,
                generation: request.generation,
                decision_session_id: None,
                automatic_dispatch: false,
                titles: vec![],
                suggestions: vec![],
                produced_by: None,
                error: Some("The Agent could not start.".into()),
            },
        );
        let entry = item(module, PAGE);
        assert_eq!(
            entry.suggestion_state,
            ProjectWorkspaceInboxSuggestionState::Failed
        );
        assert_eq!(
            entry.suggestion_error.as_deref(),
            Some("The Agent could not start.")
        );
        grouped_request(module, "capture:retry", vec![PAGE.into()]);
        settle(module, chat_action(None));
        assert_eq!(candidates(module).len(), 1);
    }

    #[test]
    fn sender_consent_confirms_either_kind_of_chat_without_a_standing_preference() {
        for session in [None, Some("session:target")] {
            let workspace = seeded_workspace();
            let module = &workspace.module;
            if let Some(session) = session {
                create_session_thread(module, "target", session, "thread:target", Some(PROJECT), 1);
            }
            apply_host(module, "capture:send", capture(routed(), None));
            let action = chat_action(session);
            let mut suggested = action.clone();
            match &mut suggested {
                ProjectWorkspaceInboxDispatchAction::NewChat { additions, .. }
                | ProjectWorkspaceInboxDispatchAction::SendToChat { additions, .. } => {
                    additions.push("Delegate the comparison to a separate Agent.".into());
                }
                _ => unreachable!(),
            }
            settle(module, suggested);
            let proposal = candidates(module).remove(0);
            assert!(!proposal.explicit_request);
            let confirm = ProjectWorkspaceIntent::ConfirmInboxDispatch {
                confirmed_by: InboxConfirmedBy::Nodex,
                expected_store_epoch: "epoch-1".into(),
                expected_revision: proposal.revision,
                proposal_id: proposal.proposal_id,
                action: Some(action.clone()),
                session_id: Some("session:captured".into()),
                execution_selection: session.is_none().then(selection),
                skill_invocations: vec![],
                basis: proposal.basis,
            };
            apply_host(module, "capture:confirm", confirm.clone());
            apply_host(module, "capture:confirm", confirm);
            let work = outbox(module);
            assert_eq!(work.len(), 1);
            assert_eq!(work[0].session_id, session.unwrap_or("session:captured"));
            assert_eq!(work[0].action, action);
        }
    }

    #[test]
    fn routed_capture_waits_for_other_proposals_and_withdraws_consent_on_edit_or_decision() {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        apply_host(module, "capture:send", capture(routed(), None));
        settle(module, ProjectWorkspaceInboxDispatchAction::Keep);
        assert!(candidates(module).is_empty());
        let entry = item(module, PAGE);
        assert_eq!(
            entry.proposal.unwrap().action,
            ProjectWorkspaceInboxDispatchAction::Keep
        );
        apply_host(
            module,
            "capture:edit",
            ProjectWorkspaceIntent::EditInboxMessage {
                page_id: PAGE.into(),
                basis: entry.basis,
                original_body: entry.body,
                body: "Save these homepage drafts for later.".into(),
            },
        );
        grouped_request(module, "capture:again", vec![PAGE.into()]);
        settle(module, chat_action(None));
        assert!(candidates(module).is_empty());

        let workspace = seeded_workspace();
        let module = &workspace.module;
        apply_host(module, "capture:send", capture(routed(), None));
        settle(module, chat_action(None));
        assert_eq!(candidates(module).len(), 1);
        apply_host(
            module,
            "capture:keep",
            ProjectWorkspaceIntent::KeepInboxEntries {
                page_ids: vec![PAGE.into()],
            },
        );
        assert!(candidates(module).is_empty());
        assert!(outbox(module).is_empty());
    }

    #[test]
    fn direct_capture_saves_the_message_when_the_chat_agent_cannot_be_resolved() {
        for fallback in [false, true] {
            let workspace = seeded_workspace();
            let module = &workspace.module;
            let reason = "Choose another Agent in Inbox settings.";
            let start = |execution_selection, preparation_error| {
                if fallback {
                    ProjectWorkspaceInboxStartRequest::Routed {
                        suggestions_off: true,
                        execution_selection,
                        preparation_error,
                    }
                } else {
                    ProjectWorkspaceInboxStartRequest::NewChat {
                        execution_selection,
                        preparation_error,
                    }
                }
            };
            apply_host(
                module,
                "capture:send",
                capture(start(None, Some(reason.into())), None),
            );
            let entry = item(module, PAGE);
            assert!(entry.waiting);
            assert_eq!(entry.body, BODY);
            assert_eq!(entry.suggestion_error.as_deref(), Some(reason));
            assert_eq!(
                entry.suggestion_state,
                ProjectWorkspaceInboxSuggestionState::Failed
            );
            assert!(outbox(module).is_empty());
            assert!(requests(module).is_empty());
            let replay = module
                .apply(
                    &host(),
                    request(
                        "capture:send",
                        capture(start(Some(selection()), None), None),
                    ),
                )
                .unwrap();
            assert!(replay.committed.receipt.mutation.duplicate);
            assert!(outbox(module).is_empty());
            assert_eq!(item(module, PAGE).suggestion_error.as_deref(), Some(reason));
        }
    }

    #[test]
    fn routed_preparation_failure_keeps_the_suggestion_and_consent_for_a_new_request() {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        apply_host(module, "capture:send", capture(routed(), None));
        settle(module, chat_action(None));
        let proposal = candidates(module).remove(0);
        let reason = "The selected model is unavailable.";
        let failure = |revision| ProjectWorkspaceIntent::RecordInboxStartPreparationFailure {
            expected_store_epoch: "epoch-1".into(),
            proposal_id: proposal.proposal_id.clone(),
            expected_revision: revision,
            message: reason.into(),
        };
        assert_eq!(
            apply_host_error(
                module,
                "capture:stale-failure",
                failure(proposal.revision + 1)
            ),
            CoreErrorCode::RevisionConflict
        );
        assert_eq!(candidates(module).len(), 1);
        apply_host(
            module,
            "capture:preparation-failed",
            failure(proposal.revision),
        );
        let entry = item(module, PAGE);
        assert_eq!(
            entry.proposal.unwrap().state,
            ProjectWorkspaceInboxProposalState::Open
        );
        assert_eq!(entry.suggestion_error.as_deref(), Some(reason));
        assert_eq!(
            entry.suggestion_state,
            ProjectWorkspaceInboxSuggestionState::Failed
        );
        assert!(candidates(module).is_empty());
        assert!(outbox(module).is_empty());

        grouped_request(module, "capture:retry", vec![PAGE.into()]);
        let entry = item(module, PAGE);
        assert_eq!(
            entry.suggestion_state,
            ProjectWorkspaceInboxSuggestionState::Pending
        );
        assert_eq!(entry.suggestion_error, None);
        settle(module, chat_action(None));
        assert_eq!(candidates(module).len(), 1);
    }

    #[test]
    fn routed_start_with_suggestions_off_can_retry_a_delivery_from_the_row() {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        apply_host(
            module,
            "capture:send",
            capture(
                ProjectWorkspaceInboxStartRequest::Routed {
                    suggestions_off: true,
                    execution_selection: Some(selection()),
                    preparation_error: None,
                },
                None,
            ),
        );
        assert!(requests(module).is_empty());
        let work = &outbox(module)[0];
        assert!(work.project_id.is_none());
        apply_host(
            module,
            "capture:fail-delivery",
            ProjectWorkspaceIntent::FailInboxDispatch {
                expected_revision: work.revision,
                message_id: work.message_id.clone(),
                proposal_id: work.proposal_id.clone(),
                failure_kind: ProjectWorkspaceInboxFailureKind::Unavailable,
                message: "The Agent is offline.".into(),
            },
        );
        let proposal = item(module, PAGE).proposal.unwrap();
        assert_eq!(proposal.state, ProjectWorkspaceInboxProposalState::Failed);
        assert_eq!(
            proposal.failure_kind,
            Some(ProjectWorkspaceInboxFailureKind::Unavailable)
        );
        assert_eq!(
            proposal.failure_message.as_deref(),
            Some("The Agent is offline.")
        );
        apply_host(
            module,
            "capture:retry",
            ProjectWorkspaceIntent::RetryInboxDispatch {
                proposal_id: proposal.proposal_id,
            },
        );
        let retry = &outbox(module)[0];
        assert_eq!(retry.message_id, work.message_id);
        assert_eq!(retry.session_id, work.session_id);
    }
}
