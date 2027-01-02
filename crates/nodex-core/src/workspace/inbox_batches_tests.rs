//! Where follow-ups wait, who arranges them, and what one batch start delivers.
use super::*;
use nodex_core_contracts::inbox::{
    InboxAutoHandle, InboxBatchDraft, InboxBatchOrigin, InboxFollowUpDestination, InboxPlace,
    InboxSettledBatch, ProjectWorkspaceInboxSuggestionMode,
};

type Destination = InboxFollowUpDestination;

fn follow_up(m: &ProjectWorkspaceModule, chat: &str, id: &str) {
    apply_host(
        m,
        &format!("follow-up-{id}"),
        agent_command(
            chat,
            ProjectWorkspaceIntent::SendInboxMessage {
                require_confirmation: false,
                suggest_on_request: false,
                page_id: format!("page:{id}"),
                document_id: format!("document:{id}"),
                body: format!("Noticed {id}"),
                title: Some(format!("Fix {id}")),
                project_id: None,
                reply_to_page_id: None,
                agent: None,
                start: None,
                expected_store_epoch: None,
            },
        ),
    );
}

fn pages(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|id| format!("page:{id}")).collect()
}

fn prepare(m: &ProjectWorkspaceModule, id: &str) {
    apply_host(
        m,
        &format!("prepare-{id}"),
        ProjectWorkspaceIntent::PrepareInboxSuggestions {
            request_id: format!("request-{id}"),
            limit: 8,
            automatic: true,
        },
    );
}

fn arrange(m: &ProjectWorkspaceModule, op: &str, ids: &[&str], destination: Destination) {
    apply_host(
        m,
        op,
        ProjectWorkspaceIntent::ArrangeInboxFollowUps {
            page_ids: pages(ids),
            destination,
        },
    );
}

fn new_chat() -> ProjectWorkspaceInboxDispatchAction {
    ProjectWorkspaceInboxDispatchAction::NewChat {
        project_id: None,
        prompt: "Handle this batch".into(),
        agent: None,
        skills: vec![],
        additions: vec![],
    }
}

fn batch(id: &str, ids: &[&str], create: bool) -> InboxSettledBatch {
    InboxSettledBatch {
        batch_id: format!("batch:{id}"),
        page_ids: pages(ids),
        create: create.then(|| InboxBatchDraft {
            name: format!("Batch {id}"),
            action: Some(new_chat()),
            rationale: Some("They touch the same code".into()),
        }),
    }
}

fn grouping_run(
    m: &ProjectWorkspaceModule,
) -> Option<nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionRequest> {
    requests(m)
        .into_iter()
        .find(|request| request.mode == ProjectWorkspaceInboxSuggestionMode::Batch)
}

fn settle(
    m: &ProjectWorkspaceModule,
    op: &str,
    batches: Vec<InboxSettledBatch>,
    singles: Vec<(&str, ProjectWorkspaceInboxDispatchAction)>,
) {
    let request = grouping_run(m).expect("grouping run");
    apply_host(
        m,
        op,
        ProjectWorkspaceIntent::SettleInboxSuggestion {
            batches,
            turn_advice: vec![],
            decision_session_id: None,
            automatic_dispatch: true,
            request_id: request.request_id,
            generation: request.generation,
            titles: vec![],
            suggestions: singles
                .into_iter()
                .map(|(id, action)| ProjectWorkspaceInboxSuggestedDispatch {
                    proposal_id: format!("proposal:{op}:{id}"),
                    page_ids: pages(&[id]),
                    explicit_request: false,
                    action,
                    entry_kind: None,
                    summary: "Handle it".into(),
                    rationale: None,
                })
                .collect(),
            produced_by: Some("Nodex".into()),
            error: None,
        },
    );
}

fn listed(m: &ProjectWorkspaceModule) -> Vec<(String, Option<String>)> {
    window_in(
        m,
        ProjectWorkspaceInboxScope::All,
        ProjectWorkspaceInboxWindowFilter::FollowUps,
    )
    .into_iter()
    .map(|item| {
        (
            item.page_id.trim_start_matches("page:").to_owned(),
            item.batch.map(|batch| batch.name),
        )
    })
    .collect()
}

fn in_batch(m: &ProjectWorkspaceModule, name: &str) -> Vec<String> {
    let mut members = listed(m)
        .into_iter()
        .filter(|(_, batch)| batch.as_deref() == Some(name))
        .map(|(id, _)| id)
        .collect::<Vec<_>>();
    members.sort();
    members
}

