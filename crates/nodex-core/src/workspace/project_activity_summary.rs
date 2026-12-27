use std::collections::BTreeSet;

use nodex_core_contracts::workspace::{
    ProjectWorkspaceActivityCounts, ProjectWorkspaceProjectActivitySummary,
};
use rusqlite::{Connection, Row, params};

use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};

use super::member_attention::{settled_at_sql, unread_sql};
use super::session_activity::NATIVE_THREAD_WAITING_PREDICATE;

const MAX_PROJECT_ACTIVITY_SUMMARY_PROJECTS: usize = 200;

pub(super) fn read_project_activity_summaries(
    connection: &Connection,
    library_id: &str,
    member: &str,
    project_ids: &[String],
) -> Result<
    (
        Vec<ProjectWorkspaceProjectActivitySummary>,
        ProjectWorkspaceActivityCounts,
    ),
    StoreError,
> {
    validate_project_ids(project_ids)?;

    let waiting = NATIVE_THREAD_WAITING_PREDICATE;
    let unread = unread_sql("session.id", "?2");
    let settled = settled_at_sql("session.id", "?2");
    let sql = format!(
        "WITH requested(project_id, ordinal) AS (\
           SELECT NULL, -1 \
           UNION ALL \
           SELECT project.id, selection.key FROM json_each(?3) selection \
           JOIN projects project ON project.id = selection.value AND project.library_id = ?1\
         ) \
         SELECT requested.project_id, \
           COUNT(session.id) AS task_count, \
           COUNT(*) FILTER (WHERE {waiting}) AS waiting_count, \
           COUNT(*) FILTER (WHERE NOT ({waiting}) AND {unread}) AS unread_count, \
           COUNT(*) FILTER (WHERE NOT ({waiting}) AND NOT {unread} \
             AND thread.status_type = 'active') AS active_count \
         FROM requested \
         LEFT JOIN project_sessions session \
           ON session.project_id IS requested.project_id \
           AND session.archived = 0 AND {settled} IS NULL \
         LEFT JOIN project_session_threads link ON link.session_id = session.id \
         LEFT JOIN codex_threads thread ON thread.thread_id = link.thread_id \
         GROUP BY requested.project_id, requested.ordinal \
         ORDER BY requested.ordinal"
    );
    let mut statement = connection.prepare(&sql)?;
    let mut rows = statement.query(params![
        library_id,
        member,
        serde_json::json!(project_ids).to_string()
    ])?;
    let projectless = read_counts(rows.next()?.ok_or(rusqlite::Error::QueryReturnedNoRows)?)?;
    let mut summaries = Vec::with_capacity(project_ids.len());
    while let Some(row) = rows.next()? {
        summaries.push(ProjectWorkspaceProjectActivitySummary {
            project_id: row.get(0)?,
            counts: read_counts(row)?,
        });
    }
    if summaries.len() != project_ids.len() {
        return Err(StoreError::new(
            StoreErrorCode::NotFound,
            "One or more Projects are unavailable in this Library",
            false,
        ));
    }
    Ok((summaries, projectless))
}

fn read_counts(row: &Row<'_>) -> Result<ProjectWorkspaceActivityCounts, StoreError> {
    Ok(ProjectWorkspaceActivityCounts {
        task_count: bounded_count(row.get(1)?)?,
        waiting_count: bounded_count(row.get(2)?)?,
        unread_count: bounded_count(row.get(3)?)?,
        active_count: bounded_count(row.get(4)?)?,
    })
}

fn validate_project_ids(project_ids: &[String]) -> Result<(), StoreError> {
    if project_ids.len() > MAX_PROJECT_ACTIVITY_SUMMARY_PROJECTS {
        return Err(invalid(
            "Project activity summary request exceeds its fixed bound",
        ));
    }
    let mut unique = BTreeSet::new();
    for project_id in project_ids {
        if project_id.trim().is_empty() || project_id.len() > 512 {
            return Err(invalid("project_id is invalid"));
        }
        if !unique.insert(project_id) {
            return Err(invalid(
                "Project activity summary Project IDs must be unique",
            ));
        }
    }
    Ok(())
}

