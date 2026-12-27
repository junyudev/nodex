use crate::infrastructure::{
    collection_window::{WindowCandidate, assemble, normalize_request},
    cursor::{self, CollectionCursorSubject, CursorDirection, KeysetCoordinate, KeysetValue},
    sqlite::{StoreError, StoreErrorCode},
};
use nodex_core_contracts::{
    BoundModuleContext,
    collection::{CollectionWindow, CollectionWindowAuthority, CollectionWindowRequest},
    workspace::ProjectWorkspaceSessionSideChatSummary,
};
use rusqlite::{Connection, OptionalExtension, params};

use super::{chat_stewardship::visible_draft_sql, session_mutation::validate_id};

/// Capture the whole attachment tree before deleting edges or moving any Session.
/// UNION also terminates safely if a damaged Store contains an attachment cycle.
pub(super) fn attached_session_ids(
    connection: &Connection,
    source_session_id: &str,
) -> Result<Vec<String>, StoreError> {
    let ids = connection
        .prepare(
            "WITH RECURSIVE attached(id) AS (\
           SELECT ?1 UNION SELECT side.session_id FROM project_session_side_chats side \
           JOIN attached ON side.source_session_id = attached.id\
         ) SELECT id FROM attached",
        )?
        .query_map([source_session_id], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(ids)
}

pub(super) fn read_window(
    connection: &Connection,
    library_id: &str,
    commit_head: i64,
    member: &str,
    source_session_id: &str,
    request: &CollectionWindowRequest,
) -> Result<CollectionWindow<ProjectWorkspaceSessionSideChatSummary>, StoreError> {
    validate_id("source_session_id", source_session_id)?;
    let source_visible = visible_draft_sql("session", "?3");
    let project_id: Option<String> = connection
        .query_row(
            &format!(
                "SELECT session.project_id FROM project_sessions session
                 WHERE session.id = ?1 AND {source_visible}
                   AND (session.project_id IS NULL OR EXISTS (
                     SELECT 1 FROM projects project
                     WHERE project.id = session.project_id AND project.library_id = ?2
                   ))"
            ),
            params![source_session_id, library_id, member],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| {
            StoreError::new(
                StoreErrorCode::NotFound,
                "Source Session is unavailable in this Library",
                false,
            )
        })?;
    let normalized = normalize_request(request)?;
    let fingerprint = cursor::query_fingerprint(&(
        "session_side_chats_v2",
        source_session_id,
        &project_id,
        member,
    ))?;
    let subject = CollectionCursorSubject {
        kind: "session_side_chats",
        library_id,
        query_fingerprint: &fingerprint,
    };
    let after = normalized
        .after
        .map(|encoded| cursor::decode(connection, encoded, subject))
        .transpose()?
        .map(|(direction, coordinate)| {
            let [KeysetValue::Text { value }] = coordinate.values.as_slice() else {
                return Err(invalid("Side chat cursor is incompatible"));
            };
            if direction != CursorDirection::Forward {
                return Err(invalid("Side chat cursor is incompatible"));
            }
            Ok((value.clone(), coordinate.stable_id))
        })
        .transpose()?;
    let (after_created, after_id) = after.unzip();
    let child_visible = visible_draft_sql("session", "?6");
    let unread = super::member_attention::unread_sql("session.id", "?6");
    let rows = connection.prepare(&format!(
        "SELECT session.id, session.no_thread_fallback_title, session.created_at, session.updated_at, session.archived, {unread} \
         FROM project_session_side_chats side JOIN project_sessions session ON session.id = side.session_id \
         WHERE side.source_session_id = ?1 AND session.project_id IS ?2 AND {child_visible} \
           AND (?3 IS NULL OR session.created_at < ?3 OR (session.created_at = ?3 AND session.id > ?4)) \
         ORDER BY session.created_at DESC, session.id LIMIT ?5",
    ))?.query_map(params![source_session_id, project_id, after_created, after_id, (normalized.first + 1) as i64, member], |row| {
        Ok(ProjectWorkspaceSessionSideChatSummary {
            session_id: row.get(0)?, display_title: row.get(1)?, created_at: row.get(2)?,
            updated_at: row.get(3)?, archived: row.get(4)?, unread: row.get(5)?,
        })
    })?.collect::<rusqlite::Result<Vec<_>>>()?;
    assemble(
        rows.into_iter().map(|item| WindowCandidate {
            coordinate: KeysetCoordinate {
                values: vec![KeysetValue::Text {
                    value: item.created_at.clone(),
                }],
                stable_id: item.session_id.clone(),
            },
            item,
        }),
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

#[allow(clippy::too_many_arguments)]
pub(super) fn promote(
    connection: &Connection,
    library: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    session_id: &str,
    runtime_id: &str,
    runtime_thread_id: &str,
    request_id: &str,
) -> Result<super::ProjectWorkspaceApplyOutcome, StoreError> {
    use super::mutation::{finish_no_op, project_session_scope};

    validate_id("request_id", request_id)?;
    if let Some(principal) = &context.principal {
        super::host_chat::authorize(
            connection,
            library,
            principal,
            super::HostChatAction::PromoteSideChat {
                session: session_id,
            },
        )?;
    }
    let binding =
        super::agent_runtime_binding::read_binding(connection, context, library, session_id)?
            .filter(|binding| {
                binding.runtime_id == runtime_id && binding.runtime_thread_id == runtime_thread_id
            })
            .ok_or_else(|| invalid("This chat's Agent Runtime execution is unavailable"))?;
    super::decision_run::require_chat(connection, session_id)?;
    let now = super::session_mutation::sqlite_now(connection)?;
    let kind = "promote_side_chat";
    let Some(source_id) = binding.side_chat_source_session_id else {
        return finish_no_op(
            connection,
            context,
            store_epoch,
            operation_id,
            request_hash,
            kind,
            binding.project_id.into_iter().collect(),
            vec![session_id.to_owned()],
            &now,
        );
    };
    connection.execute(
        "DELETE FROM project_session_side_chats WHERE session_id = ?1",
        [session_id],
    )?;
    super::session_lifecycle::finish_lifecycle_mutation(
        connection,
        library,
        context,
        store_epoch,
        operation_id,
        request_hash,
        kind,
        binding.project_id.clone().into_iter().collect(),
        vec![session_id.to_owned(), source_id],
        vec![],
        vec![project_session_scope(binding.project_id.as_deref())],
        binding.project_id.as_deref(),
        &[],
        now,
    )
}

fn invalid(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::InvalidInput, message, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::test_support::{
        self, TestWorkspace, apply, context, request, seeded_workspace,
    };
    use nodex_core_contracts::{
        AdapterKind, CoreErrorCode, ModuleReadRequest, PROJECT_WORKSPACE_CONTRACT_VERSION,
        workspace::{
            ProjectSessionIntent, ProjectWorkspaceIntent, ProjectWorkspaceRead,
            ProjectWorkspaceReadValue,
        },
    };

    fn create(workspace: &TestWorkspace, id: &str, source: Option<&str>) {
        apply(
            &workspace.module,
            &format!("create:{id}"),
            ProjectWorkspaceIntent::CreateAgentRuntimeSession {
                pending_historical_run_id: None,
                agent_selection: None,
                decision_run: None,
                session_id: id.into(),
                project_id: Some("project:default".into()),
                title: format!("Title {id}"),
                initial_page_ids: Vec::new(),
                runtime_id: "runtime".into(),
                runtime_thread_id: format!("thread:{id}"),
                launch_request_id: format!("launch:{id}"),
                side_chat_source_session_id: source.map(str::to_owned),
            },
        );
    }

    fn tree(workspace: &TestWorkspace) {
        create(workspace, "source", None);
        create(workspace, "child", Some("source"));
        create(workspace, "grandchild", Some("child"));
        create(workspace, "sibling", Some("source"));
        create(workspace, "unrelated", None);
    }

    fn delete(id: &str) -> ProjectWorkspaceIntent {
        ProjectWorkspaceIntent::DeleteSession {
            session_id: id.into(),
        }
    }

    fn archive(workspace: &TestWorkspace, id: &str) {
        apply(
            &workspace.module,
            &format!("archive:{id}"),
            ProjectWorkspaceIntent::MutateSession {
                session_id: id.into(),
                intent: ProjectSessionIntent::SetArchived { archived: true },
            },
        );
    }

    fn list_request(source: &str, after: Option<String>, first: u32) -> ProjectWorkspaceRead {
        ProjectWorkspaceRead::SessionSideChats {
            source_session_id: source.into(),
            window: CollectionWindowRequest {
                after,
                first: Some(first),
            },
        }
    }

    fn read(workspace: &TestWorkspace, read: ProjectWorkspaceRead) -> ProjectWorkspaceReadValue {
        // The human-facing read must not inherit the execution binding's Host-only gate.
        let mut caller = context();
        caller.adapter = AdapterKind::LoopbackHttp;
        caller.project_id = None;
        workspace
            .module
            .read(
                &caller,
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read,
                },
            )
            .unwrap()
            .value
    }

    fn list(
        workspace: &TestWorkspace,
        source: &str,
        after: Option<String>,
        first: u32,
    ) -> CollectionWindow<ProjectWorkspaceSessionSideChatSummary> {
        let value = read(workspace, list_request(source, after, first));
        let ProjectWorkspaceReadValue::SessionSideChats { side_chats } = value else {
            panic!("side chats")
        };
        side_chats
    }

    fn counts(workspace: &TestWorkspace) -> (i64, i64, i64) {
        workspace
            .kernel
            .writer()
            .call(|connection| {
                Ok((
                    connection.query_row("SELECT count(*) FROM project_sessions", [], |row| {
                        row.get(0)
                    })?,
                    connection.query_row(
                        "SELECT count(*) FROM project_session_side_chats",
                        [],
                        |row| row.get(0),
                    )?,
                    connection.query_row(
                        "SELECT count(*) FROM nodex_agent_runtime_execution_cleanups",
                        [],
                        |row| row.get(0),
                    )?,
                ))
            })
            .unwrap()
    }

    #[test]
    fn deleting_source_cascades_recursively_with_each_cleanup_and_invalidation() {
        let workspace = seeded_workspace();
        tree(&workspace);
        let outcome = workspace
            .module
            .apply(&context(), request("delete:source", delete("source")))
            .unwrap();
        assert_eq!(counts(&workspace), (1, 0, 4));
        let mut affected = outcome.committed.value.affected_session_ids.clone();
        affected.sort();
        assert_eq!(affected, ["child", "grandchild", "sibling", "source"]);
        let cleanups = test_support::read(
            &workspace.module,
            ProjectWorkspaceRead::AgentRuntimeExecutionCleanupWindow {
                runtime_id: "runtime".into(),
                window: CollectionWindowRequest::default(),
            },
        );
        let ProjectWorkspaceReadValue::AgentRuntimeExecutionCleanupWindow { cleanups } = cleanups
        else {
            panic!("cleanup")
        };
        let mut cleaned = cleanups
            .items
            .iter()
            .map(|item| (item.session_id.clone(), item.runtime_thread_id.clone()))
            .collect::<Vec<_>>();
        cleaned.sort();
        assert_eq!(
            cleaned,
            affected
                .iter()
                .map(|id| (id.clone(), format!("thread:{id}")))
                .collect::<Vec<_>>()
        );
        let nodex_core_contracts::CoreModuleEventPayload::ProjectWorkspace(event) =
            outcome.event.unwrap().payload
        else {
            panic!("workspace event")
        };
        let mut details = event.session_detail_ids;
        details.sort();
        assert_eq!(details, affected);
        let replay = workspace
            .module
            .apply(&context(), request("delete:source", delete("source")))
            .unwrap();
        assert_eq!(replay.committed.commit_seq, outcome.committed.commit_seq);
        assert_eq!(counts(&workspace), (1, 0, 4));
    }

    #[test]
    fn promotion_keeps_the_binding_and_own_children_when_the_source_moves_and_is_deleted() {
        let workspace = seeded_workspace();
        tree(&workspace);
        let binding = || {
            let ProjectWorkspaceReadValue::AgentRuntimeSessionBinding { binding } =
                test_support::read(
                    &workspace.module,
                    ProjectWorkspaceRead::AgentRuntimeSessionBinding {
                        session_id: "child".into(),
                    },
                )
            else {
                panic!("Runtime binding expected")
            };
            binding.unwrap()
        };
        let catalog = || {
            let ProjectWorkspaceReadValue::SessionWindow { sessions, .. } = test_support::read(
                &workspace.module,
                ProjectWorkspaceRead::SessionWindow {
                    provenance: None,
                    archived: false,
                    order: None,
                    projectless_only: None,
                    exclude_drafts: Some(true),
                    lifecycle: Default::default(),
                    chat_list_only: Some(true),
                    project_id: None,
                    query: None,
                    native_only: None,
                    execution_refs: None,
                    session_ids: None,
                    window: CollectionWindowRequest::default(),
                },
            ) else {
                panic!("Session catalog expected")
            };
            sessions
                .items
                .into_iter()
                .map(|item| item.task.session.id)
                .collect::<Vec<_>>()
        };
        let before = binding();
        assert_eq!(
            before.side_chat_source_session_id.as_deref(),
            Some("source")
        );
        assert!(!catalog().contains(&"child".to_owned()));
        let promote = ProjectWorkspaceIntent::PromoteSideChat {
            session_id: "child".into(),
            runtime_id: before.runtime_id.clone(),
            runtime_thread_id: before.runtime_thread_id.clone(),
            request_id: "request:promote".into(),
        };
        let committed = workspace
            .module
            .apply(&context(), request("promote:child", promote.clone()))
            .unwrap();
        assert_eq!(
            committed.committed.value.affected_session_ids,
            ["child", "source"]
        );
        let replay = workspace
            .module
            .apply(&context(), request("promote:child", promote))
            .unwrap();
        assert!(replay.committed.receipt.mutation.duplicate);
        assert_eq!(
            binding(),
            nodex_core_contracts::workspace::ProjectWorkspaceAgentRuntimeSessionBinding {
                side_chat_source_session_id: None,
                ..before
            }
        );
        assert!(catalog().contains(&"child".to_owned()));
        assert!(!catalog().contains(&"grandchild".to_owned()));
        assert_eq!(
            list(&workspace, "source", None, 50).items[0].session_id,
            "sibling"
        );
        apply(
            &workspace.module,
            "move:former-source",
            ProjectWorkspaceIntent::MoveSession {
                session_id: "source".into(),
                project_id: None,
                placement: None,
            },
        );
        assert_eq!(binding().project_id.as_deref(), Some("project:default"));
        archive(&workspace, "source");
        assert!(catalog().contains(&"child".to_owned()));
        apply(&workspace.module, "delete:former-source", delete("source"));
        assert_eq!(counts(&workspace), (3, 1, 2));
        assert_eq!(
            list(&workspace, "child", None, 50).items[0].session_id,
            "grandchild"
        );
        assert!(catalog().contains(&"child".to_owned()));
    }

    #[test]
    fn a_side_chat_reply_seen_in_neither_chat_leads_back_through_its_source() {
        let workspace = seeded_workspace();
        tree(&workspace);
        let attention = |id: &str, seen: bool, source_seen: bool, from_side_chat: bool| {
            workspace
                .module
                .apply(
                    &context(),
                    request(
                        &format!("attention:{id}:{seen}:{source_seen}:{from_side_chat}"),
                        ProjectWorkspaceIntent::MutateSession {
                            session_id: id.into(),
                            intent: ProjectSessionIntent::RecordAttention {
                                seen,
                                asked_at: None,
                                source_seen,
                                from_side_chat,
                            },
                        },
                    ),
                )
                .unwrap()
                .committed
                .value
                .affected_session_ids
        };
        let reply =
            |id: &str, seen: bool, source_seen: bool| attention(id, seen, source_seen, false);
        let unread = |id: &str| {
            let id = id.to_owned();
            workspace
                .kernel
                .writer()
                .call(move |connection| {
                    Ok(connection.query_row(
                        "SELECT EXISTS(SELECT 1 FROM member_session_unread WHERE session_id = ?1)",
                        [id],
                        |row| row.get::<_, bool>(0),
                    )?)
                })
                .unwrap()
        };
        // Every read of a chat agrees on whether its mark only leads to a side chat.
        let marks = |id: &str| {
            let session = ProjectWorkspaceRead::Session {
                session_id: id.into(),
            };
            let ProjectWorkspaceReadValue::Session { session } = read(&workspace, session) else {
                panic!("chat")
            };
            let rows = ProjectWorkspaceRead::TaskRows {
                session_ids: vec![id.into()],
            };
            let ProjectWorkspaceReadValue::TaskRows { rows, .. } = read(&workspace, rows) else {
                panic!("chat row")
            };
            let listed = &rows[0].task.session;
            let marks = (session.unread, session.unread_from_side_chat);
            assert_eq!((listed.unread, listed.unread_from_side_chat), marks);
            marks
        };
        let listed_unread = |id: &str| {
            list(&workspace, "source", None, 50)
                .items
                .into_iter()
                .find(|item| item.session_id == id)
                .unwrap()
                .unread
        };

        // A reply that lands in view reaches nobody.
        assert_eq!(reply("child", true, false), ["child"]);
        assert!(!unread("child") && !unread("source"));
        // With its source chat in view, only the side chat's tab keeps the reply.
        assert_eq!(reply("child", false, true), ["child"]);
        assert!(listed_unread("child") && !unread("source"));
        // Seen in neither chat, the source's row leads back to it.
        let mut affected = reply("sibling", false, false);
        affected.sort();
        assert_eq!(affected, ["sibling", "source"]);
        assert!(listed_unread("sibling") && unread("source"));
        // The mark is only a lead until the source has news itself, which a later lead never hides.
        assert_eq!(marks("source"), (true, true));
        reply("source", false, false);
        assert_eq!(marks("source"), (true, false));
        reply("child", false, false);
        assert_eq!(marks("source"), (true, false));
        // A side chat that asks through its source marks it the same way.
        attention("unrelated", false, false, true);
        assert_eq!(marks("unrelated"), (true, true));
        // A nested side chat reports to its own source, and an archived source stays as it is.
        archive(&workspace, "child");
        assert_eq!(reply("grandchild", false, false), ["grandchild"]);
        assert!(!unread("child"));
    }

    #[test]
    fn deleting_side_chat_keeps_source_and_siblings() {
        let workspace = seeded_workspace();
        tree(&workspace);
        apply(&workspace.module, "delete:child", delete("child"));
        assert_eq!(counts(&workspace), (3, 1, 2));
        assert_eq!(
            list(&workspace, "source", None, 50).items[0].session_id,
            "sibling"
        );
    }

    #[test]
    fn failed_cascade_rolls_back_children_edges_and_cleanup_receipts() {
        let workspace = seeded_workspace();
        tree(&workspace);
        workspace.kernel.writer().call(|connection| {
            connection.execute_batch("CREATE TRIGGER reject_source_delete BEFORE DELETE ON project_sessions WHEN OLD.id='source' BEGIN SELECT RAISE(ABORT, 'injected'); END;")?;
            Ok(())
        }).unwrap();
        assert!(
            workspace
                .module
                .apply(&context(), request("failed-delete", delete("source")))
                .is_err()
        );
        assert_eq!(counts(&workspace), (5, 3, 0));
    }

    #[test]
    fn archiving_source_keeps_children_attached_and_readable() {
        let workspace = seeded_workspace();
        tree(&workspace);
        archive(&workspace, "source");
        assert_eq!(counts(&workspace), (5, 3, 0));
        let children = list(&workspace, "source", None, 50);
        assert_eq!(children.items.len(), 2);
        assert!(children.items.iter().all(|item| !item.archived));
        assert_eq!(
            list(&workspace, "child", None, 50).items[0].session_id,
            "grandchild"
        );
    }

    #[test]
    fn moving_source_moves_entire_tree_and_cannot_detach_a_child() {
        let workspace = seeded_workspace();
        tree(&workspace);
        let moved = workspace
            .module
            .apply(
                &context(),
                request(
                    "move:source",
                    ProjectWorkspaceIntent::MoveSession {
                        session_id: "source".into(),
                        project_id: None,
                        placement: None,
                    },
                ),
            )
            .unwrap();
        assert_eq!(moved.committed.value.affected_session_ids.len(), 4);
        let projects = workspace
            .kernel
            .writer()
            .call(|connection| {
                Ok(connection
                    .prepare("SELECT id, project_id FROM project_sessions ORDER BY id")?
                    .query_map([], |row| {
                        Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?)
            })
            .unwrap();
        assert!(projects.iter().all(|(id, project)| if id == "unrelated" {
            project.as_deref() == Some("project:default")
        } else {
            project.is_none()
        }));
        assert_eq!(list(&workspace, "source", None, 50).items.len(), 2);
        assert_eq!(
            workspace
                .module
                .apply(
                    &context(),
                    request(
                        "detach:child",
                        ProjectWorkspaceIntent::MoveSession {
                            session_id: "child".into(),
                            project_id: Some("project:default".into()),
                            placement: None,
                        }
                    )
                )
                .unwrap_err()
                .code,
            CoreErrorCode::InvalidInput
        );
    }

    #[test]
    fn listing_orders_creation_with_stable_ties_and_paginates_after_deleted_rows() {
        let workspace = seeded_workspace();
        tree(&workspace);
        create(&workspace, "older", Some("source"));
        create(&workspace, "deleted", Some("source"));
        workspace.kernel.writer().call(|connection| {
            connection.execute("UPDATE project_sessions SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = 'older'", [])?;
            connection.execute("UPDATE project_sessions SET created_at = '2021-01-01T00:00:00.000Z' WHERE id IN ('child', 'sibling')", [])?;
            Ok(())
        }).unwrap();
        archive(&workspace, "sibling");
        apply(&workspace.module, "delete:deleted", delete("deleted"));
        let first = list(&workspace, "source", None, 1);
        assert_eq!(first.items[0].session_id, "child");
        assert_eq!(first.items[0].display_title, "Title child");
        assert!(!first.items[0].updated_at.is_empty());
        let cursor = first.next_cursor.unwrap();
        apply(&workspace.module, "delete:first", delete("child"));
        let second = list(&workspace, "source", Some(cursor.clone()), 1);
        assert_eq!(second.items[0].session_id, "sibling");
        assert!(second.items[0].archived);
        let third = list(&workspace, "source", second.next_cursor, 1);
        assert_eq!(third.items[0].session_id, "older");
        assert!(third.next_cursor.is_none());
        assert_eq!(
            workspace
                .module
                .read(
                    &context(),
                    ModuleReadRequest {
                        contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                        read: list_request("unrelated", Some(cursor), 1),
                    }
                )
                .unwrap_err()
                .code,
            CoreErrorCode::InvalidInput
        );
    }

    #[test]
    fn a_member_cannot_read_another_members_draft_or_list_its_side_chats() {
        let workspace = seeded_workspace();
        let opener = test_support::enroll_remote_member(&workspace, "Opener");
        let reader = test_support::enroll_remote_member(&workspace, "Reader");
        workspace
            .module
            .apply(
                &opener,
                request(
                    "draft",
                    ProjectWorkspaceIntent::EnsureDefaultDraftSession {
                        session_id: "draft".into(),
                        project_id: Some("project:default".into()),
                        title: "Private draft".into(),
                    },
                ),
            )
            .unwrap();
        let read = |caller| {
            workspace.module.read(
                caller,
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read: list_request("draft", None, 50),
                },
            )
        };
        assert!(read(&opener).is_ok());
        assert_eq!(read(&reader).unwrap_err().code, CoreErrorCode::NotFound);
        // Reading the draft itself by its ID answers as its lists do.
        for read in [
            ProjectWorkspaceRead::Session {
                session_id: "draft".into(),
            },
            ProjectWorkspaceRead::SessionDetail {
                session_id: "draft".into(),
            },
            ProjectWorkspaceRead::SessionStart {
                session_id: "draft".into(),
            },
        ] {
            let request = |caller| {
                workspace.module.read(
                    caller,
                    ModuleReadRequest {
                        contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                        read: read.clone(),
                    },
                )
            };
            assert!(request(&opener).is_ok(), "{read:?}");
            assert_eq!(
                request(&reader).unwrap_err().code,
                CoreErrorCode::NotFound,
                "{read:?}"
            );
        }
    }

    #[test]
    fn listing_rejects_missing_and_foreign_library_sources_and_filters_project_mismatch() {
        let workspace = seeded_workspace();
        tree(&workspace);
        test_support::create_project(&workspace.module, "create:other-project", "project:other");
        workspace
            .kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE project_sessions SET project_id = 'project:other' WHERE id = 'child'",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        assert_eq!(
            list(&workspace, "source", None, 50)
                .items
                .iter()
                .map(|item| item.session_id.as_str())
                .collect::<Vec<_>>(),
            ["sibling"]
        );
        workspace.kernel.writer().call(|connection| {
            connection.execute("INSERT INTO profiles(id, created_at, updated_at) VALUES ('profile:other', ?1, ?1)", [test_support::NOW])?;
            connection.execute("INSERT INTO libraries(id, profile_id, created_at, updated_at) VALUES ('library:other', 'profile:other', ?1, ?1)", [test_support::NOW])?;
            connection.execute("UPDATE projects SET library_id = 'library:other' WHERE id = 'project:default'", [])?;
            Ok(())
        }).unwrap();
        for source in ["missing", "source"] {
            assert_eq!(
                workspace
                    .module
                    .read(
                        &context(),
                        ModuleReadRequest {
                            contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                            read: list_request(source, None, 50),
                        }
                    )
                    .unwrap_err()
                    .code,
                CoreErrorCode::NotFound
            );
        }
    }
}
