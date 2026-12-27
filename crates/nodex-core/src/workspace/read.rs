use nodex_core_contracts::AdapterKind;
use nodex_core_contracts::workspace::{
    ChatFolder, PageTurn, ProjectLifecycle, ProjectSource, ProjectWorkspaceBootstrap,
    ProjectWorkspaceBootstrapStatus, ProjectWorkspaceExecutionContext, ProjectWorkspaceProject,
    ProjectWorkspaceRead, ProjectWorkspaceReadValue, ProjectWorkspaceSessionExecutionRef,
    ProjectWorkspaceSessionSummary, ProjectWorkspaceThread,
    ProjectWorkspaceTurnAuthorityResolution,
};
use rusqlite::{Connection, OptionalExtension, params};

use crate::domain::project_appearance::project_appearance_from_storage;
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};

use super::execution;
use super::thread::read_thread;

const MAX_ID_LENGTH: usize = 512;

pub(super) struct ProjectRow {
    pub(super) id: String,
    pub(super) library_id: String,
    pub(super) database_id: Option<String>,
    pub(super) lifecycle: String,
    pub(super) binding_revision: i64,
    pub(super) name: String,
    pub(super) description: String,
    pub(super) appearance_color: String,
    pub(super) appearance_marker_kind: String,
    pub(super) appearance_marker_value: String,
    pub(super) pinned_order: Option<i64>,
    pub(super) created_at: String,
    pub(super) updated_at: String,
    pub(super) default_database_view_id: Option<String>,
}

struct SessionRow {
    id: String,
    project_id: Option<String>,
    fallback_title: String,
    activity_at: i64,
    pinned: i64,
    managed: bool,
    decision_run_kind: Option<nodex_core_contracts::workspace::NodexDecisionRunKind>,
    pinned_order: Option<i64>,
    archived: i64,
    archived_at: Option<String>,
    unread: i64,
    unread_from_side_chat: bool,
    snooze: Option<nodex_core_contracts::workspace::SessionSnooze>,
    woke_at: Option<i64>,
    page_turn: Option<PageTurn>,
    wait: Option<nodex_core_contracts::waits::SessionWait>,
    settled_at: Option<i64>,
    attention_at: i64,
    can_manage: bool,
    can_stop: bool,
    thread_id: Option<String>,
    thread_name: Option<String>,
    thread_preview: Option<String>,
    created_at: String,
    updated_at: String,
    execution_ref: Option<ProjectWorkspaceSessionExecutionRef>,
    folder: Option<ChatFolder>,
}