fn bounded_count(value: i64) -> Result<u32, StoreError> {
    u32::try_from(value).map_err(|_| {
        StoreError::new(
            StoreErrorCode::StoreCorrupt,
            "Project activity count exceeds its contract bound",
            false,
        )
    })
}

fn invalid(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::InvalidInput, message, false)
}

#[cfg(test)]
mod tests {
    use nodex_core_contracts::workspace::{
        ProjectWorkspaceActivityCounts, ProjectWorkspaceProjectActivitySummary,
        ProjectWorkspaceRead, ProjectWorkspaceReadValue,
    };
    use nodex_core_contracts::{
        CoreErrorCode, ModuleReadRequest, PROJECT_WORKSPACE_CONTRACT_VERSION,
    };

    use super::MAX_PROJECT_ACTIVITY_SUMMARY_PROJECTS;
    use crate::workspace::test_support::{
        context, create_project, create_session_thread, read, seeded_workspace,
    };

    #[test]
    fn summarizes_complete_project_lanes_with_attention_precedence() {
        let workspace = seeded_workspace();
        create_project(&workspace.module, "create-project-a", "project:a");
        create_project(&workspace.module, "create-project-b", "project:b");
        for index in 0..66 {
            crate::infrastructure::request_execution::with_test_request_budget(|| {
                create_session_thread(
                    &workspace.module,
                    &format!("task-{index}"),
                    &format!("session:{index:03}"),
                    &format!("thread:{index:03}"),
                    Some("project:a"),
                    index,
                );
            });
        }
        workspace
            .kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE codex_threads SET status_type = 'active', \
                       status_active_flags_json = '[\"waitingOnApproval\"]' \
                     WHERE thread_id = 'thread:000'",
                    [],
                )?;
                connection.execute(
                    "INSERT INTO member_session_unread(member_id,session_id) SELECT member_id,'session:000' FROM local_profile_members WHERE library_id='library-1'",
                    [],
                )?;
                connection.execute(
                    "UPDATE codex_threads SET status_type = 'active', \
                       status_active_flags_json = '[]' WHERE thread_id IN ('thread:001', 'thread:002')",
                    [],
                )?;
                connection.execute(
                    "INSERT INTO member_session_unread(member_id,session_id) SELECT member_id,'session:001' FROM local_profile_members WHERE library_id='library-1'",
                    [],
                )?;
                connection.execute(
                    "UPDATE project_sessions SET archived = 1, archived_at = ?1 \
                     WHERE id = 'session:065'",
                    [crate::workspace::test_support::NOW],
                )?;
                connection.execute(
                    "DELETE FROM project_sessions WHERE project_id = 'project:b'",
                    [],
                )?;
                Ok(())
            })
            .expect("seed activity states");

        let ProjectWorkspaceReadValue::ProjectActivitySummaries {
            summaries,
            projectless,
            projection_revision,
        } = read(
            &workspace.module,
            ProjectWorkspaceRead::ProjectActivitySummaries {
                project_ids: vec!["project:b".to_owned(), "project:a".to_owned()],
            },
        )
        else {
            panic!("Project activity summaries");
        };
        assert!(projection_revision > 0);
        assert_eq!(projectless.task_count, 0);
        assert_eq!(
            summaries,
            vec![
                ProjectWorkspaceProjectActivitySummary {
                    project_id: "project:b".to_owned(),
                    counts: ProjectWorkspaceActivityCounts {
                        task_count: 0,
                        waiting_count: 0,
                        unread_count: 0,
                        active_count: 0,
                    },
                },
                ProjectWorkspaceProjectActivitySummary {
                    project_id: "project:a".to_owned(),
                    counts: ProjectWorkspaceActivityCounts {
                        task_count: 65,
                        waiting_count: 1,
                        unread_count: 1,
                        active_count: 1,
                    },
                },
            ]
        );

        let ProjectWorkspaceReadValue::TaskWindow { tasks } = read(
            &workspace.module,
            ProjectWorkspaceRead::TaskWindow {
                project_id: Some("project:a".to_owned()),
                library_scope: None,
                include_archived: Some(false),
                placement_scope: Default::default(),
                lifecycle: Default::default(),
                order: Default::default(),
                query: None,
                window: nodex_core_contracts::collection::CollectionWindowRequest {
                    after: None,
                    first: Some(5),
                },
            },
        ) else {
            panic!("Task window");
        };
        assert_eq!(tasks.items.len(), 5);
        assert_eq!(summaries[1].counts.task_count, 65);
    }

    #[test]
    fn counts_projectless_open_chats_with_the_same_member_attention_precedence() {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        for (name, project) in [
            ("waiting", None),
            ("unread", None),
            ("active", None),
            ("settled", None),
            ("archived", None),
            ("project", Some("project:default")),
        ] {
            create_session_thread(
                module,
                &format!("create-{name}"),
                &format!("session:{name}"),
                &format!("thread:{name}"),
                project,
                100,
            );
        }
        workspace
            .kernel
            .writer()
            .call(|connection| {
                connection.execute_batch(
                    "UPDATE codex_threads SET status_type = 'active', status_active_flags_json = '[]';
                     UPDATE codex_threads SET status_active_flags_json = '[\"waitingOnUserInput\"]'
                       WHERE thread_id = 'thread:waiting';
                     INSERT INTO member_session_unread (member_id, session_id)
                       SELECT member_id, session.id FROM local_profile_members, project_sessions session
                       WHERE session.id IN ('session:waiting', 'session:unread');
                     INSERT INTO member_session_settled (member_id, session_id, settled_at)
                       SELECT member_id, session.id, 100 FROM local_profile_members, project_sessions session
                       WHERE session.id IN ('session:settled', 'session:project');
                     UPDATE project_sessions SET archived = 1, archived_at = 100
                       WHERE id = 'session:archived';",
                )?;
                Ok(())
            })
            .expect("seed projectless activity");

        let ProjectWorkspaceReadValue::ProjectActivitySummaries {
            summaries,
            projectless,
            ..
        } = read(
            module,
            ProjectWorkspaceRead::ProjectActivitySummaries {
                project_ids: vec!["project:default".into()],
            },
        )
        else {
            panic!("Project activity summaries");
        };
        assert_eq!(summaries[0].counts.task_count, 0);
        assert_eq!(
            projectless,
            ProjectWorkspaceActivityCounts {
                task_count: 3,
                waiting_count: 1,
                unread_count: 1,
                active_count: 1,
            }
        );
        let ProjectWorkspaceReadValue::ProjectActivitySummaries {
            summaries,
            projectless: only_projectless,
            ..
        } = read(
            module,
            ProjectWorkspaceRead::ProjectActivitySummaries {
                project_ids: vec![],
            },
        )
        else {
            panic!("Projectless activity summary");
        };
        assert!(summaries.is_empty());
        assert_eq!(only_projectless, projectless);
    }

    #[test]
    fn rejects_unbounded_ambiguous_or_foreign_project_batches() {
        let workspace = seeded_workspace();
        for project_ids in [
            vec!["project:default".to_owned(), "project:default".to_owned()],
            vec![" ".to_owned()],
            (0..=MAX_PROJECT_ACTIVITY_SUMMARY_PROJECTS)
                .map(|index| format!("project:{index}"))
                .collect(),
        ] {
            let error = workspace
                .module
                .read(
                    &context(),
                    ModuleReadRequest {
                        contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                        read: ProjectWorkspaceRead::ProjectActivitySummaries { project_ids },
                    },
                )
                .expect_err("invalid Project activity batch");
            assert_eq!(error.code, CoreErrorCode::InvalidInput);
        }
        let error = workspace
            .module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read: ProjectWorkspaceRead::ProjectActivitySummaries {
                        project_ids: vec!["project:missing".to_owned()],
                    },
                },
            )
            .expect_err("missing Project activity batch");
        assert_eq!(error.code, CoreErrorCode::NotFound);
    }
}
