//! The mixed Inbox window hydrates only its selected Page identities.
use crate::infrastructure::sqlite::StoreError;
use nodex_core_contracts::inbox::*;
use nodex_core_contracts::workspace::{PageTurn, SessionExecutionObservation};
use rusqlite::{Connection, OptionalExtension, params};

pub(super) fn require_turn(
    connection: &Connection,
    library: &str,
    page: &str,
    episode: Option<&str>,
) -> Result<PageTurn, StoreError> {
    let eligible=connection.query_row("SELECT EXISTS(SELECT 1 FROM inbox_rows WHERE row_kind='turn' AND page_id=?1 AND library_id=?2)",params![page,library],|r|r.get::<_,bool>(0))?;
    if !eligible {
        return Err(super::inbox::conflict(
            "This Page's Turn is no longer yours in the Inbox",
        ));
    }
    let turn = super::page_turn::read_turns(connection, library, &[page.to_owned()])?.remove(0);
    if episode.is_some_and(|expected| expected != turn.episode) {
        return Err(super::inbox::conflict(
            "This Turn changed; refresh the Inbox before acting",
        ));
    }
    Ok(turn)
}

pub(super) fn require_member_turn(
    connection: &Connection,
    context: &nodex_core_contracts::BoundModuleContext,
    library: &str,
    page: &str,
    episode: Option<&str>,
) -> Result<PageTurn, StoreError> {
    let turn = require_turn(connection, library, page, episode)?;
    let member = crate::infrastructure::actors::requesting_member(connection, context)?;
    if turn.actor != (nodex_core_contracts::workspace::TurnActor::Member { member_id: member }) {
        return Err(StoreError::new(
            crate::infrastructure::sqlite::StoreErrorCode::Unauthorized,
            "This Turn belongs to another Member",
            false,
        ));
    }
    Ok(turn)
}