pub(super) fn read(
    connection: &Connection,
    context: &nodex_core_contracts::BoundModuleContext,
    library_id: &str,
    commit_head: i64,
    request: ProjectWorkspaceRead,
) -> Result<ProjectWorkspaceReadValue, StoreError> {
    let member = crate::infrastructure::actors::requesting_member(connection, context)?;
    match request {
        ProjectWorkspaceRead::InboxRoutingConsent => {
            let value: Option<String> = connection
                .query_row(
                    "SELECT auto_handle FROM member_inbox_preferences WHERE member_id=?1",
                    [&member],
                    |r| r.get(0),
                )
                .optional()?;
            let auto_handle = value
                .map(|json| {
                    serde_json::from_str(&json)
                        .map_err(|_| super::inbox::corrupt("Saved Inbox consent is invalid"))
                })
                .transpose()?
                .unwrap_or_default();
            Ok(ProjectWorkspaceReadValue::InboxRoutingConsent { auto_handle })
        }
        ProjectWorkspaceRead::AutomationAssessments { read } => {
            Ok(ProjectWorkspaceReadValue::AutomationAssessments {
                value: super::automation_assessment::read(connection, context, library_id, read)?,
            })
        }
        ProjectWorkspaceRead::Sources { read } => Ok(ProjectWorkspaceReadValue::Sources {
            value: super::sources::read(connection, library_id, read)?,
        }),
        ProjectWorkspaceRead::Waits { read } => Ok(ProjectWorkspaceReadValue::Waits {
            value: super::waits::read(connection, library_id, read)?,
        }),
        request @ (ProjectWorkspaceRead::HeldSessionWindow { .. }
        | ProjectWorkspaceRead::EffectiveExecutionHold { .. }
        | ProjectWorkspaceRead::ExecutionHolds { .. }) => {
            super::execution_holds::read(connection, library_id, request)
        }
        ProjectWorkspaceRead::PageTurn { page_id } => Ok(ProjectWorkspaceReadValue::PageTurn {
            turn: super::page_turn::read_turns(
                connection,
                library_id,
                std::slice::from_ref(&page_id),
            )?
            .remove(0),
            active_chat: super::page_chat::active_chat(connection, &page_id)?,
        }),
        ProjectWorkspaceRead::PageTurns { page_ids } => Ok(ProjectWorkspaceReadValue::PageTurns {
            turns: super::page_turn::read_turns(connection, library_id, &page_ids)?,
        }),
        ProjectWorkspaceRead::SessionExecutionObserver { session_id } => {
            Ok(ProjectWorkspaceReadValue::SessionExecutionObserver {
                observer: super::page_turn::observer(connection, &session_id)?,
            })
        }
        ProjectWorkspaceRead::SessionExecutionObservers {
            after_session_id,
            limit,
        } => Ok(ProjectWorkspaceReadValue::SessionExecutionObservers {
            observers: super::page_turn::observers(connection, after_session_id.as_deref(), limit)?,
        }),
        request @ (ProjectWorkspaceRead::PageWorkspace { .. }
        | ProjectWorkspaceRead::SessionWorkspace { .. }
        | ProjectWorkspaceRead::SessionWorkPage { .. }
        | ProjectWorkspaceRead::PageWorkspaceWindow { .. }
        | ProjectWorkspaceRead::PageWorkspaceConsumers { .. }) => {
            super::page_workspace::read(connection, library_id, request)
        }
        ProjectWorkspaceRead::PageWorkLaunch { launch_id } => {
            Ok(ProjectWorkspaceReadValue::PageWorkLaunch {
                launch: super::page_work::launch(connection, &launch_id)?,
            })
        }
        ProjectWorkspaceRead::PageWorkOutbox { limit } => {
            Ok(ProjectWorkspaceReadValue::PageWorkOutbox {
                launches: super::page_work::outbox(connection, limit)?,
            })
        }
        ProjectWorkspaceRead::DecisionRun { session_id } => {
            let decision_run = super::decision_run::read(connection, &session_id)?;
            let pending = decision_run.is_some()
                && super::decision_run::pending(connection, library_id, &session_id)?;
            Ok(ProjectWorkspaceReadValue::DecisionRun {
                decision_run,
                pending,
            })
        }
        ProjectWorkspaceRead::DecisionRunReservations => {
            super::inbox::require_host(context)?;
            let (routing, assessment) = super::decision_run::reservations(connection, library_id)?;
            Ok(ProjectWorkspaceReadValue::DecisionRunReservations {
                routing,
                assessment,
            })
        }
        ProjectWorkspaceRead::RetiredDecisionRuns { after_session_id } => {
            super::inbox::require_host(context)?;
            Ok(ProjectWorkspaceReadValue::RetiredDecisionRuns {
                runs: super::decision_run::retired(
                    connection,
                    library_id,
                    after_session_id.as_deref(),
                )?,
            })
        }
        ProjectWorkspaceRead::ManagedChat { session_id } => {
            Ok(ProjectWorkspaceReadValue::ManagedChat {
                managed: super::work_facts::managed_chat(connection, &session_id)?,
            })
        }
        ProjectWorkspaceRead::NextSessionSnooze => {
            let work = connection.query_row(
                "WITH work AS (SELECT member_id,session_id,snoozed_until AS wake_at,snoozed_until,NULL AS delivery_id FROM member_session_snoozes WHERE snoozed_until IS NOT NULL UNION ALL SELECT member_id,session_id,next_attempt_at AS wake_at,snoozed_until,delivery_id FROM member_session_snooze_deliveries) SELECT session.id,work.member_id,work.wake_at,work.snoozed_until,work.delivery_id FROM work JOIN project_sessions session ON session.id=work.session_id JOIN members member ON member.id=work.member_id AND member.library_id=?1 AND member.lifecycle='active' WHERE session.archived=0 AND (session.project_id IS NULL OR EXISTS (SELECT 1 FROM projects owner WHERE owner.id=session.project_id AND owner.library_id=?1)) ORDER BY work.wake_at,session.id,work.member_id,work.delivery_id LIMIT 1",
                [library_id], |row| Ok((row.get::<_,String>(0)?, row.get::<_,String>(1)?, row.get::<_,String>(2)?, row.get::<_,String>(3)?, row.get::<_,Option<String>>(4)?)),
            ).optional()?;
            let Some((id, owed, wake_at, snoozed_until, delivery_id)) = work else {
                return Ok(ProjectWorkspaceReadValue::NextSessionSnooze {
                    session: None,
                    member_id: None,
                    delivery: None,
                    next_wake_at: None,
                });
            };
            // The chat as the snoozed Member reads it, with their own pin and unread state.
            let session = read_session(connection, library_id, &id, &owed, DraftScope::Host)?
                .map(session_summary);
            let delivery = delivery_id.map(|delivery_id| {
                nodex_core_contracts::workspace::ProjectWorkspaceSessionSnoozeDelivery {
                    delivery_id,
                    snoozed_until,
                }
            });
            Ok(ProjectWorkspaceReadValue::NextSessionSnooze {
                session,
                member_id: Some(owed),
                delivery,
                next_wake_at: Some(wake_at),
            })
        }
        ProjectWorkspaceRead::UnreadChatCount => Ok(ProjectWorkspaceReadValue::UnreadChatCount {
            count: super::session_listing::read_unread_chat_count(connection, library_id, &member)?,
        }),
        ProjectWorkspaceRead::InboxChatTargets {
            scope,
            query,
            window,
        } => Ok(ProjectWorkspaceReadValue::InboxChatTargets {
            window: super::inbox_read::read_chat_targets(
                connection,
                library_id,
                &member,
                commit_head,
                &scope,
                &query,
                &window,
            )?,
        }),
        ProjectWorkspaceRead::InboxAutomaticDispatches { limit } => {
            Ok(ProjectWorkspaceReadValue::InboxAutomaticDispatches {
                proposals: super::inbox_read::automatic_dispatches(
                    connection, context, library_id, limit,
                )?,
                turn_advice: super::inbox::turn_advice::due_replies(connection, library_id, limit)?,
            })
        }
        ProjectWorkspaceRead::InboxSuggestionRequest { request_id } => {
            Ok(ProjectWorkspaceReadValue::InboxSuggestionRequest {
                request: super::inbox::reliable::read_request(
                    connection,
                    context,
                    library_id,
                    &request_id,
                )?,
            })
        }
        ProjectWorkspaceRead::InboxSuggestionRequests { limit } => {
            Ok(ProjectWorkspaceReadValue::InboxSuggestionRequests {
                requests: super::inbox::read_requests(connection, context, library_id, limit)?,
            })
        }
        ProjectWorkspaceRead::InboxPendingSuggestionRequestIds { request_ids } => {
            let request_ids = super::inbox::read_pending_request_ids(
                connection,
                context,
                library_id,
                &request_ids,
            )?;
            Ok(ProjectWorkspaceReadValue::InboxPendingSuggestionRequestIds { request_ids })
        }
        ProjectWorkspaceRead::ChatMessageInbound { session_id, run_id } => {
            super::inbox::require_host(context)?;
            Ok(ProjectWorkspaceReadValue::ChatMessageInbound {
                inbound: super::inbox::handback::inbound(connection, &session_id, &run_id)?,
            })
        }
        ProjectWorkspaceRead::NextInboxSnooze => Ok(ProjectWorkspaceReadValue::NextInboxSnooze {
            snoozed_until: super::inbox::snooze::next(connection, context, library_id)?,
        }),
        ProjectWorkspaceRead::InboxSnoozeNotifications { for_push } => {
            Ok(ProjectWorkspaceReadValue::InboxSnoozeNotifications {
                intents: super::inbox::snooze::notifications(
                    connection, context, library_id, for_push,
                )?,
            })
        }
        ProjectWorkspaceRead::InboxTurnNotifications => {
            Ok(ProjectWorkspaceReadValue::InboxTurnNotifications {
                intents: super::inbox_projection::notification_intents(
                    connection,
                    library_id,
                    &crate::infrastructure::actors::requesting_member(connection, context)?,
                )?,
            })
        }
        ProjectWorkspaceRead::CurrentTurnNotifications => {
            super::inbox::require_host(context)?;
            Ok(ProjectWorkspaceReadValue::CurrentTurnNotifications {
                turns: super::inbox_projection::current_turn_notifications(connection, library_id)?,
            })
        }
        ProjectWorkspaceRead::InboxEntry { page_id } => Ok(ProjectWorkspaceReadValue::InboxEntry {
            item: super::inbox_read::read_single_entry(connection, context, library_id, &page_id)?
                .map(Box::new),
        }),
        ProjectWorkspaceRead::InboxSummary { scope } => {
            Ok(ProjectWorkspaceReadValue::InboxSummary {
                summary: super::inbox_read::read_summary(connection, context, library_id, &scope)?,
            })
        }
        ProjectWorkspaceRead::InboxCounts => Ok(ProjectWorkspaceReadValue::InboxCounts {
            counts: super::inbox_read::read_counts(connection, context, library_id)?,
        }),
        ProjectWorkspaceRead::ActivityWindow {
            scope,
            filter,
            window,
        } => Ok(ProjectWorkspaceReadValue::ActivityWindow {
            rows: super::activity::window(
                connection,
                library_id,
                &member,
                commit_head,
                &scope,
                filter,
                &window,
            )?,
        }),
        ProjectWorkspaceRead::AgentInbox {
            provenance,
            read: query,
        } => {
            use nodex_core_contracts::workspace::AgentInboxRead;

            let agent = super::agent_command::inbox_read_caller(
                connection,
                library_id,
                context,
                &provenance,
            )?;
            let request = match query {
                AgentInboxRead::Window {
                    scope,
                    filter,
                    window,
                } => ProjectWorkspaceRead::InboxWindow {
                    scope,
                    filter,
                    window,
                },
                AgentInboxRead::Entry { page_id } => ProjectWorkspaceRead::InboxEntry { page_id },
                AgentInboxRead::DispatchContext { page_ids } => {
                    ProjectWorkspaceRead::InboxDispatchContext { page_ids }
                }
                AgentInboxRead::DecisionReceipt { operation_id } => {
                    let value = super::agent_command::inbox_decision_receipt(
                        connection,
                        &agent,
                        &operation_id,
                    )?;
                    return Ok(ProjectWorkspaceReadValue::InboxDecisionReceipt { value });
                }
            };
            read(connection, &agent, library_id, commit_head, request)
        }
        ProjectWorkspaceRead::InboxWindow {
            scope,
            filter,
            window,
        } => Ok(ProjectWorkspaceReadValue::InboxWindow {
            items: super::inbox_read::read_window(
                connection,
                context,
                library_id,
                commit_head,
                &scope,
                filter,
                &window,
            )?,
        }),
        ProjectWorkspaceRead::SessionFollowUps { session_id } => {
            Ok(ProjectWorkspaceReadValue::SessionFollowUps {
                items: super::inbox_read::read_session_follow_ups(
                    connection,
                    library_id,
                    &member,
                    &session_id,
                )?,
            })
        }
        ProjectWorkspaceRead::InboxPendingSuggestions { limit } => {
            Ok(ProjectWorkspaceReadValue::InboxPendingSuggestions {
                entries: super::inbox_read::read_pending_suggestions(
                    connection, context, library_id, limit,
                )?,
            })
        }
        ProjectWorkspaceRead::InboxDispatchContext { page_ids } => {
            Ok(ProjectWorkspaceReadValue::InboxDispatchContext {
                context: super::inbox_read::read_dispatch_context(
                    connection, context, library_id, &page_ids,
                )?,
            })
        }
        ProjectWorkspaceRead::InboxMessage { page_id } => {
            Ok(ProjectWorkspaceReadValue::InboxMessage {
                item: Box::new(super::inbox_read::read_message(
                    connection, context, library_id, &page_id,
                )?),
            })
        }
        ProjectWorkspaceRead::SessionMemberActions {
            session_id,
            run_ids,
        } => Ok(ProjectWorkspaceReadValue::SessionMemberActions {
            actions: super::host_chat::member_actions(
                connection,
                context,
                library_id,
                &session_id,
                &run_ids,
            )?,
        }),
        ProjectWorkspaceRead::InboxMessageEdit {
            page_id,
            original_body,
            body,
        } => Ok(ProjectWorkspaceReadValue::InboxMessageEdit {
            edit: super::inbox_read::read_message_edit(
                connection,
                context,
                library_id,
                &page_id,
                &original_body,
                &body,
            )?,
        }),
        ProjectWorkspaceRead::InboxDispatchOutbox { limit } => {
            Ok(ProjectWorkspaceReadValue::InboxDispatchOutbox {
                dispatches: super::inbox_read::read_dispatch_outbox(
                    connection, context, library_id, limit,
                )?,
            })
        }
        ProjectWorkspaceRead::AgentRuntimeExecutionCleanupWindow { runtime_id, window } => Ok(
            ProjectWorkspaceReadValue::AgentRuntimeExecutionCleanupWindow {
                cleanups: super::agent_runtime_cleanup::read_window(
                    connection,
                    context,
                    library_id,
                    commit_head,
                    &runtime_id,
                    &window,
                )?,
            },
        ),
        ProjectWorkspaceRead::ThreadReadState {
            identity_key,
            window,
        } => Ok(ProjectWorkspaceReadValue::ThreadReadState {
            entries: super::thread_read_state::read_window(
                connection,
                library_id,
                commit_head,
                &identity_key,
                &window,
            )?,
        }),
        ProjectWorkspaceRead::BuiltinSidebarOrder { lane, window } => {
            let (order_revision, items) = super::sidebar_builtin::read_order(
                connection,
                library_id,
                &member,
                commit_head,
                lane,
                &window,
            )?;
            Ok(ProjectWorkspaceReadValue::BuiltinSidebarOrder {
                order_revision,
                items,
            })
        }
        ProjectWorkspaceRead::ProjectBootstrap => {
            let empty = connection.query_row(
                "SELECT NOT EXISTS(SELECT 1 FROM projects WHERE library_id = ?1) \
                 AND NOT EXISTS(SELECT 1 FROM project_sessions WHERE project_id IS NULL) \
                 AND NOT EXISTS(SELECT 1 FROM pages WHERE library_id = ?1)",
                [library_id],
                |row| row.get::<_, bool>(0),
            )?;
            Ok(ProjectWorkspaceReadValue::ProjectBootstrap {
                bootstrap: ProjectWorkspaceBootstrap {
                    status: if empty {
                        ProjectWorkspaceBootstrapStatus::Empty
                    } else {
                        ProjectWorkspaceBootstrapStatus::Ready
                    },
                },
            })
        }
        ProjectWorkspaceRead::ProjectWindow {
            include_archived,
            window,
        } => Ok(ProjectWorkspaceReadValue::ProjectWindow {
            projects: super::project_window::read_project_window(
                connection,
                library_id,
                commit_head,
                include_archived.unwrap_or(false),
                &window,
            )?,
        }),
        ProjectWorkspaceRead::Project { project_id } => {
            validate_id("project_id", &project_id)?;
            Ok(ProjectWorkspaceReadValue::Project {
                project: read_project(connection, library_id, &project_id)?
                    .ok_or_else(|| not_found("Project is unavailable in this Library"))?,
            })
        }
        ProjectWorkspaceRead::ProjectActivitySummaries { project_ids } => {
            let (summaries, projectless) =
                super::project_activity_summary::read_project_activity_summaries(
                    connection,
                    library_id,
                    &member,
                    &project_ids,
                )?;
            Ok(ProjectWorkspaceReadValue::ProjectActivitySummaries {
                summaries,
                projectless,
                projection_revision: commit_head,
            })
        }
        ProjectWorkspaceRead::SessionSidebarPlacements { session_ids } => {
            Ok(ProjectWorkspaceReadValue::SessionSidebarPlacements {
                placements: super::sidebar_section::read_session_sidebar_placements(
                    connection,
                    library_id,
                    &member,
                    &session_ids,
                )?,
                projection_revision: commit_head,
            })
        }
        ProjectWorkspaceRead::SessionLinkedPageSummaries { session_ids } => {
            Ok(ProjectWorkspaceReadValue::SessionLinkedPageSummaries {
                library_id: library_id.to_owned(),
                summaries: super::page_chat::read_session_linked_page_summaries(
                    connection,
                    library_id,
                    &session_ids,
                )?,
                projection_revision: commit_head,
            })
        }
        ProjectWorkspaceRead::PageChatActivitySummaries { page_ids } => {
            Ok(ProjectWorkspaceReadValue::PageChatActivitySummaries {
                summaries: super::page_chat::read_page_chat_activity_summaries(
                    connection, library_id, &member, &page_ids,
                )?,
                projection_revision: commit_head,
            })
        }
        ProjectWorkspaceRead::PageChatWindow {
            page_id,
            include_archived,
            window,
        } => Ok(ProjectWorkspaceReadValue::PageChatWindow {
            chats: super::page_chat::read_page_chat_window(
                connection,
                library_id,
                &member,
                commit_head,
                &page_id,
                include_archived.unwrap_or(false),
                &window,
            )?,
        }),
        ProjectWorkspaceRead::SessionWindow {
            provenance,
            archived,
            order,
            projectless_only,
            exclude_drafts,
            lifecycle,
            chat_list_only,
            project_id,
            query,
            native_only,
            execution_refs,
            session_ids,
            window,
        } => {
            let member = match provenance.as_deref() {
                Some(provenance) => agent_member(connection, library_id, context, provenance)?,
                None => member,
            };
            let mut sessions = super::session_listing::read_session_window(
                connection,
                library_id,
                &member,
                commit_head,
                super::session_listing::SessionListingFilter {
                    archived,
                    order: order.unwrap_or_default(),
                    projectless_only: projectless_only.unwrap_or(false),
                    exclude_drafts: exclude_drafts.unwrap_or(false),
                    lifecycle: lifecycle.unwrap_or_default(),
                    chat_list_only: chat_list_only.unwrap_or(false),
                    project_id: project_id.as_deref(),
                    query: query.as_deref(),
                    native_only: native_only.unwrap_or(false),
                    execution_refs: execution_refs.as_deref(),
                    session_ids: session_ids.as_deref(),
                },
                &window,
            )?;
            if provenance.is_some() {
                let personal = crate::infrastructure::actors::is_personal(connection, library_id)?;
                for item in &mut sessions.items {
                    item.member_requests = Some(super::host_response::member_requests(
                        connection,
                        library_id,
                        &item.task.session,
                        &member,
                        personal,
                    )?);
                }
            }
            Ok(ProjectWorkspaceReadValue::SessionWindow {
                search_revision: connection.query_row(
                    "SELECT revision FROM session_search_revision WHERE id = 1",
                    [],
                    |row| row.get(0),
                )?,
                sessions,
            })
        }
        ProjectWorkspaceRead::TaskRows { session_ids } => Ok(ProjectWorkspaceReadValue::TaskRows {
            rows: super::task_window::read_task_rows(
                connection,
                library_id,
                &member,
                &session_ids,
            )?,
            projection_revision: commit_head,
        }),
        ProjectWorkspaceRead::TaskWindow {
            project_id,
            library_scope,
            include_archived,
            placement_scope,
            lifecycle,
            order,
            query,
            window,
        } => Ok(ProjectWorkspaceReadValue::TaskWindow {
            tasks: super::task_window::read_task_window(
                connection,
                library_id,
                &member,
                commit_head,
                super::task_window::TaskListing {
                    project_id: project_id.as_deref(),
                    library_scope: library_scope.as_ref(),
                    include_archived: include_archived.unwrap_or(false),
                    placement_scope,
                    lifecycle,
                    order,
                    query: query.as_deref(),
                },
                &window,
            )?,
        }),
        ProjectWorkspaceRead::TaskWindows {
            project_id,
            library_scope,
            lanes,
        } => Ok(ProjectWorkspaceReadValue::TaskWindows {
            lanes: super::task_window::read_task_lanes(
                connection,
                library_id,
                &member,
                commit_head,
                project_id.as_deref(),
                library_scope.as_ref(),
                &lanes,
            )?,
        }),
        ProjectWorkspaceRead::SidebarOverview {
            include_archived,
            pinned_window,
        } => Ok(ProjectWorkspaceReadValue::SidebarOverview {
            pinned_tasks: super::task_window::read_pinned_task_window(
                connection,
                library_id,
                &member,
                commit_head,
                include_archived.unwrap_or(false),
                &pinned_window,
            )?,
        }),
        ProjectWorkspaceRead::SidebarSectionWindow {
            include_deleted,
            window,
        } => Ok(ProjectWorkspaceReadValue::SidebarSectionWindow {
            sections: super::sidebar_section::read_section_window(
                connection,
                library_id,
                &member,
                commit_head,
                include_deleted.unwrap_or(false),
                &window,
            )?,
        }),
        ProjectWorkspaceRead::SidebarSectionItemWindow {
            section_id,
            include_archived,
            window,
        } => Ok(ProjectWorkspaceReadValue::SidebarSectionItemWindow {
            items: super::sidebar_section::read_section_item_window(
                connection,
                library_id,
                &member,
                commit_head,
                &section_id,
                include_archived.unwrap_or(false),
                &window,
            )?,
        }),
        ProjectWorkspaceRead::SidebarSectionPlacement { item } => {
            Ok(ProjectWorkspaceReadValue::SidebarSectionPlacement {
                section_id: super::sidebar_section::read_direct_placement(
                    connection, library_id, &item,
                )?,
            })
        }
        ProjectWorkspaceRead::SidebarSectionHostLinkWindow { host_id, window } => {
            Ok(ProjectWorkspaceReadValue::SidebarSectionHostLinkWindow {
                links: super::sidebar_section::read_host_link_window(
                    connection,
                    library_id,
                    commit_head,
                    &host_id,
                    &window,
                )?,
            })
        }
        ProjectWorkspaceRead::Session { session_id } => {
            validate_id("session_id", &session_id)?;
            let row = read_session(
                connection,
                library_id,
                &session_id,
                &member,
                DraftScope::of(context),
            )?
            .ok_or_else(|| not_found("Project Session is unavailable"))?;
            Ok(ProjectWorkspaceReadValue::Session {
                session: session_summary(row),
            })
        }
        ProjectWorkspaceRead::SessionDetail { session_id } => {
            validate_id("session_id", &session_id)?;
            let row = read_session(
                connection,
                library_id,
                &session_id,
                &member,
                DraftScope::of(context),
            )?
            .ok_or_else(|| not_found("Project Session is unavailable"))?;
            let thread = read_linked_thread(connection, library_id, &row)?;
            // A remote Member sees which Agent runs the chat, never how the host executes it.
            let thread = if context.adapter == AdapterKind::RemoteMember {
                thread.map(|thread| Box::new(thread.without_host_execution()))
            } else {
                thread
            };
            Ok(ProjectWorkspaceReadValue::SessionDetail {
                session: session_summary(row),
                thread,
            })
        }
        ProjectWorkspaceRead::SessionStart { session_id } => {
            validate_id("session_id", &session_id)?;
            read_session(
                connection,
                library_id,
                &session_id,
                &member,
                DraftScope::of(context),
            )?
            .ok_or_else(|| not_found("Project Session is unavailable"))?;
            Ok(ProjectWorkspaceReadValue::SessionStart {
                start: super::inbox::session_start(connection, library_id, &session_id)?,
            })
        }
        ProjectWorkspaceRead::SessionSideChats {
            source_session_id,
            window,
        } => Ok(ProjectWorkspaceReadValue::SessionSideChats {
            side_chats: super::session_side_chats::read_window(
                connection,
                library_id,
                commit_head,
                &member,
                &source_session_id,
                &window,
            )?,
        }),
        ProjectWorkspaceRead::AgentRuntimeSessionBinding { session_id } => {
            Ok(ProjectWorkspaceReadValue::AgentRuntimeSessionBinding {
                binding: super::agent_runtime_binding::read_binding(
                    connection,
                    context,
                    library_id,
                    &session_id,
                )?,
            })
        }
        ProjectWorkspaceRead::AgentRuntimeSessionBindingByExecution {
            runtime_id,
            runtime_thread_id,
        } => Ok(ProjectWorkspaceReadValue::AgentRuntimeSessionBinding {
            binding: super::agent_runtime_binding::read_binding_by_execution(
                connection,
                context,
                library_id,
                &runtime_id,
                &runtime_thread_id,
            )?,
        }),
        ProjectWorkspaceRead::AgentRuntimeSessionIdsByExecution {
            runtime_id,
            runtime_thread_ids,
        } => Ok(
            ProjectWorkspaceReadValue::AgentRuntimeSessionIdsByExecution {
                sessions: super::agent_runtime_binding::read_session_ids_by_execution(
                    connection,
                    context,
                    library_id,
                    &runtime_id,
                    &runtime_thread_ids,
                )?,
            },
        ),
        ProjectWorkspaceRead::AgentRuntimeSessionBindingByThread { runtime_thread_id } => {
            Ok(ProjectWorkspaceReadValue::AgentRuntimeSessionBinding {
                binding: super::agent_runtime_binding::read_binding_by_thread(
                    connection,
                    context,
                    library_id,
                    &runtime_thread_id,
                )?,
            })
        }
        ProjectWorkspaceRead::AgentRuntimeSessionBindingWindow {
            runtime_id,
            scope,
            window,
        } => Ok(
            ProjectWorkspaceReadValue::AgentRuntimeSessionBindingWindow {
                bindings: super::agent_runtime_binding::read_binding_window(
                    connection,
                    context,
                    library_id,
                    commit_head,
                    super::agent_runtime_binding::BindingWindowQuery {
                        runtime_id: &runtime_id,
                        scope: &scope,
                        window: &window,
                    },
                )?,
            },
        ),
        ProjectWorkspaceRead::AgentAuthority { provenance } => {
            super::agent_command::admit_read_caller(connection, library_id, context, &provenance)?;
            let authority = &provenance.authority;
            if let Some(runtime) = &authority.runtime {
                let mut current = authority.clone();
                current.actor_project_id = super::agent_runtime_authority::validate(
                    connection, library_id, authority, runtime,
                )?;
                return Ok(ProjectWorkspaceReadValue::AgentAuthority {
                    resolution: ProjectWorkspaceTurnAuthorityResolution {
                        authority: Some(current),
                        persisted: false,
                        admitted_at_ms: None,
                    },
                });
            }
            Ok(ProjectWorkspaceReadValue::AgentAuthority {
                resolution: execution::resolve_turn_authority(
                    connection,
                    library_id,
                    &authority.thread_id,
                    &authority.turn_id,
                    &authority.root_thread_id,
                    authority.actor_project_id.as_deref(),
                )?,
            })
        }
        ProjectWorkspaceRead::AgentSession {
            provenance,
            session_id,
        } => {
            let member = agent_member(connection, library_id, context, &provenance)?;
            validate_id("session_id", &session_id)?;
            let row = read_session(
                connection,
                library_id,
                &session_id,
                &member,
                DraftScope::Host,
            )?
            .ok_or_else(|| not_found("Project Session is unavailable"))?;
            let thread = read_linked_thread(connection, library_id, &row)?;
            let session = session_summary(row);
            let member_requests = super::host_response::member_requests(
                connection,
                library_id,
                &session,
                &member,
                crate::infrastructure::actors::is_personal(connection, library_id)?,
            )?;
            Ok(ProjectWorkspaceReadValue::AgentSession {
                session,
                member_requests,
                thread,
            })
        }
        ProjectWorkspaceRead::CodexThreadSession {
            thread_id,
            expected_execution_host_id,
        } => {
            validate_id("thread_id", &thread_id)?;
            let thread = read_thread(connection, library_id, &thread_id)?
                .ok_or_else(|| not_found("Conversation is unavailable"))?;
            let session_id = thread
                .session_id
                .as_ref()
                .ok_or_else(|| not_found("Conversation has no Session"))?;
            super::codex_thread_navigation::validate_replayed_session(
                connection,
                library_id,
                &thread_id,
                &expected_execution_host_id,
                std::slice::from_ref(session_id),
            )?;
            let session = read_session(
                connection,
                library_id,
                session_id,
                &member,
                DraftScope::Host,
            )?
            .ok_or_else(|| not_found("Conversation Session is unavailable"))?;
            Ok(ProjectWorkspaceReadValue::CodexThreadSession {
                thread: Box::new(thread),
                session: session_summary(session),
            })
        }
        ProjectWorkspaceRead::Thread { thread_id } => {
            validate_id("thread_id", &thread_id)?;
            Ok(ProjectWorkspaceReadValue::Thread {
                thread: Box::new(
                    read_thread(connection, library_id, &thread_id)?
                        .ok_or_else(|| not_found("Codex Thread is unavailable in this Library"))?,
                ),
            })
        }
        ProjectWorkspaceRead::NativeSessionBindings {
            backend_kind,
            native_home,
            native_session_ids,
        } => Ok(ProjectWorkspaceReadValue::NativeSessionBindings {
            bindings: super::thread::read_native_session_bindings(
                connection,
                library_id,
                backend_kind,
                &native_home,
                &native_session_ids,
            )?,
        }),
        ProjectWorkspaceRead::ThreadBackendSession { thread_id } => {
            validate_id("thread_id", &thread_id)?;
            Ok(ProjectWorkspaceReadValue::ThreadBackendSession {
                session: super::thread::read_thread_backend_session(
                    connection, library_id, &thread_id,
                )?,
            })
        }
        ProjectWorkspaceRead::QueuedMessageState => {
            Ok(ProjectWorkspaceReadValue::QueuedMessageState {
                state: super::queued_message_state::read(connection)?,
            })
        }
        ProjectWorkspaceRead::ChildThreadWindow {
            parent_thread_id,
            include_archived,
            window,
        } => Ok(ProjectWorkspaceReadValue::ChildThreadWindow {
            threads: super::child_thread_window::read_child_thread_window(
                connection,
                library_id,
                commit_head,
                &parent_thread_id,
                include_archived.unwrap_or(false),
                &window,
            )?,
        }),
        ProjectWorkspaceRead::SubagentOverviewWindow {
            universe,
            active_window,
            done_window,
        } => Ok(ProjectWorkspaceReadValue::SubagentOverviewWindow {
            overview: super::subagent_projection::read_overview(
                connection,
                library_id,
                commit_head,
                &universe,
                &active_window,
                &done_window,
            )?,
        }),
        ProjectWorkspaceRead::SubagentOverviewItem {
            universe,
            thread_id,
        } => Ok(ProjectWorkspaceReadValue::SubagentOverviewItem {
            item: super::subagent_projection::read_overview_item(
                connection, library_id, &universe, &thread_id,
            )?
            .map(Box::new),
            projection_revision: commit_head,
        }),
        ProjectWorkspaceRead::ExecutionContext { thread_id } => {
            validate_id("thread_id", &thread_id)?;
            let thread = read_thread(connection, library_id, &thread_id)?
                .ok_or_else(|| not_found("Codex Thread is unavailable in this Library"))?;
            let project = thread
                .project_id
                .as_deref()
                .map(|project_id| {
                    read_project(connection, library_id, project_id)?.ok_or_else(|| {
                        corrupt("Codex Thread Project is unavailable in its Library")
                    })
                })
                .transpose()?;
            Ok(ProjectWorkspaceReadValue::ExecutionContext {
                context: Box::new(ProjectWorkspaceExecutionContext {
                    workspace_state: super::execution::read_thread_workspace_state(
                        connection, &thread_id,
                    )?,
                    thread,
                    project,
                }),
            })
        }
        ProjectWorkspaceRead::TurnAuthority {
            thread_id,
            turn_id,
            root_thread_id,
            actor_project_id,
        } => Ok(ProjectWorkspaceReadValue::TurnAuthority {
            resolution: execution::resolve_turn_authority(
                connection,
                library_id,
                &thread_id,
                &turn_id,
                &root_thread_id,
                actor_project_id.as_deref(),
            )?,
        }),
        ProjectWorkspaceRead::BackgroundProcessWindow { thread_id, window } => {
            Ok(ProjectWorkspaceReadValue::BackgroundProcessWindow {
                processes: execution::read_background_process_window(
                    connection,
                    library_id,
                    commit_head,
                    thread_id.as_deref(),
                    &window,
                )?,
            })
        }
        ProjectWorkspaceRead::ManagedWorktreeWindow { project_id, window } => {
            Ok(ProjectWorkspaceReadValue::ManagedWorktreeWindow {
                worktrees: super::managed_worktree_window::read_managed_worktree_window(
                    connection,
                    library_id,
                    commit_head,
                    project_id.as_deref(),
                    &window,
                )?,
            })
        }
        ProjectWorkspaceRead::ManagedWorktreeLifecycleSnapshot => Ok(
            ProjectWorkspaceReadValue::ManagedWorktreeLifecycleSnapshot {
                snapshot:
                    super::managed_worktree_lifecycle::read_managed_worktree_lifecycle_snapshot(
                        connection,
                        library_id,
                        commit_head,
                    )?,
            },
        ),
    }
}