fn dispatch_batch(m: &ProjectWorkspaceModule, op: &str, ids: &[&str]) {
    apply_host(
        m,
        op,
        ProjectWorkspaceIntent::DispatchInboxEntries {
            expected_store_epoch: "epoch-1".into(),
            basis: pages_basis(m, pages(ids)),
            execution_selection: Some(selection()),
            proposal_id: format!("proposal:{op}"),
            page_ids: pages(ids),
            action: new_chat(),
            session_id: Some(format!("chat:{op}")),
        },
    );
}

/// Two chats, one of them in a Project, and a third because one Run leaves at most five messages.
fn chats(m: &ProjectWorkspaceModule) {
    runtime_session(m, "loose", None);
    runtime_session(m, "later", None);
    runtime_session(m, "project", Some(PROJECT));
}

#[test]
fn the_source_decides_where_a_message_waits_and_only_a_move_is_stored() {
    let w = seeded_workspace();
    let m = &w.module;
    chats(m);
    runtime_session(m, "nightly", None);
    w.kernel
        .writer()
        .call(|connection| {
            connection.execute(
                "INSERT INTO automation_execution_runs(run_id,automation_id,session_id,state,created_at,updated_at,admission_hash)
                 VALUES('run:nightly','automation:nightly','nightly','running',1,1,?1)",
                ["a".repeat(64)],
            )?;
            Ok(())
        })
        .unwrap();
    send(m, "mine", "My own request");
    follow_up(m, "loose", "noticed");
    follow_up(m, "nightly", "report");
    let place = |id: &str| tidy_item(m, &format!("page:{id}")).place;
    assert_eq!(place("mine"), InboxPlace::Inbox);
    // The person asked the Automation for its messages.
    assert_eq!(place("report"), InboxPlace::Inbox);
    assert_eq!(place("noticed"), InboxPlace::FollowUps);
    let counts = summary(m);
    assert_eq!((counts.entry_count, counts.follow_ups_count), (2, 1));

    // Someone else's request never becomes a follow-up, and a follow-up is one again after a visit.
    assert!(
        m.apply(
            &host(),
            request(
                "file-mine",
                ProjectWorkspaceIntent::ArrangeInboxFollowUps {
                    page_ids: pages(&["mine"]),
                    destination: Destination::FollowUps,
                }
            )
        )
        .is_err()
    );
    set_important(m, "noticed", true);
    assert_eq!(place("noticed"), InboxPlace::Inbox);
    arrange(m, "back", &["noticed"], Destination::FollowUps);
    let item = tidy_item(m, "page:noticed");
    assert_eq!(
        (item.place, item.moved_to_inbox, item.important),
        (InboxPlace::FollowUps, false, false)
    );
}