pub(super) fn item(
    connection: &Connection,
    library: &str,
    page: &str,
    kind: &str,
    member: &str,
) -> Result<ProjectWorkspaceInboxItem, StoreError> {
    let (title, markdown, provisional_title): (String, String, Option<String>) = connection
        .query_row(
            "SELECT COALESCE(materialization.title,''),
                    substr(COALESCE(materialization.markdown,''),1,8192), entry.provisional_title
             FROM pages page
             LEFT JOIN document_materializations materialization ON materialization.document_id=page.document_id
             LEFT JOIN inbox_entries entry ON entry.page_id=page.block_id AND ?3='turn'
             WHERE page.block_id=?1 AND page.library_id=?2",
            params![page, library, kind],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
    let title_provisional =
        super::inbox_read::is_provisional_title(&title, provisional_title.as_deref());
    let (project, at): (Option<String>, String) = connection.query_row(
        "SELECT project_id,sort_at FROM inbox_rows WHERE page_id=?1 AND row_kind=?2",
        params![page, kind],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let scope = project.map_or(ProjectWorkspaceInboxScope::Library, |project_id| {
        ProjectWorkspaceInboxScope::Project { project_id }
    });
    let mut body = markdown;
    let mut suggestion_state = ProjectWorkspaceInboxSuggestionState::None;
    let mut suggestion_error = None;
    let turn = if kind == "turn" {
        let turn = require_turn(connection, library, page, None)?;
        let binding: Option<(String, bool, Option<String>)> = connection
            .query_row(
                "SELECT session_id,borrowed_scope_id IS NOT NULL,
                    CASE WHEN borrowed_scope_kind='run' THEN borrowed_scope_id END
                 FROM page_active_chats WHERE page_id=?1",
                [page],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let session = binding.as_ref().map(|(session, _, _)| session.as_str());
        let chat = session
            .map(|id| super::inbox_read::read_chat(connection, library, id))
            .transpose()?
            .flatten()
            .filter(|chat| !chat.archived);
        let observation: Option<String> = connection
            .query_row(
                "SELECT observed_json FROM page_active_chat_execution WHERE page_id=?1",
                [page],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
        let observation: Option<SessionExecutionObservation> = observation
            .map(|json| {
                serde_json::from_str(&json)
                    .map_err(|_| super::inbox::corrupt("Invalid execution observation"))
            })
            .transpose()?;
        let requests = observation
            .as_ref()
            .map(|o| o.pending_requests.as_slice())
            .unwrap_or_default();
        let question = requests.iter().find(|r| {
            matches!(
                r.kind,
                nodex_core_contracts::workspace::SessionExecutionRequestKind::Question
            )
        });
        let options = if requests.len() == 1 {
            question.map(|r| r.options.clone()).unwrap_or_default()
        } else {
            vec![]
        };
        let report_outcome = match turn.reason {
            Some(nodex_core_contracts::workspace::TurnReason::Review) => Some("ready"),
            Some(nodex_core_contracts::workspace::TurnReason::Blocked) => Some("blocked"),
            Some(nodex_core_contracts::workspace::TurnReason::Failed) => Some("failed"),
            _ => None,
        };
        let report:Option<String>=connection.query_row("SELECT report.report_summary FROM project_session_pages report JOIN page_active_chats active USING(page_id,session_id) WHERE report.page_id=?1 AND report.session_id=?2 AND report.report_outcome=?3 AND (active.borrowed_scope_id IS NULL OR report.report_run_id=COALESCE(?4,CASE WHEN active.borrowed_scope_kind='run' THEN active.borrowed_scope_id END))",params![page,session,report_outcome,observation.as_ref().and_then(|o|o.run_id.as_deref())],|r|r.get(0)).optional()?.flatten();
        let prerequisites = if turn.reason
            == Some(nodex_core_contracts::workspace::TurnReason::ReadyToStart)
        {
            connection.prepare("SELECT COALESCE(materialization.title,edge.target_page_block_id) FROM data_source_page_memberships membership JOIN data_source_relation_edges edge ON edge.source_membership_id=membership.id AND edge.property_id='blocked_by' JOIN pages prerequisite ON prerequisite.block_id=edge.target_page_block_id LEFT JOIN document_materializations materialization ON materialization.document_id=prerequisite.document_id WHERE membership.page_block_id=?1 AND membership.data_source_id=(SELECT parent_id FROM pages WHERE block_id=?1) AND membership.removed_at IS NULL ORDER BY edge.target_page_block_id LIMIT 16")?.query_map([page],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?
        } else {
            vec![]
        };
        // A refused start never became a Run, so its reason is only in the start itself.
        let refusal = if turn.reason == Some(nodex_core_contracts::workspace::TurnReason::Failed)
            && observation.as_ref().is_none_or(|o| o.run_id.is_none())
        {
            connection
                .query_row(
                    "SELECT rejection FROM page_work_launches WHERE page_id=?1 AND session_id=?2",
                    params![page, session],
                    |r| r.get::<_, Option<String>>(0),
                )
                .optional()?
                .flatten()
        } else {
            None
        };
        let observation_body = observation.as_ref().and_then(|observation| {
            if turn.reason == Some(nodex_core_contracts::workspace::TurnReason::Reply) {
                return observation
                    .last_reply_excerpt
                    .as_deref()
                    .filter(|text| !text.trim().is_empty());
            }
            observation.failure_reason.as_deref()
        });
        body = question
            .and_then(|request| request.question.clone())
            .or(report)
            .or(refusal)
            .or_else(|| observation_body.map(str::to_owned))
            .unwrap_or_else(|| match turn.reason {
                Some(nodex_core_contracts::workspace::TurnReason::ReadyToStart) => {
                    format!("Finished: {}", prerequisites.join(", "))
                }
                Some(nodex_core_contracts::workspace::TurnReason::Approval) => {
                    "Approval is waiting in the chat.".into()
                }
                Some(nodex_core_contracts::workspace::TurnReason::Failed) => {
                    "The chat failed.".into()
                }
                Some(nodex_core_contracts::workspace::TurnReason::Blocked) => {
                    "Work is blocked.".into()
                }
                Some(nodex_core_contracts::workspace::TurnReason::Stalled) => {
                    "The chat has stopped making progress.".into()
                }
                Some(nodex_core_contracts::workspace::TurnReason::Reply) => {
                    "The chat is waiting for your reply.".into()
                }
                _ => "Work is ready to review.".into(),
            });
        let url = connection
            .query_row(
                "SELECT url FROM page_pull_requests WHERE page_id=?1",
                [page],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        let delivery_error=connection.query_row("SELECT proposal.failure_message FROM page_turn_replies reply JOIN inbox_proposals proposal ON proposal.proposal_id=reply.proposal_id JOIN page_active_chats active ON active.page_id=reply.page_id AND active.session_id=proposal.dispatch_session_id WHERE reply.page_id=?1 AND (reply.episode=?2 OR (active.borrowed_scope_kind=reply.previous_scope_kind AND active.borrowed_scope_id=reply.previous_scope_id)) AND proposal.state='failed' ORDER BY proposal.updated_at DESC LIMIT 1",params![page,turn.episode],|r|r.get::<_,String>(0)).optional()?;
        let delivery_error = delivery_error.or_else(|| {
            (requests.len() > 1)
                .then(|| "Several requests are pending; open the chat to reply.".into())
        });
        let advice = super::inbox::turn_advice::current(connection, member, page, &turn.episode)?;
        (suggestion_state, suggestion_error) = super::inbox::turn_advice::request_state(
            connection,
            library,
            member,
            page,
            &turn.episode,
            advice.is_some(),
        )?;
        Some(InboxTurn {
            execution_state: observation.as_ref().map(|value| value.state),
            advice,
            scoped_run_id: binding.filter(|(_, borrowed, _)| *borrowed).and_then(
                |(_, _, selected_run)| observation.and_then(|o| o.run_id).or(selected_run),
            ),
            turn,
            active_chat: chat,
            options,
            pull_request_url: url,
            delivery_error,
        })
    } else {
        None
    };
    let page_status = if turn.is_some() {
        connection.query_row(
            "SELECT json_extract(value.value_json,'$'),json_extract(option.value,'$.name')
             FROM pages page JOIN data_source_page_memberships membership
               ON membership.page_block_id=page.block_id AND membership.removed_at IS NULL
               AND membership.data_source_id=page.parent_id AND page.parent_kind='data_source'
             JOIN data_source_properties property ON property.data_source_id=membership.data_source_id
               AND property.id='status' AND property.lifecycle='active' AND property.value_type='select'
             JOIN data_source_property_values value ON value.data_source_id=property.data_source_id
               AND value.membership_id=membership.id AND value.property_id=property.id
             JOIN json_each(property.config_json,'$.options') option
               ON json_extract(option.value,'$.id')=json_extract(value.value_json,'$')
             WHERE page.block_id=?1", [page], |r| Ok(ProjectWorkspaceInboxPageStatus {
                 id:r.get(0)?, label:r.get(1)?,
             }),
        ).optional()?
    } else {
        None
    };
    Ok(ProjectWorkspaceInboxItem {
        snooze: None,
        problem: None,
        handback: None,
        row_kind: if kind == "turn" {
            InboxRowKind::Turn
        } else {
            InboxRowKind::Answer
        },
        turn,
        agent: super::inbox_read::read_assigned_agent(connection, library, page)?,
        page_id: page.into(),
        page_key: crate::database::current_page_key_for_page(connection, library, page)?,
        page_status,
        title,
        title_provisional,
        body,
        body_truncated: false,
        body_editable: false,
        submitted_at: at,
        source: if kind == "answer" {
            ProjectWorkspaceInboxSource::Nodex {
                purpose: NodexEntryPurpose::Answer,
                subject_session_id: None,
                subject_page_id: None,
            }
        } else {
            ProjectWorkspaceInboxSource::User
        },
        reply_to_page_id: if kind == "answer" {
            connection
                .query_row(
                    "SELECT question_page_id FROM inbox_answers WHERE page_id=?1",
                    [page],
                    |r| r.get(0),
                )
                .optional()?
        } else {
            None
        },
        kind: None,
        important: false,
        place: InboxPlace::Inbox,
        moved_to_inbox: false,
        batch: None,
        waiting: false,
        suggest_on_request: false,
        suggestion_state,
        suggestion_error,
        scope,
        location: ProjectWorkspaceInboxLocation::Other,
        proposal: None,
        automation_decision: None,
        revision: 1,
        basis: ProjectWorkspaceInboxPageBasis {
            page_id: page.into(),
            content_hash: "0".repeat(64),
        },
    })
}

/// Every Member's current notifying Page Turns, newest first, claimed by a desktop or not: what the
/// local Host's phone notifications read. A Turn whose episode has moved on is not listed.
pub(super) fn current_turn_notifications(
    connection: &Connection,
    library: &str,
) -> Result<Vec<nodex_core_contracts::inbox::CurrentTurnNotification>, StoreError> {
    let intents = connection
        .prepare(
            "SELECT intent.member_id,intent.page_id,intent.episode \
             FROM page_turn_notification_intents intent \
             JOIN page_turn_episodes episode ON episode.page_id=intent.page_id \
               AND episode.episode=intent.episode \
             JOIN inbox_rows rows ON rows.page_id=intent.page_id AND rows.row_kind='turn' \
             JOIN members member ON member.id=intent.member_id AND member.lifecycle='active' \
             WHERE rows.library_id=?1 AND NOT EXISTS(SELECT 1 FROM inbox_deferrals deferral
               WHERE deferral.page_id=intent.page_id AND deferral.member_id=intent.member_id AND deferral.episode=intent.episode)
             ORDER BY intent.created_at DESC,intent.page_id LIMIT 100",
        )?
        .query_map(params![library], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    intents
        .into_iter()
        .map(|(member_id, page_id, episode)| {
            let entry = item(connection, library, &page_id, "turn", &member_id)?;
            let turn = entry.turn.as_ref();
            let chat = turn.and_then(|turn| turn.active_chat.as_ref());
            Ok(nodex_core_contracts::inbox::CurrentTurnNotification {
                reason: turn.and_then(|turn| turn.turn.reason),
                session_id: chat.map(|chat| chat.session_id.clone()),
                conversation_id: chat.and_then(|chat| {
                    chat.execution_ref
                        .as_ref()
                        .map(|execution| execution.thread_id.clone())
                        .or_else(|| chat.thread_id.clone())
                }),
                title: entry.title,
                body: entry.body.chars().take(512).collect(),
                member_id,
                page_id,
                episode,
            })
        })
        .collect()
}

pub(super) fn notification_intents(
    connection: &Connection,
    library: &str,
    member: &str,
) -> Result<Vec<InboxTurnNotification>, StoreError> {
    Ok(connection.prepare("SELECT intent.member_id,intent.page_id,intent.episode FROM page_turn_notification_intents intent JOIN page_turn_episodes episode ON episode.page_id=intent.page_id AND episode.episode=intent.episode JOIN inbox_rows rows ON rows.page_id=intent.page_id AND rows.row_kind='turn' WHERE rows.library_id=?1 AND intent.member_id=?2 AND intent.claimed_at IS NULL AND NOT EXISTS(SELECT 1 FROM inbox_deferrals deferral WHERE deferral.page_id=intent.page_id AND deferral.member_id=intent.member_id AND deferral.episode=intent.episode) ORDER BY intent.created_at,intent.page_id LIMIT 50")?.query_map(params![library,member],|r|Ok(InboxTurnNotification{member_id:r.get(0)?,page_id:r.get(1)?,episode:r.get(2)?}))?.collect::<rusqlite::Result<Vec<_>>>()?)
}