pub(super) fn read_project(
    connection: &Connection,
    library_id: &str,
    project_id: &str,
) -> Result<Option<ProjectWorkspaceProject>, StoreError> {
    connection
        .query_row(
            "SELECT project.id, project.library_id, project.database_block_id, \
               project.lifecycle, project.binding_revision, project.name, project.description, \
               project.appearance_color, project.appearance_marker_kind, \
               project.appearance_marker_value, pinned.\"order\", project.created, project.updated, \
               default_view.id \
             FROM projects project \
             LEFT JOIN pinned_project_order pinned ON pinned.project_id = project.id \
             LEFT JOIN database_containers container \
               ON container.block_id = project.database_block_id \
             LEFT JOIN database_views default_view \
               ON default_view.id = container.default_view_id \
              AND default_view.lifecycle = 'active' \
             WHERE project.id = ?1 AND project.library_id = ?2",
            params![project_id, library_id],
            project_row,
        )
        .optional()?
        .map(|row| project(connection, row))
        .transpose()
}

pub(super) fn project_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProjectRow> {
    Ok(ProjectRow {
        id: row.get(0)?,
        library_id: row.get(1)?,
        database_id: row.get(2)?,
        lifecycle: row.get(3)?,
        binding_revision: row.get(4)?,
        name: row.get(5)?,
        description: row.get(6)?,
        appearance_color: row.get(7)?,
        appearance_marker_kind: row.get(8)?,
        appearance_marker_value: row.get(9)?,
        pinned_order: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
        default_database_view_id: row.get(13)?,
    })
}