#[test]
fn follow_ups_gather_before_grouping_and_nodex_keeps_what_a_person_arranged() {
    let w = seeded_workspace();
    let m = &w.module;
    chats(m);
    for id in ["a", "b", "c"] {
        follow_up(m, "loose", id);
    }
    follow_up(m, "project", "d");
    prepare(m, "early");
    assert!(requests(m).is_empty());
    // They keep waiting while automatic suggestions step back.
    apply_host(
        m,
        "step-back",
        ProjectWorkspaceIntent::PrepareInboxSuggestions {
            request_id: "request-step-back".into(),
            limit: 8,
            automatic: false,
        },
    );
    follow_up(m, "project", "e");
    prepare(m, "five");
    // One run reads every Project's follow-ups together.
    let gathered = requests(m).remove(0);
    assert_eq!(gathered.page_ids, pages(&["a", "b", "c", "d", "e"]));
    settle(
        m,
        "settle-first",
        vec![batch("one", &["a", "b", "d"], true)],
        vec![
            ("c", ProjectWorkspaceInboxDispatchAction::MarkDone),
            ("e", new_chat()),
        ],
    );
    assert_eq!(in_batch(m, "Batch one"), ["a", "b", "d"]);
    let item = tidy_item(m, "page:a").batch.unwrap();
    assert_eq!(item.origin, InboxBatchOrigin::Agent);
    assert_eq!(item.members.len(), 3);
    // A batch stays in one piece in the list, however its members arrived.
    let rows = listed(m);
    let first = rows.iter().position(|row| row.1.is_some()).unwrap();
    assert!(rows[first..first + 3].iter().all(|row| row.1.is_some()));

    // One decided beside the person's own messages for a while returns to its batch.
    arrange(m, "to-inbox", &["a"], Destination::Inbox);
    assert_eq!(in_batch(m, "Batch one"), ["b", "d"]);
    arrange(m, "back-from-inbox", &["a"], Destination::FollowUps);
    assert_eq!(in_batch(m, "Batch one"), ["a", "b", "d"]);

    // The person takes one out and starts a batch of their own.
    arrange(m, "take-out", &["b"], Destination::Ungrouped);
    arrange(
        m,
        "own-batch",
        &["d"],
        Destination::NewBatch {
            batch_id: "batch:mine".into(),
            name: "My batch".into(),
        },
    );
    assert_eq!(in_batch(m, "Batch one"), ["a"]);
    for id in ["f", "g", "h", "i", "j"] {
        follow_up(m, "later", id);
    }
    // The person's own message asks for its advice beside them, and neither holds up the other.
    send(m, "own", "Plan the release");
    prepare(m, "again");
    assert!(
        requests(m)
            .iter()
            .any(|request| request.page_ids == pages(&["own"]))
    );
    let again = grouping_run(m).expect("grouping run");
    // An earlier single may join a newcomer. What a person took out, or Nodex found finished, not.
    assert_eq!(again.page_ids, pages(&["f", "g", "h", "i", "j", "e"]));
    let ProjectWorkspaceReadValue::InboxSuggestionRequest {
        request: Some(frozen),
    } = read_host(
        m,
        ProjectWorkspaceRead::InboxSuggestionRequest {
            request_id: again.request_id.clone(),
        },
    )
    else {
        panic!("grouping request");
    };
    let mut offered = frozen
        .context
        .batches
        .iter()
        .map(|batch| (batch.name.as_str(), batch.room))
        .collect::<Vec<_>>();
    offered.sort();
    assert_eq!(offered, [("Batch one", 15), ("My batch", 15)]);

    // One of them decided meanwhile sends the others to the next run.
    apply_host(
        m,
        "finish-f",
        ProjectWorkspaceIntent::MarkInboxMessagesDone {
            page_ids: pages(&["f"]),
        },
    );
    assert!(grouping_run(m).is_none());
    prepare(m, "too-few");
    assert!(grouping_run(m).is_none());
    follow_up(m, "project", "k");
    prepare(m, "after");
    assert_eq!(
        grouping_run(m).expect("grouping run").page_ids,
        pages(&["g", "h", "i", "j", "k", "e"])
    );
    settle(
        m,
        "settle-second",
        vec![
            batch("mine", &["g", "h"], false),
            batch("two", &["i", "j", "k"], true),
        ],
        vec![("e", new_chat())],
    );
    assert_eq!(in_batch(m, "My batch"), ["d", "g", "h"]);
    assert_eq!(in_batch(m, "Batch two"), ["i", "j", "k"]);
}

#[test]
fn one_batch_starts_one_chat_and_undo_puts_a_member_back() {
    let w = seeded_workspace();
    let m = &w.module;
    chats(m);
    follow_up(m, "loose", "a");
    follow_up(m, "project", "b");
    follow_up(m, "project", "c");
    arrange(
        m,
        "group",
        &["a", "b", "c"],
        Destination::NewBatch {
            batch_id: "batch:labels".into(),
            name: "Label the buttons".into(),
        },
    );
    let done = m
        .apply(
            &host(),
            request(
                "done-c",
                ProjectWorkspaceIntent::MarkInboxMessagesDone {
                    page_ids: pages(&["c"]),
                },
            ),
        )
        .unwrap();
    assert_eq!(in_batch(m, "Label the buttons"), ["a", "b"]);
    apply_host(
        m,
        "undo-c",
        ProjectWorkspaceIntent::UndoInboxDecision {
            undo_token: done.committed.value.inbox_undo_token.unwrap(),
        },
    );
    assert_eq!(in_batch(m, "Label the buttons"), ["a", "b", "c"]);

    let project_home = super::page_parent(&w, "page:b");
    dispatch_batch(m, "start", &["a", "b", "c"]);
    let work = outbox(m);
    assert_eq!(work.len(), 1);
    let text = work[0].final_text.as_deref().unwrap();
    for part in ["Noticed a", "Noticed b", "Noticed c", "report_work"] {
        assert!(text.contains(part), "{part} is missing from {text}");
    }
    assert!(listed(m).is_empty());
    let started = tidy_item(m, "page:a").proposal.unwrap();
    assert_eq!(started.page_ids.len(), 3);
    assert_eq!(
        started.chat.unwrap().display_title,
        "Label the buttons".to_owned()
    );
    // The chat works for the Project without taking its Pages away.
    assert_eq!(super::page_parent(&w, "page:b"), project_home);
}

#[test]
fn a_batch_holds_what_one_start_can_deliver() {
    let w = seeded_workspace();
    let m = &w.module;
    let ids = (0..17).map(|n| format!("n{n:02}")).collect::<Vec<_>>();
    let ids = ids.iter().map(String::as_str).collect::<Vec<_>>();
    for (chat, ids) in ids.chunks(5).enumerate() {
        let chat = format!("chat-{chat}");
        runtime_session(m, &chat, None);
        for id in ids {
            follow_up(m, &chat, id);
        }
    }
    arrange(
        m,
        "fill",
        &ids[..16],
        Destination::NewBatch {
            batch_id: "batch:full".into(),
            name: "Full".into(),
        },
    );
    let error = m
        .apply(
            &host(),
            request(
                "overflow",
                ProjectWorkspaceIntent::ArrangeInboxFollowUps {
                    page_ids: pages(&ids[16..]),
                    destination: Destination::Batch {
                        batch_id: "batch:full".into(),
                    },
                },
            ),
        )
        .unwrap_err();
    assert_eq!(error.code, CoreErrorCode::ResourceExhausted);
    assert_eq!(in_batch(m, "Full").len(), 16);
}

#[test]
fn nodex_starts_one_batch_at_a_time_and_only_with_consent() {
    let w = seeded_workspace();
    let m = &w.module;
    chats(m);
    for id in ["a", "b", "c", "d", "e"] {
        follow_up(m, "loose", id);
    }
    prepare(m, "group");
    settle(
        m,
        "settle",
        vec![
            batch("one", &["a", "b"], true),
            batch("two", &["c", "d"], true),
        ],
        vec![("e", ProjectWorkspaceInboxDispatchAction::MarkDone)],
    );
    prepare(m, "unasked");
    assert!(auto_proposals(m).is_empty());

    apply_host(
        m,
        "consent",
        ProjectWorkspaceIntent::SetInboxRoutingConsent {
            auto_handle: vec![InboxAutoHandle::StartBatches],
        },
    );
    prepare(m, "first");
    let offer = auto_proposals(m).remove(0);
    assert_eq!(offer.page_ids, pages(&["a", "b"]));
    assert_eq!(offer.batch_id.as_deref(), Some("batch:one"));
    // While the offer waits for its Agent's budget, a newcomer joins the batch and its start.
    arrange(
        m,
        "join",
        &["e"],
        Destination::Batch {
            batch_id: "batch:one".into(),
        },
    );
    assert!(auto_proposals(m).is_empty());
    prepare(m, "with-newcomer");
    let offer = auto_proposals(m).remove(0);
    assert_eq!(offer.page_ids, pages(&["a", "b", "e"]));
    // The start covers whoever waits in the batch: one who leaves for the Inbox is not part of
    // it, and one who returns is again.
    arrange(m, "decide-alone", &["a"], Destination::Inbox);
    assert!(auto_proposals(m).is_empty());
    assert!(tidy_item(m, "page:a").proposal.is_none());
    prepare(m, "without-one");
    assert_eq!(auto_proposals(m).remove(0).page_ids, pages(&["b", "e"]));
    arrange(m, "return", &["a"], Destination::FollowUps);
    assert!(auto_proposals(m).is_empty());
    prepare(m, "with-returned");
    let offer = auto_proposals(m).remove(0);
    assert_eq!(offer.page_ids, pages(&["a", "b", "e"]));
    // It is still the person's batch: it keeps its place until its chat starts.
    assert_eq!(in_batch(m, "Batch one"), ["a", "b", "e"]);
    apply_host(
        m,
        "confirm",
        ProjectWorkspaceIntent::ConfirmInboxDispatch {
            skill_invocations: vec![],
            confirmed_by: InboxConfirmedBy::Nodex,
            expected_store_epoch: "epoch-1".into(),
            basis: offer.basis.clone(),
            execution_selection: Some(selection()),
            proposal_id: offer.proposal_id.clone(),
            expected_revision: offer.revision,
            action: Some(offer.action.clone()),
            session_id: Some("chat:first".into()),
        },
    );
    assert_eq!(outbox(m).len(), 1);
    prepare(m, "second");
    assert!(
        auto_proposals(m).is_empty(),
        "the first batch is unaccepted"
    );
    for id in ["a", "b", "e"] {
        set_status_by_hand(&w, &format!("page:{id}"), "done");
    }
    prepare(m, "third");
    assert_eq!(auto_proposals(m).remove(0).page_ids, pages(&["c", "d"]));
}