pub(super) fn project(
    connection: &Connection,
    row: ProjectRow,
) -> Result<ProjectWorkspaceProject, StoreError> {
    let database_id = row
        .database_id
        .ok_or_else(|| corrupt("Project has no primary Database binding"))?;
    let lifecycle = match row.lifecycle.as_str() {
        "active" => ProjectLifecycle::Active,
        "inactive" => ProjectLifecycle::Inactive,
        "archived" => ProjectLifecycle::Archived,
        _ => return Err(corrupt("Project lifecycle is invalid")),
    };
    let appearance = project_appearance_from_storage(
        &row.appearance_color,
        &row.appearance_marker_kind,
        &row.appearance_marker_value,
    )
    .map_err(corrupt)?;
    let sources = connection
        .prepare(
            "SELECT root, \"order\" FROM project_sources \
             WHERE project_id = ?1 ORDER BY \"order\", created, root_key",
        )?
        .query_map([&row.id], |source| {
            Ok(ProjectSource::from_identity(source.get(0)?, source.get(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ProjectWorkspaceProject {
        id: row.id,
        library_id: row.library_id,
        database_id,
        default_database_view_id: row.default_database_view_id,
        lifecycle,
        binding_revision: row.binding_revision,
        name: row.name,
        description: row.description,
        appearance,
        primary_workspace_root: sources
            .first()
            .and_then(ProjectSource::local_path)
            .map(str::to_owned),
        sources,
        pinned: row.pinned_order.is_some(),
        pinned_order: row.pinned_order,
        created_at: row.created_at,
        updated_at: row.updated_at,
    })
}

fn read_linked_thread(
    connection: &Connection,
    library_id: &str,
    session: &SessionRow,
) -> Result<Option<Box<ProjectWorkspaceThread>>, StoreError> {
    Ok(session
        .thread_id
        .as_deref()
        .map(|thread_id| read_thread(connection, library_id, thread_id))
        .transpose()?
        .flatten()
        .map(Box::new))
}

fn agent_member(
    connection: &Connection,
    library_id: &str,
    context: &nodex_core_contracts::BoundModuleContext,
    provenance: &nodex_core_contracts::agent::AgentTurnProvenance,
) -> Result<String, StoreError> {
    super::agent_command::admit_read_caller(connection, library_id, context, provenance)?;
    let agent = crate::infrastructure::actors::verified_turn(connection, context, provenance)?;
    crate::infrastructure::actors::requesting_member(connection, &agent)
}

/// Whose default drafts a Session read returns. The host reads every chat; a remote Member reads
/// another Member's default draft as missing, as their own chat lists do.
#[derive(Clone, Copy)]
enum DraftScope {
    Host,
    Opener,
}

impl DraftScope {
    fn of(context: &nodex_core_contracts::BoundModuleContext) -> Self {
        if context.adapter == AdapterKind::RemoteMember {
            Self::Opener
        } else {
            Self::Host
        }
    }
}

fn read_session(
    connection: &Connection,
    library_id: &str,
    session_id: &str,
    member: &str,
    drafts: DraftScope,
) -> Result<Option<SessionRow>, StoreError> {
    let draft_filter = match drafts {
        DraftScope::Host => String::new(),
        DraftScope::Opener => format!(
            " AND {}",
            super::chat_stewardship::visible_draft_sql("session", "?3")
        ),
    };
    connection
        .query_row(
            &format!("SELECT session.id, session.project_id, session.no_thread_fallback_title, \
               session.activity_at, {}, {}, session.archived, \
               session.archived_at, {}, \
               thread.thread_id, thread.thread_name, \
               thread.thread_preview, session.created_at, session.updated_at, \
               execution.runtime_id, execution.runtime_thread_id, {}, \
               EXISTS(SELECT 1 FROM managed_chats managed WHERE managed.session_id = session.id), \
               {}, {}, {}, {}, {}, {}, {}, {}, decision.kind AS decision_run_kind, \
               {} AS unread_from_side_chat \
             FROM project_sessions session \
             LEFT JOIN nodex_decision_runs decision ON decision.session_id = session.id \
             LEFT JOIN project_session_threads link ON link.session_id = session.id \
             LEFT JOIN codex_threads thread ON thread.thread_id = link.thread_id \
             LEFT JOIN project_session_execution_bindings execution ON execution.session_id = session.id \
             WHERE session.id = ?1 \
               AND (session.project_id IS NULL OR EXISTS (\
                 SELECT 1 FROM projects owner \
                 WHERE owner.id = session.project_id AND owner.library_id = ?2\
               )){}",
                super::member_attention::pinned_sql("session.id", "?3"),
                super::member_attention::pinned_order_sql("session.id", "?3"),
                super::member_attention::unread_sql("session.id", "?3"),
                super::member_attention::snooze_sql("session.id", "?3"),
                super::chat_stewardship::may_manage_sql("session.id", "?3"),
                super::chat_stewardship::may_stop_sql(
                    "session.id",
                    &super::chat_stewardship::current_run_sql("session.id"),
                    "?3",
                ),
                super::chat_folder::SUMMARY_COLUMN,
                super::member_attention::settled_at_sql("session.id", "?3"),
                super::member_attention::attention_at_sql("session"),
                super::member_attention::woke_at_sql("session.id", "?3"),
                super::page_turn::chat_turn_column("session.id", "?2", "?3"),
                super::waits::session_wait_column("session.id"),
                super::member_attention::unread_from_side_chat_sql("session.id", "?3"),
                draft_filter,
            ),
            params![session_id, library_id,member],
            session_row,
        )
        .optional()
        .map_err(Into::into)
}

fn session_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SessionRow> {
    Ok(SessionRow {
        id: row.get(0)?,
        project_id: row.get(1)?,
        fallback_title: row.get(2)?,
        activity_at: row.get(3)?,
        pinned: row.get(4)?,
        managed: row.get(17)?,
        decision_run_kind: super::decision_run::read_kind(row, "decision_run_kind")?,
        pinned_order: row.get(5)?,
        archived: row.get(6)?,
        archived_at: row.get(7)?,
        unread: row.get(8)?,
        unread_from_side_chat: row.get("unread_from_side_chat")?,
        snooze: super::member_attention::snooze_from_row(row, 16)?,
        woke_at: row.get(23)?,
        page_turn: super::page_turn::chat_turn_from_row(row)?,
        wait: super::waits::session_wait_from_row(row)?,
        settled_at: row.get(21)?,
        attention_at: row.get(22)?,
        can_manage: row.get(18)?,
        can_stop: row.get(19)?,
        folder: super::chat_folder::decode_summary(row, 20)?,
        thread_id: row.get(9)?,
        thread_name: row.get(10)?,
        thread_preview: row.get(11)?,
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
        execution_ref: row
            .get::<_, Option<String>>(14)?
            .zip(row.get::<_, Option<String>>(15)?)
            .map(
                |(runtime_id, thread_id)| ProjectWorkspaceSessionExecutionRef {
                    runtime_id,
                    thread_id,
                },
            ),
    })
}

fn session_summary(row: SessionRow) -> ProjectWorkspaceSessionSummary {
    let display_title = project_session_display_title(
        row.thread_name.as_deref(),
        row.thread_preview.as_deref(),
        &row.fallback_title,
    );
    ProjectWorkspaceSessionSummary {
        id: row.id,
        project_id: row.project_id,
        no_thread_fallback_title: row.fallback_title,
        display_title,
        activity_at: row.activity_at,
        pinned: row.pinned == 1,
        managed: row.managed,
        pinned_order: row.pinned_order,
        archived: row.archived == 1,
        archived_at: row.archived_at,
        unread: row.unread == 1,
        unread_from_side_chat: row.unread_from_side_chat,
        snooze: row.snooze,
        woke_at: row.woke_at,
        page_turn: row.page_turn,
        settled_at: row.settled_at,
        attention_at: row.attention_at,
        can_manage: row.decision_run_kind.is_none() && row.can_manage,
        can_stop: row.decision_run_kind.is_none() && row.can_stop,
        thread_id: row.thread_id,
        decision_run_kind: row.decision_run_kind,
        execution_ref: row.execution_ref,
        folder: row.folder,
        wait: row.wait,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

pub(super) fn project_session_display_title(
    thread_name: Option<&str>,
    thread_preview: Option<&str>,
    fallback_title: &str,
) -> String {
    [thread_name, thread_preview, Some(fallback_title)]
        .into_iter()
        .flatten()
        .map(str::trim)
        .find(|title| !title.is_empty())
        .unwrap_or("New thread")
        .to_owned()
}

fn validate_id(name: &str, value: &str) -> Result<(), StoreError> {
    if !value.trim().is_empty() && value.len() <= MAX_ID_LENGTH {
        return Ok(());
    }
    Err(StoreError::new(
        StoreErrorCode::InvalidInput,
        format!("{name} must contain 1 to {MAX_ID_LENGTH} bytes"),
        false,
    ))
}

fn not_found(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::NotFound, message, false)
}

fn corrupt(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::StoreCorrupt, message, false)
}

#[cfg(test)]
mod tests {
    use nodex_core_contracts::collection::CollectionWindowRequest;
    use nodex_core_contracts::workspace::{
        ProjectMarker, ProjectMarkerColor, ProjectWorkspaceRead, ProjectWorkspaceReadValue,
    };
    use nodex_core_contracts::{
        AdapterKind, BoundModuleContext, CoreErrorCode, LibraryId, ModuleReadRequest,
        PROJECT_WORKSPACE_CONTRACT_VERSION, ProfileId, ProjectId,
    };
    use nodex_platform::test_support::{TempDir, tempdir};

    use crate::infrastructure::sqlite::with_immediate_transaction;
    use crate::infrastructure::store::SqliteStoreKernel;
    use crate::workspace::ProjectWorkspaceModule;

    const NOW: &str = "2026-07-19T03:30:00.000Z";

    fn context() -> BoundModuleContext {
        BoundModuleContext {
            actor: nodex_core_contracts::Actor::Service {
                kind: nodex_core_contracts::ServiceKind::Maintenance,
            },
            authorizing_member_id: None,
            editor_history_owner: None,
            principal: None,
            agent_attribution: None,
            profile_id: ProfileId("profile-1".to_owned()),
            library_id: LibraryId("library-1".to_owned()),
            project_id: Some(ProjectId("project-1".to_owned())),
            connection_id: "connection:workspace-read".to_owned(),
            adapter: AdapterKind::Test,
        }
    }

    fn seeded_module() -> (TempDir, SqliteStoreKernel, ProjectWorkspaceModule) {
        let directory = tempdir().expect("Profile");
        let home = directory.path().canonicalize().expect("absolute Profile");
        let kernel = SqliteStoreKernel::open_test(&home).expect("fresh store");
        kernel
            .writer()
            .call(|connection| {
                with_immediate_transaction(connection, |transaction| {
                    transaction.execute(
                        "INSERT INTO profiles(id, created_at, updated_at) VALUES ('profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO libraries(id, profile_id, created_at, updated_at) \
                         VALUES ('library-1', 'profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO profiles(id, created_at, updated_at) \
                         VALUES ('profile-foreign', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO libraries(id, profile_id, created_at, updated_at) \
                         VALUES ('library-foreign', 'profile-foreign', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) \
                         VALUES (1, 'epoch-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute_batch(
                        &"INSERT INTO projects( \
                           id, library_id, database_block_id, lifecycle, binding_revision, \
                           name, description, appearance_color, appearance_marker_kind, \
                           appearance_marker_value, created, updated \
                         ) VALUES \
                           ('project-1', 'library-1', 'database-1', 'active', 3, \
                            'Workspace', 'Primary project', 'black', 'emoji', '🚀', \
                            '2026-07-19T03:30:00.000Z', '2026-07-19T03:31:00.000Z'), \
                           ('project-2', 'library-1', 'database-2', 'archived', 2, \
                            'Archived', '', 'black', 'icon', 'folder', \
                            '2026-07-19T03:32:00.000Z', '2026-07-19T03:32:00.000Z'), \
                           ('project-foreign', 'library-foreign', 'database-foreign', 'active', 1, \
                            'Foreign', '', 'black', 'icon', 'folder', \
                            '2026-07-19T03:33:00.000Z', '2026-07-19T03:33:00.000Z'); \
                         INSERT INTO project_order(project_id, \"order\", updated) VALUES \
                           ('project-1', 0, '2026-07-19T03:31:00.000Z'), \
                           ('project-2', 1, '2026-07-19T03:32:00.000Z'); \
                         INSERT INTO pinned_project_order(project_id, \"order\", updated) \
                           VALUES ('project-1', 4, '2026-07-19T03:31:00.000Z'); \
                         INSERT INTO project_sources( \
                           project_id, root, root_key, \"order\", created, updated \
                         ) VALUES \
                           ('project-1', '/workspace/one', '/workspace/one', 0, \
                            '2026-07-19T03:30:00.000Z', '2026-07-19T03:30:00.000Z'), \
                           ('project-1', '/workspace/two', '/workspace/two', 1, \
                            '2026-07-19T03:30:00.000Z', '2026-07-19T03:30:00.000Z'); \
                         INSERT INTO blocks( \
                           id, library_id, type, lifecycle, placement_revision, \
                           metadata_revision, created_at, updated_at \
                         ) VALUES \
                           ('database-1', 'library-1', 'database', 'active', 1, 1, \
                            '2026-07-19T03:30:00.000Z', '2026-07-19T03:30:00.000Z'), \
                           ('database-2', 'library-1', 'database', 'active', 1, 1, \
                            '2026-07-19T03:30:00.000Z', '2026-07-19T03:30:00.000Z'); \
                         INSERT INTO library_block_placements( \
                           block_id, library_id, rank_key, revision, created_at, updated_at \
                         ) VALUES \
                           ('database-1', 'library-1', '3fffffffffffffffffffffffffffffff', 1, \
                            '2026-07-19T03:30:00.000Z', '2026-07-19T03:30:00.000Z'), \
                           ('database-2', 'library-1', '7fffffffffffffffffffffffffffffff', 1, \
                            '2026-07-19T03:30:00.000Z', '2026-07-19T03:30:00.000Z'); \
                         INSERT INTO database_containers( \
                           block_id, library_id, name, lifecycle, created_at, updated_at \
                         ) VALUES \
                           ('database-1', 'library-1', 'Primary DB', 'active', \
                            '2026-07-19T03:30:00.000Z', '2026-07-19T03:30:00.000Z'), \
                           ('database-2', 'library-1', 'Secondary DB', 'active', \
                            '2026-07-19T03:30:00.000Z', '2026-07-19T03:30:00.000Z'); \
                         INSERT INTO data_sources( \
                           id, library_id, home_database_block_id, name, schema_key, \
                           lifecycle, rank_key, created_at, updated_at \
                         ) VALUES \
                           ('source-1', 'library-1', 'database-1', 'Source', 'nodex.database', \
                            'active', 'a', \
                            '2026-07-19T03:30:00.000Z', '2026-07-19T03:30:00.000Z'), \
                           ('source-2', 'library-1', 'database-2', 'Source', 'nodex.database', \
                            'active', 'a', \
                            '2026-07-19T03:30:00.000Z', '2026-07-19T03:30:00.000Z'); \
                         INSERT INTO database_views( \
                           id, database_block_id, data_source_id, name, layout, config_json, \
                           rank_key, lifecycle, created_at, updated_at \
                         ) VALUES \
                           ('view-1', 'database-1', 'source-1', 'Board', 'board', '{}', \
                            'a', 'active', \
                            '2026-07-19T03:30:00.000Z', '2026-07-19T03:30:00.000Z'), \
                           ('view-2', 'database-2', 'source-2', 'Board', 'board', '{}', \
                            'a', 'deleted', \
                            '2026-07-19T03:30:00.000Z', '2026-07-19T03:30:00.000Z'); \
                         UPDATE database_containers SET default_view_id = 'view-1' \
                           WHERE block_id = 'database-1'; \
                         INSERT INTO project_sessions( \
                           id, project_id, no_thread_fallback_title, activity_at, \
                           archived, archived_at, created_at, updated_at \
                         ) VALUES \
                           ('session-project', 'project-1', 'Fallback', 1784431980000, 0, NULL, \
                            '2026-07-19T03:31:00.000Z', '2026-07-19T03:34:00.000Z'), \
                           ('session-archived', 'project-1', 'Archived session', 1784431920000, 1, \
                            '2026-07-19T03:35:00.000Z', \
                            '2026-07-19T03:32:00.000Z', '2026-07-19T03:35:00.000Z'), \
                           ('session-archived-project', 'project-2', 'Archived project', 1784431920000, \
                            0, NULL, \
                            '2026-07-19T03:32:00.000Z', '2026-07-19T03:35:00.000Z'), \
                           ('session-foreign', 'project-foreign', 'Foreign session', 1784431980000, \
                            0, NULL, \
                            '2026-07-19T03:33:00.000Z', '2026-07-19T03:33:00.000Z'), \
                           ('session-projectless', NULL, 'Projectless', 1784431800000, 0, NULL, \
                            '2026-07-19T03:30:00.000Z', '2026-07-19T03:30:00.000Z'); \
                         INSERT INTO member_session_pins SELECT member_id, 'session-project', 0 FROM local_profile_members WHERE library_id='library-1'; \
                         INSERT INTO member_session_unread(member_id,session_id) SELECT member_id, 'session-project' FROM local_profile_members WHERE library_id='library-1'; \
                         INSERT INTO codex_threads( \
                           thread_id, project_id, thread_name, thread_preview, \
                           managed_worktree_path, status_type, status_active_flags_json, archived, \
                           created_at, updated_at, recency_at, linked_at \
                         ) VALUES \
                           ('thread-1', 'project-1', '', 'Thread preview', \
                            '/worktrees/shared', 'idle', '[]', 0, 1, 2, 2, \
                            '2026-07-19T03:33:00.000Z'), \
                           ('thread-2', 'project-1', 'Other', '', \
                            '/worktrees/shared', 'idle', '[]', 0, 1, 2, 2, \
                            '2026-07-19T03:33:00.000Z'), \
                           ('thread-3', 'project-1', 'Third', '', \
                            '/worktrees/zeta', 'idle', '[]', 0, 1, 2, 2, \
                            '2026-07-19T03:33:00.000Z'), \
                           ('thread-foreign', 'project-foreign', 'Foreign', '', \
                            '/worktrees/foreign', 'idle', '[]', 0, 1, 2, 2, \
                            '2026-07-19T03:33:00.000Z'); \
                         INSERT INTO project_session_threads(session_id, thread_id, linked_at) \
                           VALUES ('session-project', 'thread-1', \
                            '2026-07-19T03:33:00.000Z'), \
                           ('session-foreign', 'thread-foreign', \
                            '2026-07-19T03:33:00.000Z');".replace("/workspace", nodex_platform::fixture_path!("/workspace")).replace("/worktrees", nodex_platform::fixture_path!("/worktrees")),
                    )?;
                    crate::database::create_page_key_namespace(
                        transaction,
                        "library-1",
                        "database-1",
                        None,
                        "Workspace",
                        NOW,
                    )?;
                    crate::database::create_page_key_namespace(
                        transaction,
                        "library-1",
                        "database-2",
                        None,
                        "Archived",
                        NOW,
                    )?;
                    Ok(())
                })
            })
            .expect("seed Workspace");
        let module = ProjectWorkspaceModule::new("profile-1", "library-1", &kernel)
            .expect("Workspace module");
        (directory, kernel, module)
    }

    fn read(
        module: &ProjectWorkspaceModule,
        read: ProjectWorkspaceRead,
    ) -> ProjectWorkspaceReadValue {
        module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read,
                },
            )
            .expect("Workspace read")
            .value
    }

    #[test]
    fn reads_coherent_project_task_thread_and_worktree_snapshots() {
        let (_directory, _kernel, module) = seeded_module();
        let ProjectWorkspaceReadValue::ProjectWindow { projects } = read(
            &module,
            ProjectWorkspaceRead::ProjectWindow {
                include_archived: Some(false),
                window: CollectionWindowRequest {
                    after: None,
                    first: Some(50),
                },
            },
        ) else {
            panic!("Project window");
        };
        let projects = projects.items;
        assert_eq!(projects.len(), 1);
        assert_eq!(projects[0].id, "project-1");
        assert_eq!(projects[0].database_id, "database-1");
        assert_eq!(
            projects[0].default_database_view_id.as_deref(),
            Some("view-1")
        );
        assert_eq!(projects[0].binding_revision, 3);
        assert_eq!(projects[0].appearance.color, ProjectMarkerColor::Black);
        assert_eq!(
            projects[0].appearance.marker,
            ProjectMarker::Emoji {
                emoji: "🚀".to_owned(),
            }
        );
        assert_eq!(
            projects[0].primary_workspace_root.as_deref(),
            Some(nodex_platform::fixture_path!("/workspace/one"))
        );
        assert_eq!(projects[0].sources.len(), 2);
        assert!(projects[0].pinned);
        assert_eq!(projects[0].pinned_order, Some(4));
        let ProjectWorkspaceReadValue::TaskWindow { tasks } = read(
            &module,
            ProjectWorkspaceRead::TaskWindow {
                project_id: Some("project-1".to_owned()),
                library_scope: None,
                include_archived: Some(true),
                placement_scope: Default::default(),
                lifecycle: Default::default(),
                order: Default::default(),
                query: None,
                window: CollectionWindowRequest {
                    after: None,
                    first: Some(50),
                },
            },
        ) else {
            panic!("Project task window");
        };
        assert_eq!(tasks.items.len(), 2);
        assert!(tasks.items.iter().any(|task| task.session.archived));
        let linked = tasks
            .items
            .iter()
            .find(|task| task.session.id == "session-project")
            .expect("linked Project task");
        assert_eq!(linked.session.display_title, "Thread preview");
        assert!(linked.session.unread);
        assert_eq!(
            linked
                .thread
                .as_ref()
                .map(|thread| thread.thread_id.as_str()),
            Some("thread-1")
        );

        let ProjectWorkspaceReadValue::TaskWindow { tasks } = read(
            &module,
            ProjectWorkspaceRead::TaskWindow {
                project_id: None,
                library_scope: None,
                include_archived: None,
                placement_scope: Default::default(),
                lifecycle: Default::default(),
                order: Default::default(),
                query: None,
                window: CollectionWindowRequest {
                    after: None,
                    first: Some(50),
                },
            },
        ) else {
            panic!("Projectless task window");
        };
        assert_eq!(tasks.items.len(), 1);
        assert_eq!(tasks.items[0].session.id, "session-projectless");

        let ProjectWorkspaceReadValue::ProjectWindow { projects } = read(
            &module,
            ProjectWorkspaceRead::ProjectWindow {
                include_archived: Some(true),
                window: CollectionWindowRequest {
                    after: None,
                    first: Some(50),
                },
            },
        ) else {
            panic!("all Project window");
        };
        assert_eq!(projects.items.len(), 2);
        assert_eq!(projects.items[1].binding_revision, 2);
        assert_eq!(projects.items[1].default_database_view_id, None);

        let ProjectWorkspaceReadValue::Project { project } = read(
            &module,
            ProjectWorkspaceRead::Project {
                project_id: "project-2".to_owned(),
            },
        ) else {
            panic!("project snapshot");
        };
        assert_eq!(
            project.lifecycle,
            nodex_core_contracts::workspace::ProjectLifecycle::Archived
        );
        assert_eq!(project.default_database_view_id, None);

        let ProjectWorkspaceReadValue::Session { session } = read(
            &module,
            ProjectWorkspaceRead::Session {
                session_id: "session-project".to_owned(),
            },
        ) else {
            panic!("session snapshot");
        };
        assert_eq!(session.display_title, "Thread preview");

        let ProjectWorkspaceReadValue::SessionDetail {
            session: detail,
            thread: Some(linked),
        } = read(
            &module,
            ProjectWorkspaceRead::SessionDetail {
                session_id: "session-project".to_owned(),
            },
        )
        else {
            panic!("session detail with its Thread");
        };
        assert_eq!(detail, session);
        assert_eq!(linked.thread_id, "thread-1");
        assert_eq!(linked.session_id.as_deref(), Some("session-project"));
        let ProjectWorkspaceReadValue::SessionDetail {
            session: projectless,
            thread: None,
        } = read(
            &module,
            ProjectWorkspaceRead::SessionDetail {
                session_id: "session-projectless".to_owned(),
            },
        )
        else {
            panic!("session detail without a Thread");
        };
        assert_eq!(projectless.id, "session-projectless");

        let ProjectWorkspaceReadValue::Thread { thread } = read(
            &module,
            ProjectWorkspaceRead::Thread {
                thread_id: "thread-1".to_owned(),
            },
        ) else {
            panic!("thread snapshot");
        };
        assert_eq!(thread.session_id.as_deref(), Some("session-project"));
        assert_eq!(thread.project_id.as_deref(), Some("project-1"));

        let ProjectWorkspaceReadValue::ManagedWorktreeWindow { worktrees } = read(
            &module,
            ProjectWorkspaceRead::ManagedWorktreeWindow {
                project_id: Some("project-1".to_owned()),
                window: CollectionWindowRequest {
                    after: None,
                    first: Some(50),
                },
            },
        ) else {
            panic!("managed worktrees snapshot");
        };
        assert_eq!(
            worktrees
                .items
                .iter()
                .map(|worktree| worktree.path.as_str())
                .collect::<Vec<_>>(),
            vec![
                nodex_platform::fixture_path!("/worktrees/shared"),
                nodex_platform::fixture_path!("/worktrees/zeta")
            ]
        );

        let foreign_session = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read: ProjectWorkspaceRead::Session {
                        session_id: "session-foreign".to_owned(),
                    },
                },
            )
            .expect_err("foreign Library Session must remain hidden");
        assert_eq!(foreign_session.code, CoreErrorCode::NotFound);
        let foreign_detail = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read: ProjectWorkspaceRead::SessionDetail {
                        session_id: "session-foreign".to_owned(),
                    },
                },
            )
            .expect_err("foreign Library Session detail must remain hidden");
        assert_eq!(foreign_detail.code, CoreErrorCode::NotFound);

        let foreign_thread = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read: ProjectWorkspaceRead::Thread {
                        thread_id: "thread-foreign".to_owned(),
                    },
                },
            )
            .expect_err("foreign Library Thread must remain hidden");
        assert_eq!(foreign_thread.code, CoreErrorCode::NotFound);
    }

    #[test]
    fn remote_members_read_a_chat_and_its_thread_without_host_execution_details() {
        let (_directory, kernel, module) = seeded_module();
        kernel
            .writer()
            .call(|connection| {
                connection.execute_batch(
                    "UPDATE libraries SET space_kind='team' WHERE id='library-1';
                     INSERT INTO members(id, library_id, display_name, lifecycle, role)
                     VALUES ('remote-member', 'library-1', 'Member', 'active', 'member');
                     INSERT INTO member_devices(id, library_id, member_id, label, credential_hash, created_at, last_seen)
                     VALUES ('device', 'library-1', 'remote-member', 'Desktop', 'credential', unixepoch(), unixepoch());
                     INSERT INTO member_sessions(id, device_id, token_hash, created_at, expires_at)
                     VALUES ('remote-session', 'device', 'token', unixepoch(), unixepoch() + 3600);",
                )?;
                Ok(())
            })
            .expect("seed a current remote Member");
        let host = context();
        let context = BoundModuleContext {
            adapter: AdapterKind::RemoteMember,
            principal: Some(nodex_core_contracts::RemotePrincipal {
                space_id: "library-1".into(),
                member_id: "remote-member".into(),
                device_id: "device".into(),
                session_id: "remote-session".into(),
                role: nodex_core_contracts::library::MemberRole::Member,
            }),
            ..host.clone()
        };
        let read_detail = |session_id: &str| {
            module.read(
                &context,
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read: ProjectWorkspaceRead::SessionDetail {
                        session_id: session_id.into(),
                    },
                },
            )
        };

        let ProjectWorkspaceReadValue::SessionDetail {
            session,
            thread: None,
        } = read_detail("session-projectless")
            .expect("remote Member can read a Session without a Thread")
            .value
        else {
            panic!("Session detail without a linked Thread");
        };
        assert_eq!(session.id, "session-projectless");

        let ProjectWorkspaceReadValue::SessionDetail {
            thread: Some(host_view),
            ..
        } = module
            .read(
                &host,
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read: ProjectWorkspaceRead::SessionDetail {
                        session_id: "session-project".into(),
                    },
                },
            )
            .expect("the host reads the linked Thread")
            .value
        else {
            panic!("the host sees the linked Thread");
        };
        assert!(host_view.managed_worktree_path.is_some());
        let ProjectWorkspaceReadValue::SessionDetail {
            thread: Some(member_view),
            ..
        } = read_detail("session-project")
            .expect("remote Member can read a chat with a linked Thread")
            .value
        else {
            panic!("remote Member sees the linked Thread");
        };
        assert_eq!(*member_view, host_view.without_host_execution());
        assert_eq!(member_view.managed_worktree_path, None);
    }

    #[test]
    fn fails_closed_for_adapter_identity() {
        let (_directory, _kernel, module) = seeded_module();
        let mut foreign = context();
        foreign.library_id = LibraryId("library-foreign".to_owned());
        let unauthorized = module
            .read(
                &foreign,
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read: ProjectWorkspaceRead::ProjectWindow {
                        include_archived: Some(false),
                        window: CollectionWindowRequest {
                            after: None,
                            first: Some(50),
                        },
                    },
                },
            )
            .expect_err("reject foreign Adapter identity");
        assert_eq!(unauthorized.code, CoreErrorCode::Unauthorized);
    }
}
