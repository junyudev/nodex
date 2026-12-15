//! Session identity and execution routing remain in Core; native execution belongs to the runtime.

use crate::infrastructure::{
    collection_window::{WindowCandidate, assemble, normalize_request},
    cursor::{self, CollectionCursorSubject, CursorDirection, KeysetCoordinate},
};
use nodex_core_contracts::collection::{
    CollectionWindow, CollectionWindowAuthority, CollectionWindowRequest,
};
use nodex_core_contracts::workspace::{
    NodexDecisionRunInput, ProjectWorkspaceAgentRuntimeSessionBinding,
};
use nodex_core_contracts::{AdapterKind, BoundModuleContext};
use rusqlite::{Connection, OptionalExtension, params};

use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};

use super::ProjectWorkspaceApplyOutcome;
use super::mutation::project_session_scope;
use super::session_lifecycle::{
    finish_lifecycle_mutation, prepare_session, promote_session_with_title, require_project,
};
use super::session_mutation::{require_session, sqlite_now, touch_session, validate_id};

#[allow(clippy::too_many_arguments)]
pub(super) fn create_session(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    session_id: &str,
    project_id: Option<&str>,
    title: &str,
    initial_page_ids: &[String],
    agent_selection: Option<&nodex_core_contracts::library::AgentWorkSelection>,
    runtime_id: &str,
    runtime_thread_id: &str,
    launch_request_id: &str,
    operation_kind: &'static str,
    detached_native_thread_id: Option<&str>,
    side_chat_source_session_id: Option<&str>,
    decision_run: Option<&NodexDecisionRunInput>,
    pending_historical_run_id: Option<&str>,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    if let Some(run_id) = pending_historical_run_id {
        require_host(context)?;
        validate_id("run_id", run_id)?;
        if context.agent_attribution.is_some()
            || project_id.is_none()
            || decision_run.is_some()
            || !initial_page_ids.is_empty()
            || side_chat_source_session_id.is_some()
            || detached_native_thread_id.is_some()
        {
            return Err(StoreError::new(
                StoreErrorCode::InvalidInput,
                "A historical Automation run requires a new Project chat",
                false,
            ));
        }
    }
    if decision_run.is_some() {
        require_host(context)?;
        if context.agent_attribution.is_some() {
            return Err(StoreError::new(
                StoreErrorCode::Unauthorized,
                "Decision runs belong to the Desktop Host",
                false,
            ));
        }
        if project_id.is_some()
            || !initial_page_ids.is_empty()
            || side_chat_source_session_id.is_some()
            || detached_native_thread_id.is_some()
        {
            return Err(StoreError::new(
                StoreErrorCode::InvalidInput,
                "A decision run requires a projectless Session of its own",
                false,
            ));
        }
    }
    // Agent commands prove Turn provenance; remote Members reach this through an exact
    // Core-issued Host launch proof, including a side chat's.
    if !matches!(
        context.adapter,
        AdapterKind::Agent | AdapterKind::RemoteMember
    ) {
        require_host(context)?;
    }
    if let Some(source_id) = side_chat_source_session_id {
        if context.adapter == AdapterKind::Agent {
            require_host(context)?;
        }
        let source = require_session(connection, library_id, source_id)?;
        if super::decision_run::read(connection, source_id)?.is_some()
            || source_id == session_id
            || source.project_id.as_deref() != project_id
            || source.archived
            || !initial_page_ids.is_empty()
        {
            return Err(StoreError::new(
                StoreErrorCode::InvalidInput,
                "Side chat source must be a distinct active Session in the same Project",
                false,
            ));
        }
    }
    validate_id("runtime_id", runtime_id)?;
    validate_id("runtime_thread_id", runtime_thread_id)?;
    validate_id("launch_request_id", launch_request_id)?;
    validate_id("session_id", session_id)?;
    if let Some(run) = decision_run
        && let Some(existing) = super::decision_run::find_session(connection, run)?
    {
        return super::mutation::finish_no_op(
            connection,
            context,
            store_epoch,
            operation_id,
            request_hash,
            operation_kind,
            vec![],
            vec![existing],
            &sqlite_now(connection)?,
        );
    }
    if is_runtime_bound(connection, session_id)? {
        let binding =
            read_binding(connection, context, library_id, session_id)?.ok_or_else(|| {
                StoreError::new(
                    StoreErrorCode::StoreCorrupt,
                    "Session binding vanished",
                    false,
                )
            })?;
        let existing_decision = super::decision_run::read(connection, session_id)?;
        if existing_decision
            .as_ref()
            .map(|run| (run.kind, run.request_id.as_str(), run.generation))
            != decision_run.map(|run| (run.kind, run.request_id.as_str(), run.generation))
            || binding.runtime_id != runtime_id
            || binding.runtime_thread_id != runtime_thread_id
            || binding.launch_request_id != launch_request_id
            || binding.side_chat_source_session_id.as_deref() != side_chat_source_session_id
        {
            return Err(StoreError::new(
                StoreErrorCode::Conflict,
                "Session execution binding is immutable",
                false,
            ));
        }
        let session = require_session(connection, library_id, session_id)?;
        if session.archived {
            return Err(StoreError::new(
                StoreErrorCode::Conflict,
                "Archived Session execution cannot be relaunched",
                false,
            ));
        }
        return super::mutation::finish_no_op(
            connection,
            context,
            store_epoch,
            operation_id,
            request_hash,
            operation_kind,
            project_id.into_iter().map(str::to_owned).collect(),
            vec![session_id.to_owned()],
            &sqlite_now(connection)?,
        );
    }
    let conflicting_binding = connection
        .query_row(
            "SELECT session_id FROM project_session_execution_bindings \
             WHERE runtime_id = ?1 AND (runtime_thread_id = ?2 OR launch_request_id = ?3) LIMIT 1",
            params![runtime_id, runtime_thread_id, launch_request_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    let deleted_execution: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM nodex_agent_runtime_execution_cleanups WHERE runtime_id=?1 AND runtime_thread_id=?2)", params![runtime_id,runtime_thread_id], |row| row.get(0))?;
    if conflicting_binding.is_some() || deleted_execution {
        return Err(StoreError::new(
            StoreErrorCode::Conflict,
            "Agent Runtime Thread or launch identity already belongs to a Session",
            false,
        ));
    }
    let existing = connection
        .query_row(
            "SELECT 1 FROM project_sessions WHERE id = ?1",
            [session_id],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    // Inbox confirmation owns this Session. An interrupted delivery must not recreate it
    // after deletion or attach a fork after the reviewed dispatch has been withdrawn.
    if launch_request_id.starts_with(super::inbox::reliable::FORK_LAUNCH_PREFIX) {
        let confirmed = existing && connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM inbox_handoffs handoff JOIN inbox_proposals proposal USING(proposal_id)
              WHERE handoff.launch_id=?1 AND proposal.dispatch_session_id=?2 AND proposal.state='dispatching'
                AND json_extract(proposal.action_json,'$.type')='fork_chat')",
            params![launch_request_id, session_id],
            |row| row.get::<_, bool>(0),
        )?;
        if !confirmed {
            return Err(StoreError::new(
                StoreErrorCode::Conflict,
                "The Inbox fork is no longer available",
                false,
            ));
        }
    }
    if existing && pending_historical_run_id.is_some() {
        return Err(StoreError::new(
            StoreErrorCode::Conflict,
            "A historical Automation run requires a fresh Session",
            false,
        ));
    }
    if existing && decision_run.is_some() {
        return Err(StoreError::new(
            StoreErrorCode::Conflict,
            "A decision run requires a fresh Session",
            false,
        ));
    }
    let now = if existing {
        let authority = require_session(connection, library_id, session_id)?;
        if authority.project_id.as_deref() != project_id
            || authority.archived
            || authority.thread_id.is_some()
        {
            return Err(StoreError::new(
                StoreErrorCode::Conflict,
                "Only an unstarted Session in the same Project can bind execution",
                false,
            ));
        }
        if is_runtime_bound(connection, session_id)? {
            return Err(StoreError::new(
                StoreErrorCode::Conflict,
                "Session execution binding is immutable",
                false,
            ));
        }
        if let Some(project_id) = project_id {
            require_project(connection, library_id, project_id, true)?;
        }
        super::page_chat::validate_initial_page_ids(connection, library_id, initial_page_ids)?;
        let now = sqlite_now(connection)?;
        if !promote_session_with_title(connection, session_id, title, &now)? {
            touch_session(connection, session_id, &now)?;
        }
        super::page_chat::link_pages(connection, session_id, initial_page_ids, &now)?;
        now
    } else {
        prepare_session(
            connection,
            library_id,
            session_id,
            project_id,
            title,
            initial_page_ids,
            None,
        )?
    };
    if let Some(run_id) = pending_historical_run_id {
        connection.execute(
            "INSERT INTO pending_historical_automation_runs(session_id, run_id) VALUES (?1, ?2)",
            params![session_id, run_id],
        )?;
    }
    if let Some(source_id) = side_chat_source_session_id {
        connection.execute(
            "INSERT INTO project_session_side_chats(session_id, source_session_id) VALUES (?1, ?2)",
            params![session_id, source_id],
        )?;
    }
    connection.execute(
        "INSERT INTO project_session_execution_bindings(\
           session_id, runtime_id, runtime_thread_id, launch_request_id, bound_at\
         ) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            session_id,
            runtime_id,
            runtime_thread_id,
            launch_request_id,
            now
        ],
    )?;
    if let Some(run) = decision_run {
        super::decision_run::insert(connection, session_id, run, &now)?;
    } else if let Some(agent) = agent_selection {
        crate::library::validate_agent_selection(agent)?;
        // The Agent choice is known at admission, before execution is materialized.
        // Retain it in the existing observation owner without inventing Run progress.
        let observation = nodex_core_contracts::workspace::SessionExecutionObservation {
            agent: Some(agent.clone()),
            state: nodex_core_contracts::workspace::SessionExecutionState::Unavailable,
            run_id: None,
            run_started_at: None,
            earlier_run_start: None,
            failure_reason: None,
            last_reply_excerpt: None,
            pending_request_ids: vec![],
            pending_requests: vec![],
            queue: None,
            terminal_status: None,
            person_stopped: false,
            stalled: false,
            progress_fingerprint: None,
            progress_since: 0,
        };
        connection.execute("INSERT INTO session_execution_observations(session_id,revision,observed_json,observed_at) VALUES(?1,1,?2,?3) ON CONFLICT(session_id) DO UPDATE SET observed_json=json_set(session_execution_observations.observed_json,'$.agent',json_extract(excluded.observed_json,'$.agent')),revision=session_execution_observations.revision+1,observed_at=excluded.observed_at WHERE json_extract(session_execution_observations.observed_json,'$.agent') IS NULL",params![session_id,serde_json::to_string(&observation).map_err(|_|StoreError::new(StoreErrorCode::InvalidInput,"Invalid Agent selection",false))?,now])?;
    }
    finish_lifecycle_mutation(
        connection,
        library_id,
        context,
        store_epoch,
        operation_id,
        request_hash,
        operation_kind,
        project_id.into_iter().map(str::to_owned).collect(),
        vec![session_id.to_owned()],
        detached_native_thread_id
            .into_iter()
            .map(str::to_owned)
            .collect(),
        vec![project_session_scope(project_id)],
        project_id,
        initial_page_ids,
        now,
    )
}

/// A failed import never reaches this atomic ownership transition.
#[allow(clippy::too_many_arguments)]
pub(super) fn adopt_native_session(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    session_id: &str,
    project_id: Option<&str>,
    expected_native_thread_id: &str,
    expected_native_host_id: &str,
    runtime_id: &str,
    runtime_thread_id: &str,
    launch_request_id: &str,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    if !matches!(context.adapter, AdapterKind::Agent) {
        require_host(context)?;
    }
    let authority = require_session(connection, library_id, session_id)?;
    if authority.archived
        || authority.project_id.as_deref() != project_id
        || authority.thread_id.as_deref() != Some(expected_native_thread_id)
        || is_runtime_bound(connection, session_id)?
    {
        return Err(StoreError::new(
            StoreErrorCode::Conflict,
            "Native Session binding changed before adoption",
            false,
        ));
    }
    let title: Option<String> = connection.query_row(
        "SELECT COALESCE(thread.thread_name,session.no_thread_fallback_title) FROM codex_threads thread JOIN project_sessions session ON session.id=?1 WHERE thread.thread_id=?2 AND thread.execution_host_id=?3 AND thread.parent_thread_id IS NULL AND thread.archived=0 AND thread.status_type<>'active' AND thread.agent_backend_driver='codex'",
        params![session_id,expected_native_thread_id,expected_native_host_id], |row| row.get(0),
    ).optional()?;
    let title = title.ok_or_else(|| {
        StoreError::new(
            StoreErrorCode::Conflict,
            "Native execution no longer matches its Session",
            false,
        )
    })?;
    let agent_selection = super::page_chat::session_agent_selection(connection, session_id)?;
    connection.execute(
        "DELETE FROM project_session_threads WHERE session_id=?1 AND thread_id=?2",
        params![session_id, expected_native_thread_id],
    )?;
    super::sidebar_pins::clear_thread_projection(connection, expected_native_thread_id)?;
    create_session(
        connection,
        library_id,
        context,
        store_epoch,
        operation_id,
        request_hash,
        session_id,
        project_id,
        &title,
        &[],
        agent_selection.as_ref(),
        runtime_id,
        runtime_thread_id,
        launch_request_id,
        "adopt_native_session_execution",
        Some(expected_native_thread_id),
        None,
        None,
        None,
    )
}

pub(super) fn read_binding(
    connection: &Connection,
    context: &BoundModuleContext,
    library_id: &str,
    session_id: &str,
) -> Result<Option<ProjectWorkspaceAgentRuntimeSessionBinding>, StoreError> {
    require_binding_reader(context)?;
    validate_id("session_id", session_id)?;
    let project_id = connection
        .query_row(
            "SELECT session.project_id FROM project_sessions session \
             WHERE session.id = ?1 AND (session.project_id IS NULL OR EXISTS(\
               SELECT 1 FROM projects project WHERE project.id = session.project_id AND project.library_id = ?2\
             ))",
            params![session_id, library_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .ok_or_else(|| StoreError::new(StoreErrorCode::NotFound, "Session is unavailable in this Library", false))?;
    connection
        .query_row(
            "SELECT runtime_id, runtime_thread_id, launch_request_id, bound_at, (SELECT source_session_id FROM project_session_side_chats WHERE session_id = ?1) \
             FROM project_session_execution_bindings WHERE session_id = ?1",
            [session_id],
            |row| {
                Ok(ProjectWorkspaceAgentRuntimeSessionBinding {
                    session_id: session_id.to_owned(),
                    project_id: project_id.clone(),
                    runtime_id: row.get(0)?,
                    runtime_thread_id: row.get(1)?,
                    launch_request_id: row.get(2)?,
                    bound_at: row.get(3)?,
                    side_chat_source_session_id: row.get(4)?,
                })
            },
        )
        .optional()
        .map_err(Into::into)
}

pub(super) fn require_host(context: &BoundModuleContext) -> Result<(), StoreError> {
    if matches!(
        context.adapter,
        AdapterKind::ElectronHost | AdapterKind::Test
    ) {
        return Ok(());
    }
    Err(StoreError::new(
        StoreErrorCode::Unauthorized,
        "Agent Runtime execution bindings require the Desktop Host",
        false,
    ))
}

// These logical routes are shared Session metadata. Reading them grants neither
// execution ownership nor permission to create, adopt or retire a binding.
fn require_binding_reader(context: &BoundModuleContext) -> Result<(), StoreError> {
    if context.adapter == AdapterKind::RemoteMember
        && context
            .principal
            .as_ref()
            .is_some_and(|principal| principal.space_id == context.library_id.0)
    {
        return Ok(());
    }
    require_host(context)
}

pub(super) fn read_binding_by_execution(
    connection: &Connection,
    context: &BoundModuleContext,
    library_id: &str,
    runtime_id: &str,
    runtime_thread_id: &str,
) -> Result<Option<ProjectWorkspaceAgentRuntimeSessionBinding>, StoreError> {
    require_binding_reader(context)?;
    validate_id("runtime_id", runtime_id)?;
    validate_id("runtime_thread_id", runtime_thread_id)?;
    let session_id = connection.query_row(
        "SELECT session_id FROM project_session_execution_bindings WHERE runtime_id = ?1 AND runtime_thread_id = ?2",
        params![runtime_id, runtime_thread_id],
        |row| row.get::<_, String>(0),
    ).optional()?;
    let Some(session_id) = session_id else {
        return Ok(None);
    };
    read_binding(connection, context, library_id, &session_id)
}

/// Resolves execution roots to the chats they run. A decision run is Nodex's record, not a chat,
/// so its root resolves to no Session here.
pub(super) fn read_session_ids_by_execution(
    connection: &Connection,
    context: &BoundModuleContext,
    library_id: &str,
    runtime_id: &str,
    runtime_thread_ids: &[String],
) -> Result<
    std::collections::BTreeMap<
        String,
        nodex_core_contracts::workspace::ProjectWorkspaceAgentRuntimeRootSession,
    >,
    StoreError,
> {
    require_binding_reader(context)?;
    validate_id("runtime_id", runtime_id)?;
    if runtime_thread_ids.len() > 100 {
        return Err(StoreError::new(
            StoreErrorCode::InvalidInput,
            "Session binding request exceeds its 100-root bound",
            false,
        ));
    }
    for id in runtime_thread_ids {
        validate_id("runtime_thread_id", id)?;
    }
    let requested = serde_json::to_string(runtime_thread_ids).expect("Thread ID serialization");
    connection
        .prepare(
            "SELECT binding.runtime_thread_id, binding.session_id, side.source_session_id
             FROM json_each(?3) AS requested
             CROSS JOIN project_session_execution_bindings binding
               ON binding.runtime_id = ?2 AND binding.runtime_thread_id = requested.value
             JOIN project_sessions session ON session.id = binding.session_id
             LEFT JOIN projects project ON project.id = session.project_id
             LEFT JOIN project_session_side_chats side ON side.session_id = binding.session_id
             WHERE (session.project_id IS NULL OR project.library_id = ?1)
               AND NOT EXISTS (SELECT 1 FROM nodex_decision_runs decision
                 WHERE decision.session_id = binding.session_id)",
        )?
        .query_map(params![library_id, runtime_id, requested], |row| {
            Ok((
                row.get(0)?,
                nodex_core_contracts::workspace::ProjectWorkspaceAgentRuntimeRootSession {
                    session_id: row.get(1)?,
                    side_chat_source_session_id: row.get(2)?,
                },
            ))
        })?
        .collect::<rusqlite::Result<_>>()
        .map_err(Into::into)
}

/// A chat reference names only the execution root Thread; another engine may reuse that
/// identity, so an ambiguous Thread resolves to no Session.
pub(super) fn read_binding_by_thread(
    connection: &Connection,
    context: &BoundModuleContext,
    library_id: &str,
    runtime_thread_id: &str,
) -> Result<Option<ProjectWorkspaceAgentRuntimeSessionBinding>, StoreError> {
    require_host(context)?;
    validate_id("runtime_thread_id", runtime_thread_id)?;
    let mut statement = connection.prepare(
        "SELECT session_id FROM project_session_execution_bindings WHERE runtime_thread_id = ?1 LIMIT 2",
    )?;
    let sessions = statement
        .query_map([runtime_thread_id], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    let [session_id] = sessions.as_slice() else {
        return Ok(None);
    };
    read_binding(connection, context, library_id, session_id)
}

pub(super) fn is_runtime_bound(
    connection: &Connection,
    session_id: &str,
) -> Result<bool, StoreError> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM project_session_execution_bindings WHERE session_id = ?1)",
            [session_id],
            |row| row.get(0),
        )
        .map_err(Into::into)
}

pub(super) struct BindingWindowQuery<'a> {
    pub(super) runtime_id: &'a str,
    pub(super) scope: &'a nodex_core_contracts::workspace::AgentRuntimeBindingScope,
    pub(super) window: &'a CollectionWindowRequest,
}

pub(super) fn read_binding_window(
    connection: &Connection,
    context: &BoundModuleContext,
    library_id: &str,
    commit_head: i64,
    query: BindingWindowQuery<'_>,
) -> Result<CollectionWindow<ProjectWorkspaceAgentRuntimeSessionBinding>, StoreError> {
    let BindingWindowQuery {
        runtime_id,
        scope,
        window,
    } = query;
    require_binding_reader(context)?;
    validate_id("runtime_id", runtime_id)?;
    use nodex_core_contracts::workspace::AgentRuntimeBindingScope;
    let (project_id, scope_kind) = match scope {
        AgentRuntimeBindingScope::All => (None, 2),
        AgentRuntimeBindingScope::Project { project_id } => (project_id.as_deref(), 0),
        AgentRuntimeBindingScope::Temporary => (None, 1),
    };
    if let Some(project_id) = project_id {
        validate_id("project_id", project_id)?;
    }
    let normalized = normalize_request(window)?;
    let fingerprint =
        cursor::query_fingerprint(&("agent_runtime_session_binding_v3", runtime_id, scope))?;
    let subject = CollectionCursorSubject {
        kind: "agent_runtime_session_binding",
        library_id,
        query_fingerprint: &fingerprint,
    };
    let after = normalized
        .after
        .map(|encoded| cursor::decode(connection, encoded, subject))
        .transpose()?
        .map(|(direction, coordinate)| {
            if direction != CursorDirection::Forward || !coordinate.values.is_empty() {
                return Err(StoreError::new(
                    StoreErrorCode::InvalidInput,
                    "Execution binding cursor is incompatible",
                    false,
                ));
            }
            Ok(coordinate.stable_id)
        })
        .transpose()?;
    let rows = connection.prepare(
        "SELECT session.id, session.project_id, binding.runtime_id, binding.runtime_thread_id, binding.launch_request_id, binding.bound_at, (SELECT source_session_id FROM project_session_side_chats WHERE session_id = session.id) \
         FROM project_sessions session JOIN project_session_execution_bindings binding ON binding.session_id = session.id \
         WHERE (?6 = 2 OR (?6 = 0 AND session.project_id IS ?1) OR (?6 = 1 AND EXISTS(SELECT 1 FROM project_session_side_chats side WHERE side.session_id = session.id))) AND binding.runtime_id = ?2 AND session.id > ?3 \
           AND (session.project_id IS NULL OR EXISTS(SELECT 1 FROM projects project WHERE project.id = session.project_id AND project.library_id = ?4)) \
         ORDER BY session.id LIMIT ?5"
    )?.query_map(params![project_id, runtime_id, after.as_deref().unwrap_or(""), library_id, (normalized.first + 1) as i64, scope_kind], |row| Ok(ProjectWorkspaceAgentRuntimeSessionBinding {
        session_id: row.get(0)?, project_id: row.get(1)?, runtime_id: row.get(2)?, runtime_thread_id: row.get(3)?, launch_request_id: row.get(4)?, bound_at: row.get(5)?, side_chat_source_session_id: row.get(6)?,
    }))?.collect::<rusqlite::Result<Vec<_>>>()?;
    assemble(
        rows.into_iter().map(|item| WindowCandidate {
            coordinate: KeysetCoordinate {
                values: Vec::new(),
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

#[cfg(test)]
mod tests {
    use nodex_core_contracts::CoreErrorCode;
    use nodex_core_contracts::workspace::{
        ProjectWorkspaceIntent, ProjectWorkspaceRead, ProjectWorkspaceReadValue,
    };

    use super::super::test_support::{
        apply, context, create_library_page, create_project, read, request, seeded_workspace,
    };
    #[test]
    fn decision_run_roots_resolve_to_no_chat() {
        let workspace = seeded_workspace();
        apply(&workspace.module, "chat", create_intent("session:chat"));
        let mut decision = create_intent("session:decision");
        let ProjectWorkspaceIntent::CreateAgentRuntimeSession {
            project_id,
            decision_run,
            ..
        } = &mut decision
        else {
            unreachable!()
        };
        *project_id = None;
        *decision_run = Some(nodex_core_contracts::workspace::NodexDecisionRunInput {
            kind: nodex_core_contracts::workspace::NodexDecisionRunKind::Routing,
            request_id: "request".into(),
            generation: 1,
        });
        apply(&workspace.module, "decision", decision);
        let ProjectWorkspaceReadValue::AgentRuntimeSessionIdsByExecution { sessions } = read(
            &workspace.module,
            ProjectWorkspaceRead::AgentRuntimeSessionIdsByExecution {
                runtime_id: "runtime:primary".into(),
                runtime_thread_ids: vec![
                    "thread:session:chat".into(),
                    "thread:session:decision".into(),
                ],
            },
        ) else {
            panic!("batched execution binding")
        };
        assert_eq!(
            sessions,
            [(
                "thread:session:chat".into(),
                root_session("session:chat", None)
            )]
            .into()
        );
    }

    fn root_session(
        session_id: &str,
        side_chat_source_session_id: Option<&str>,
    ) -> nodex_core_contracts::workspace::ProjectWorkspaceAgentRuntimeRootSession {
        nodex_core_contracts::workspace::ProjectWorkspaceAgentRuntimeRootSession {
            session_id: session_id.into(),
            side_chat_source_session_id: side_chat_source_session_id.map(Into::into),
        }
    }

    fn create_intent(session_id: &str) -> ProjectWorkspaceIntent {
        ProjectWorkspaceIntent::CreateAgentRuntimeSession {
            pending_historical_run_id: None,
            agent_selection: None,
            decision_run: None,
            side_chat_source_session_id: None,
            session_id: session_id.into(),
            project_id: Some("project:default".into()),
            title: "Task".into(),
            initial_page_ids: Vec::new(),
            runtime_id: "runtime:primary".into(),
            runtime_thread_id: format!("thread:{session_id}"),
            launch_request_id: format!("launch:{session_id}"),
        }
    }

    #[test]
    fn side_chat_binding_stays_readable_but_out_of_discovery_until_discarded() {
        use nodex_core_contracts::collection::CollectionWindowRequest;
        let workspace = seeded_workspace();
        apply(&workspace.module, "source:create", create_intent("source"));
        let mut intent = create_intent("side");
        let ProjectWorkspaceIntent::CreateAgentRuntimeSession {
            side_chat_source_session_id,
            ..
        } = &mut intent
        else {
            unreachable!()
        };
        *side_chat_source_session_id = Some("source".into());
        apply(&workspace.module, "side:create", intent.clone());
        apply(&workspace.module, "side:create", intent);
        let ProjectWorkspaceReadValue::AgentRuntimeSessionBinding {
            binding: Some(binding),
        } = read(
            &workspace.module,
            ProjectWorkspaceRead::AgentRuntimeSessionBinding {
                session_id: "side".into(),
            },
        )
        else {
            panic!("side binding")
        };
        assert_eq!(
            binding.side_chat_source_session_id.as_deref(),
            Some("source")
        );
        // Live activity resolves roots in batches; a side chat's root names its source chat.
        let ProjectWorkspaceReadValue::AgentRuntimeSessionIdsByExecution { sessions: roots } = read(
            &workspace.module,
            ProjectWorkspaceRead::AgentRuntimeSessionIdsByExecution {
                runtime_id: "runtime:primary".into(),
                runtime_thread_ids: vec!["thread:source".into(), "thread:side".into()],
            },
        ) else {
            panic!("batched execution binding")
        };
        assert_eq!(
            roots,
            [
                ("thread:source".into(), root_session("source", None)),
                ("thread:side".into(), root_session("side", Some("source"))),
            ]
            .into()
        );
        let ProjectWorkspaceReadValue::SessionWindow { sessions, .. } = read(
            &workspace.module,
            ProjectWorkspaceRead::SessionWindow {
                provenance: None,
                archived: false,
                order: None,
                projectless_only: None,
                exclude_drafts: None,
                lifecycle: Default::default(),
                chat_list_only: None,
                project_id: None,
                query: None,
                native_only: None,
                execution_refs: None,
                session_ids: None,
                window: CollectionWindowRequest {
                    first: Some(100),
                    after: None,
                },
            },
        ) else {
            panic!("discovery")
        };
        assert!(
            sessions
                .items
                .iter()
                .any(|item| item.task.session.id == "source")
        );
        assert!(
            !sessions
                .items
                .iter()
                .any(|item| item.task.session.id == "side")
        );
        let ProjectWorkspaceReadValue::AgentRuntimeSessionBindingWindow { bindings } = read(
            &workspace.module,
            ProjectWorkspaceRead::AgentRuntimeSessionBindingWindow {
                runtime_id: "runtime:primary".into(),
                scope: nodex_core_contracts::workspace::AgentRuntimeBindingScope::Temporary,
                window: CollectionWindowRequest {
                    first: Some(100),
                    after: None,
                },
            },
        ) else {
            panic!("temporary bindings")
        };
        assert_eq!(
            bindings
                .items
                .iter()
                .map(|item| item.session_id.as_str())
                .collect::<Vec<_>>(),
            vec!["side"]
        );
        apply(
            &workspace.module,
            "side:discard",
            ProjectWorkspaceIntent::DeleteSession {
                session_id: "side".into(),
            },
        );
        let ProjectWorkspaceReadValue::AgentRuntimeSessionBinding { binding: Some(_) } = read(
            &workspace.module,
            ProjectWorkspaceRead::AgentRuntimeSessionBinding {
                session_id: "source".into(),
            },
        ) else {
            panic!("source survives")
        };
        let ProjectWorkspaceReadValue::AgentRuntimeExecutionCleanupWindow { cleanups } = read(
            &workspace.module,
            ProjectWorkspaceRead::AgentRuntimeExecutionCleanupWindow {
                runtime_id: "runtime:primary".into(),
                window: CollectionWindowRequest {
                    first: Some(100),
                    after: None,
                },
            },
        ) else {
            panic!("cleanup")
        };
        assert_eq!(cleanups.items.len(), 1);
        assert_eq!(cleanups.items[0].runtime_thread_id, "thread:side");
    }

    #[test]
    fn generated_titles_replace_only_the_provisional_title() {
        use nodex_core_contracts::workspace::ProjectSessionIntent;
        let workspace = seeded_workspace();
        apply(&workspace.module, "launch:a", create_intent("session:a"));
        apply(&workspace.module, "launch:b", create_intent("session:b"));
        let title = |session: &str| {
            let ProjectWorkspaceReadValue::Session { session } = read(
                &workspace.module,
                ProjectWorkspaceRead::Session {
                    session_id: session.into(),
                },
            ) else {
                panic!("Session")
            };
            session.display_title
        };
        let generated = |session: &str| ProjectWorkspaceIntent::MutateSession {
            session_id: session.into(),
            intent: ProjectSessionIntent::SetFallbackTitle {
                title: "Fix login".into(),
                replaces: Some("Task".into()),
            },
        };
        apply(&workspace.module, "title:a", generated("session:a"));
        assert_eq!(title("session:a"), "Fix login");
        apply(
            &workspace.module,
            "rename:b",
            ProjectWorkspaceIntent::MutateSession {
                session_id: "session:b".into(),
                intent: ProjectSessionIntent::Rename {
                    title: "Mine".into(),
                },
            },
        );
        apply(&workspace.module, "title:b", generated("session:b"));
        assert_eq!(title("session:b"), "Mine");
    }

    #[test]
    fn default_draft_promotion_keeps_links_and_releases_the_default_slot() {
        let workspace = seeded_workspace();
        create_library_page(&workspace, "page:linked", "project:default");
        apply(
            &workspace.module,
            "draft",
            ProjectWorkspaceIntent::EnsureDefaultDraftSession {
                session_id: "session:draft".into(),
                project_id: Some("project:default".into()),
                title: "New thread".into(),
            },
        );
        let mut intent = create_intent("session:draft");
        let ProjectWorkspaceIntent::CreateAgentRuntimeSession {
            initial_page_ids, ..
        } = &mut intent
        else {
            unreachable!()
        };
        initial_page_ids.push("page:linked".into());
        let first = workspace
            .module
            .apply(&context(), request("promote", intent.clone()))
            .unwrap();
        let repeated = workspace
            .module
            .apply(&context(), request("promote", intent))
            .unwrap();
        assert_eq!(first.committed.commit_seq, repeated.committed.commit_seq);
        let state = workspace.kernel.writer().call(|connection| Ok((
            connection.query_row("SELECT is_default_draft FROM project_sessions WHERE id='session:draft'", [], |row| row.get::<_, i64>(0))?,
            connection.query_row("SELECT count(*) FROM project_sessions WHERE is_default_draft=1", [], |row| row.get::<_, i64>(0))?,
            connection.query_row("SELECT count(*) FROM project_sessions", [], |row| row.get::<_, i64>(0))?,
            connection.query_row("SELECT count(*) FROM project_session_pages WHERE session_id='session:draft' AND page_id='page:linked'", [], |row| row.get::<_, i64>(0))?,
            connection.query_row("SELECT count(*) FROM codex_threads", [], |row| row.get::<_, i64>(0))?,
        ))).unwrap();
        // No unrequested draft appears; the next New Chat ensures one.
        assert_eq!(state, (0, 0, 1, 1, 0));
        apply(
            &workspace.module,
            "next-draft",
            ProjectWorkspaceIntent::EnsureDefaultDraftSession {
                session_id: "session:next".into(),
                project_id: Some("project:default".into()),
                title: "New thread".into(),
            },
        );
        let next = workspace
            .kernel
            .writer()
            .call(|connection| {
                Ok(connection.query_row(
                    "SELECT id FROM project_sessions WHERE project_id='project:default' AND is_default_draft=1",
                    [],
                    |row| row.get::<_, String>(0),
                )?)
            })
            .unwrap();
        assert_eq!(next, "session:next");
        let mut replacement = create_intent("session:draft");
        let ProjectWorkspaceIntent::CreateAgentRuntimeSession {
            runtime_thread_id, ..
        } = &mut replacement
        else {
            unreachable!()
        };
        *runtime_thread_id = "replacement-thread".into();
        assert_eq!(
            workspace
                .module
                .apply(&context(), request("rebind", replacement))
                .unwrap_err()
                .code,
            CoreErrorCode::Conflict
        );
    }

    #[test]
    fn claiming_a_default_draft_releases_the_slot_and_renames_until_execution_binds() {
        use nodex_core_contracts::CoreModuleEventPayload;
        use nodex_core_contracts::workspace::ProjectSessionInvalidationScope;

        let workspace = seeded_workspace();
        let ensure = |operation, session: &str| {
            workspace
                .module
                .apply(
                    &context(),
                    request(
                        operation,
                        ProjectWorkspaceIntent::EnsureDefaultDraftSession {
                            session_id: session.into(),
                            project_id: Some("project:default".into()),
                            title: "New chat".into(),
                        },
                    ),
                )
                .unwrap()
                .committed
                .value
                .affected_session_ids
        };
        let claim = |operation, title: &str| {
            workspace
                .module
                .apply(
                    &context(),
                    request(
                        operation,
                        ProjectWorkspaceIntent::ClaimDraftSession {
                            session_id: "session:draft".into(),
                            title: title.into(),
                        },
                    ),
                )
                .unwrap()
        };
        let draft_state = |session_id: &'static str| {
            workspace
                .kernel
                .writer()
                .call(move |connection| {
                    Ok(connection.query_row(
                        "SELECT is_default_draft, no_thread_fallback_title FROM project_sessions WHERE id = ?1",
                        [session_id],
                        |row| Ok((row.get::<_, bool>(0)?, row.get::<_, String>(1)?)),
                    )?)
                })
                .unwrap()
        };

        assert_eq!(ensure("draft", "session:draft"), ["session:draft"]);
        let claimed = claim("claim", "  First message  ");
        assert_eq!(
            draft_state("session:draft"),
            (false, "First message".into())
        );
        let CoreModuleEventPayload::ProjectWorkspace(change) = claimed
            .event
            .expect("draft claim publishes a catalog change")
            .payload
        else {
            panic!("Workspace event");
        };
        assert_eq!(change.session_detail_ids, ["session:draft"]);
        assert_eq!(
            change.session_summary_scopes,
            [ProjectSessionInvalidationScope::Project {
                project_id: "project:default".into(),
            }]
        );
        assert_eq!(ensure("next", "session:next"), ["session:next"]);
        assert_eq!(draft_state("session:next"), (true, "New chat".into()));

        assert!(claim("edit", "Edited message").event.is_some());
        assert_eq!(
            draft_state("session:draft"),
            (false, "Edited message".into())
        );
        assert!(claim("same", " Edited message ").event.is_none());

        apply(&workspace.module, "launch", create_intent("session:draft"));
        assert!(claim("late-claim", "Late message").event.is_none());
        assert_eq!(draft_state("session:draft"), (false, "Task".into()));
    }

    #[test]
    fn rejected_promotion_preserves_original_default_and_project_identity() {
        let workspace = seeded_workspace();
        create_project(&workspace.module, "other-project", "project:other");
        apply(
            &workspace.module,
            "draft",
            ProjectWorkspaceIntent::EnsureDefaultDraftSession {
                session_id: "session:draft".into(),
                project_id: Some("project:default".into()),
                title: "New thread".into(),
            },
        );
        let mut foreign = create_intent("session:draft");
        let ProjectWorkspaceIntent::CreateAgentRuntimeSession { project_id, .. } = &mut foreign
        else {
            unreachable!()
        };
        *project_id = Some("project:other".into());
        assert_eq!(
            workspace
                .module
                .apply(&context(), request("foreign", foreign))
                .unwrap_err()
                .code,
            CoreErrorCode::Conflict
        );
        workspace.kernel.writer().call(|connection| {
            connection.execute_batch("CREATE TRIGGER injected_promotion_failure BEFORE INSERT ON project_session_execution_bindings WHEN NEW.session_id='session:draft' BEGIN SELECT RAISE(ABORT, 'injected'); END;")?;
            Ok(())
        }).unwrap();
        assert!(
            workspace
                .module
                .apply(
                    &context(),
                    request("failed", create_intent("session:draft"))
                )
                .is_err()
        );
        let state = workspace
            .kernel
            .writer()
            .call(|connection| {
                Ok((
                    connection.query_row(
                        "SELECT is_default_draft FROM project_sessions WHERE id='session:draft'",
                        [],
                        |row| row.get::<_, i64>(0),
                    )?,
                    connection.query_row(
                        "SELECT count(*) FROM project_session_execution_bindings",
                        [],
                        |row| row.get::<_, i64>(0),
                    )?,
                ))
            })
            .unwrap();
        assert_eq!(state, (1, 0));
    }

    #[test]
    fn session_creation_commits_links_and_launch_identity_once_without_execution_projections() {
        let workspace = seeded_workspace();
        create_library_page(&workspace, "page:context", "project:default");
        let mut intent = create_intent("session:task");
        let ProjectWorkspaceIntent::CreateAgentRuntimeSession {
            initial_page_ids, ..
        } = &mut intent
        else {
            unreachable!()
        };
        initial_page_ids.push("page:context".into());
        let first = workspace
            .module
            .apply(&context(), request("create-runtime", intent.clone()))
            .unwrap();
        let duplicate = workspace
            .module
            .apply(&context(), request("create-runtime", intent.clone()))
            .unwrap();
        assert!(!first.committed.receipt.mutation.duplicate);
        assert!(duplicate.committed.receipt.mutation.duplicate);
        let ProjectWorkspaceReadValue::AgentRuntimeSessionBinding {
            binding: Some(by_thread),
        } = read(
            &workspace.module,
            ProjectWorkspaceRead::AgentRuntimeSessionBindingByThread {
                runtime_thread_id: "thread:session:task".into(),
            },
        )
        else {
            panic!("a chat reference resolves to its Session")
        };
        assert_eq!(by_thread.session_id, "session:task");
        assert_eq!(first.committed.commit_seq, duplicate.committed.commit_seq);
        assert!(duplicate.event.is_none());
        let ProjectWorkspaceReadValue::AgentRuntimeSessionBinding {
            binding: Some(binding),
        } = read(
            &workspace.module,
            ProjectWorkspaceRead::AgentRuntimeSessionBinding {
                session_id: "session:task".into(),
            },
        )
        else {
            panic!("runtime binding")
        };
        assert_eq!(binding.runtime_id, "runtime:primary");
        assert_eq!(binding.runtime_thread_id, "thread:session:task");
        assert_eq!(binding.project_id.as_deref(), Some("project:default"));
        let ProjectWorkspaceReadValue::Session { session } = read(
            &workspace.module,
            ProjectWorkspaceRead::Session {
                session_id: binding.session_id.clone(),
            },
        ) else {
            panic!("Session summary");
        };
        let execution = session.execution_ref.expect("explicit runtime execution");
        assert_eq!(execution.runtime_id, binding.runtime_id);
        assert_eq!(execution.thread_id, binding.runtime_thread_id);
        assert!(session.thread_id.is_none());
        let ProjectWorkspaceReadValue::TaskWindow { tasks } = read(
            &workspace.module,
            ProjectWorkspaceRead::TaskWindow {
                project_id: binding.project_id.clone(),
                library_scope: None,
                include_archived: Some(false),
                placement_scope: Default::default(),
                lifecycle: Default::default(),
                order: Default::default(),
                query: None,
                window: nodex_core_contracts::collection::CollectionWindowRequest {
                    first: Some(10),
                    after: None,
                },
            },
        ) else {
            panic!("Task window");
        };
        let task = tasks
            .items
            .iter()
            .find(|task| task.session.id == binding.session_id)
            .expect("bound task");
        assert_eq!(task.session.execution_ref.as_ref(), Some(&execution));
        assert!(task.thread.is_none());
        let counts = workspace.kernel.writer().call(|connection| {
            Ok((
                connection.query_row("SELECT count(*) FROM project_session_pages WHERE session_id='session:task' AND page_id='page:context'", [], |row| row.get::<_, i64>(0))?,
                connection.query_row("SELECT count(*) FROM codex_threads", [], |row| row.get::<_, i64>(0))?,
            ))
        }).unwrap();
        assert_eq!(counts, (1, 0));
        let ProjectWorkspaceIntent::CreateAgentRuntimeSession { title, .. } = &mut intent else {
            unreachable!()
        };
        *title = "Changed request".into();
        assert_eq!(
            workspace
                .module
                .apply(&context(), request("create-runtime", intent))
                .unwrap_err()
                .code,
            CoreErrorCode::IdempotencyKeyReused
        );
    }

    #[test]
    fn missing_pages_and_failed_binding_insert_roll_back_the_whole_session() {
        let workspace = seeded_workspace();
        create_project(&workspace.module, "other-project", "project:other");
        create_library_page(&workspace, "page:private", "project:other");
        let mut denied_intent = create_intent("session:denied");
        let ProjectWorkspaceIntent::CreateAgentRuntimeSession {
            initial_page_ids, ..
        } = &mut denied_intent
        else {
            unreachable!()
        };
        initial_page_ids.push("page:missing".into());
        assert_eq!(
            workspace
                .module
                .apply(&context(), request("denied", denied_intent))
                .unwrap_err()
                .code,
            CoreErrorCode::NotFound
        );
        create_library_page(&workspace, "page:allowed", "project:default");
        apply(
            &workspace.module,
            "prior-session",
            ProjectWorkspaceIntent::CreateSession {
                session_id: "session:prior".into(),
                project_id: Some("project:default".into()),
                title: "Prior".into(),
                initial_page_ids: Vec::new(),
            },
        );
        workspace.kernel.writer().call(|connection| {
            connection.execute_batch("CREATE TRIGGER injected_runtime_binding_failure BEFORE INSERT ON project_session_execution_bindings WHEN NEW.session_id = 'session:failed' BEGIN SELECT RAISE(ABORT, 'injected binding failure'); END;")?;
            Ok(())
        }).unwrap();
        let mut failed_intent = create_intent("session:failed");
        let ProjectWorkspaceIntent::CreateAgentRuntimeSession {
            initial_page_ids, ..
        } = &mut failed_intent
        else {
            unreachable!()
        };
        initial_page_ids.push("page:allowed".into());
        assert!(
            workspace
                .module
                .apply(&context(), request("failed", failed_intent))
                .is_err()
        );
        let state = workspace.kernel.writer().call(|connection| {
            Ok((
                connection.query_row("SELECT count(*) FROM project_sessions WHERE id IN ('session:denied','session:failed')", [], |row| row.get::<_, i64>(0))?,
                connection.query_row("SELECT count(*) FROM project_session_pages WHERE session_id IN ('session:denied','session:failed')", [], |row| row.get::<_, i64>(0))?,
                connection.query_row("SELECT manual_rank IS NOT NULL FROM project_sessions WHERE id='session:prior'", [], |row| row.get::<_, i64>(0))?,
            ))
        }).unwrap();
        assert_eq!(state, (0, 0, 0));
    }

    #[test]
    fn runtime_thread_identity_is_unique_per_engine_and_bindings_cannot_switch_owners() {
        let workspace = seeded_workspace();
        apply(&workspace.module, "first", create_intent("session:first"));
        let mut duplicate = create_intent("session:duplicate");
        let ProjectWorkspaceIntent::CreateAgentRuntimeSession {
            runtime_thread_id, ..
        } = &mut duplicate
        else {
            unreachable!()
        };
        *runtime_thread_id = "thread:session:first".into();
        assert_eq!(
            workspace
                .module
                .apply(&context(), request("duplicate", duplicate.clone()))
                .unwrap_err()
                .code,
            CoreErrorCode::Conflict
        );
        let ProjectWorkspaceIntent::CreateAgentRuntimeSession { runtime_id, .. } = &mut duplicate
        else {
            unreachable!()
        };
        *runtime_id = "runtime:another".into();
        apply(&workspace.module, "another-engine", duplicate);
        for (runtime, expected_session) in [
            ("runtime:primary", "session:first"),
            ("runtime:another", "session:duplicate"),
        ] {
            let ProjectWorkspaceReadValue::AgentRuntimeSessionBinding {
                binding: Some(binding),
            } = read(
                &workspace.module,
                ProjectWorkspaceRead::AgentRuntimeSessionBindingByExecution {
                    runtime_id: runtime.into(),
                    runtime_thread_id: "thread:session:first".into(),
                },
            )
            else {
                panic!("indexed execution binding")
            };
            assert_eq!(binding.session_id, expected_session);
            let ProjectWorkspaceReadValue::AgentRuntimeSessionIdsByExecution { sessions } = read(
                &workspace.module,
                ProjectWorkspaceRead::AgentRuntimeSessionIdsByExecution {
                    runtime_id: runtime.into(),
                    runtime_thread_ids: vec!["thread:session:first".into(), "thread:absent".into()],
                },
            ) else {
                panic!("batched execution binding")
            };
            assert_eq!(
                sessions,
                [(
                    "thread:session:first".into(),
                    root_session(expected_session, None)
                )]
                .into()
            );
        }
        // A chat reference carries only the Thread; two engines sharing it name no single chat.
        let ProjectWorkspaceReadValue::AgentRuntimeSessionBinding { binding: shared } = read(
            &workspace.module,
            ProjectWorkspaceRead::AgentRuntimeSessionBindingByThread {
                runtime_thread_id: "thread:session:first".into(),
            },
        ) else {
            panic!("Thread-addressed binding read")
        };
        assert_eq!(shared, None);
        create_project(&workspace.module, "other-project", "project:other");
        apply(
            &workspace.module,
            "move",
            ProjectWorkspaceIntent::MoveSession {
                session_id: "session:first".into(),
                project_id: Some("project:other".into()),
                placement: None,
            },
        );
        let ProjectWorkspaceReadValue::AgentRuntimeSessionBinding {
            binding: Some(moved),
        } = read(
            &workspace.module,
            ProjectWorkspaceRead::AgentRuntimeSessionBinding {
                session_id: "session:first".into(),
            },
        )
        else {
            panic!("moved binding")
        };
        assert_eq!(moved.project_id.as_deref(), Some("project:other"));
        assert_eq!(moved.runtime_thread_id, "thread:session:first");
        workspace.kernel.writer().call(|connection| {
            assert!(connection.execute("UPDATE project_session_execution_bindings SET runtime_thread_id = ?1 WHERE session_id='session:first'", ["b".repeat(64)]).is_err());
            assert!(connection.execute("INSERT INTO project_session_threads(session_id,thread_id,linked_at) VALUES ('session:first','native','today')", []).is_err());
            Ok(())
        }).unwrap();
    }
    #[test]
    fn a_new_epoch_retries_the_stable_launch_binding_without_creating_another_session() {
        let w = seeded_workspace();
        let intent = create_intent("session:stable");
        apply(&w.module, "stable-launch", intent.clone());
        w.kernel
            .writer()
            .call(|c| {
                c.execute_batch("DELETE FROM core_module_receipts; DELETE FROM module_receipt_retention_metadata")?;
                c.execute(
                    "UPDATE block_store_metadata SET store_epoch='epoch:new' WHERE id=1",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        assert_eq!(
            w.module
                .apply(&context(), request("stable-launch", intent.clone()))
                .unwrap_err()
                .code,
            CoreErrorCode::StaleStoreEpoch
        );
        let mut current = request("stable-launch", intent);
        current.store_epoch = nodex_core_contracts::StoreEpoch("epoch:new".into());
        let first = w.module.apply(&context(), current.clone()).unwrap();
        assert!(first.event.is_none());
        assert!(
            w.module
                .apply(&context(), current)
                .unwrap()
                .committed
                .receipt
                .mutation
                .duplicate
        );
        let counts=w.kernel.writer().call(|c|Ok((c.query_row("SELECT count(*) FROM project_sessions WHERE id='session:stable'",[],|r|r.get::<_,i64>(0))?,c.query_row("SELECT count(*) FROM project_session_execution_bindings WHERE session_id='session:stable' AND runtime_thread_id='thread:session:stable'",[],|r|r.get::<_,i64>(0))?))).unwrap();
        assert_eq!(counts, (1, 1));
    }

    #[test]
    fn binding_windows_follow_current_placement_and_isolate_cursor_routes() {
        use nodex_core_contracts::collection::CollectionWindowRequest;
        use nodex_core_contracts::workspace::ProjectSessionIntent;
        use nodex_core_contracts::{ModuleReadRequest, PROJECT_WORKSPACE_CONTRACT_VERSION};
        let workspace = seeded_workspace();
        create_project(&workspace.module, "other-project", "project:other");
        for id in ["a", "b", "c"] {
            apply(
                &workspace.module,
                &format!("create:{id}"),
                create_intent(id),
            );
        }
        apply(
            &workspace.module,
            "move:b",
            ProjectWorkspaceIntent::MoveSession {
                session_id: "b".into(),
                project_id: Some("project:other".into()),
                placement: None,
            },
        );
        apply(
            &workspace.module,
            "archive:c",
            ProjectWorkspaceIntent::MutateSession {
                session_id: "c".into(),
                intent: ProjectSessionIntent::SetArchived { archived: true },
            },
        );
        let query = |project_id: Option<&str>, after: Option<String>| {
            ProjectWorkspaceRead::AgentRuntimeSessionBindingWindow {
                runtime_id: "runtime:primary".into(),
                scope: nodex_core_contracts::workspace::AgentRuntimeBindingScope::Project {
                    project_id: project_id.map(str::to_owned),
                },
                window: CollectionWindowRequest {
                    first: Some(1),
                    after,
                },
            }
        };
        let ProjectWorkspaceReadValue::AgentRuntimeSessionBindingWindow { bindings: first } =
            read(&workspace.module, query(Some("project:default"), None))
        else {
            panic!("window")
        };
        assert_eq!(
            first
                .items
                .iter()
                .map(|b| b.session_id.as_str())
                .collect::<Vec<_>>(),
            vec!["a"]
        );
        let cursor = first.next_cursor.expect("second bound Session");
        let ProjectWorkspaceReadValue::AgentRuntimeSessionBindingWindow { bindings: second } = read(
            &workspace.module,
            query(Some("project:default"), Some(cursor.clone())),
        ) else {
            panic!("window")
        };
        assert_eq!(second.items[0].session_id, "c");
        assert!(second.next_cursor.is_none());
        let ProjectWorkspaceReadValue::AgentRuntimeSessionBindingWindow { bindings: moved } =
            read(&workspace.module, query(Some("project:other"), None))
        else {
            panic!("window")
        };
        assert_eq!(moved.items[0].session_id, "b");
        assert_eq!(moved.items[0].runtime_thread_id, "thread:b");
        let error = workspace
            .module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read: query(Some("project:other"), Some(cursor)),
                },
            )
            .unwrap_err();
        assert_eq!(error.code, CoreErrorCode::InvalidInput);
        apply(
            &workspace.module,
            "rootless:a",
            ProjectWorkspaceIntent::MoveSession {
                session_id: "a".into(),
                project_id: None,
                placement: None,
            },
        );
        let ProjectWorkspaceReadValue::AgentRuntimeSessionBindingWindow { bindings: rootless } =
            read(&workspace.module, query(None, None))
        else {
            panic!("window")
        };
        assert_eq!(rootless.items[0].session_id, "a");
        let mut after = None;
        let mut all = Vec::new();
        loop {
            let ProjectWorkspaceReadValue::AgentRuntimeSessionBindingWindow { bindings } = read(
                &workspace.module,
                ProjectWorkspaceRead::AgentRuntimeSessionBindingWindow {
                    runtime_id: "runtime:primary".into(),
                    scope: nodex_core_contracts::workspace::AgentRuntimeBindingScope::All,
                    window: CollectionWindowRequest {
                        first: Some(1),
                        after,
                    },
                },
            ) else {
                panic!("all bindings")
            };
            all.extend(bindings.items.into_iter().map(|item| item.session_id));
            after = bindings.next_cursor;
            if after.is_none() {
                break;
            }
        }
        assert_eq!(all, vec!["a", "b", "c"]);
    }

    #[test]
    fn native_adoption_keeps_session_placement_links_and_rejects_changed_sources() {
        use super::super::test_support::create_session_thread;
        use nodex_core_contracts::collection::CollectionWindowRequest;
        use nodex_core_contracts::workspace::{
            ProjectSessionIntent, ProjectWorkspaceThreadPatch, SessionExecutionObservation,
            SessionExecutionState, SessionExecutionTerminalStatus,
        };
        let workspace = seeded_workspace();
        create_session_thread(
            &workspace.module,
            "native",
            "session:native",
            "thread:native",
            Some("project:default"),
            1,
        );
        let mut observation = SessionExecutionObservation {
            agent: None,
            state: SessionExecutionState::Idle,
            run_id: Some("native-run".into()),
            run_started_at: Some(1),
            earlier_run_start: None,
            failure_reason: None,
            last_reply_excerpt: None,
            pending_request_ids: vec![],
            pending_requests: vec![],
            queue: None,
            terminal_status: Some(SessionExecutionTerminalStatus::Completed),
            person_stopped: false,
            stalled: false,
            progress_fingerprint: Some("native-progress".into()),
            progress_since: 1,
        };
        apply(
            &workspace.module,
            "observe-native",
            ProjectWorkspaceIntent::RecordSessionExecution {
                scoped_observations: vec![],
                session_id: "session:native".into(),
                expected_revision: 0,
                observation: observation.clone(),
            },
        );
        apply(
            &workspace.module,
            "native-selection",
            ProjectWorkspaceIntent::UpsertThread {
                thread_id: "thread:native".into(),
                patch: Box::new(ProjectWorkspaceThreadPatch {
                    model_id: Some(Some("native-model".into())),
                    reasoning_effort: Some(Some("high".into())),
                    ..Default::default()
                }),
            },
        );
        create_library_page(&workspace, "page:linked", "project:default");
        for intent in [
            ProjectSessionIntent::SetPinned { pinned: true },
            ProjectSessionIntent::LinkPage {
                page_id: "page:linked".into(),
            },
            ProjectSessionIntent::HandOffPage {
                page_id: "page:linked".into(),
            },
        ] {
            apply(
                &workspace.module,
                &format!("prepare:{intent:?}"),
                ProjectWorkspaceIntent::MutateSession {
                    session_id: "session:native".into(),
                    intent,
                },
            );
        }
        let adopt = |host: &str| ProjectWorkspaceIntent::AdoptNativeSessionExecution {
            session_id: "session:native".into(),
            project_id: Some("project:default".into()),
            expected_native_thread_id: "thread:native".into(),
            expected_native_host_id: host.into(),
            runtime_id: "engine".into(),
            runtime_thread_id: "runtime:adopted".into(),
            launch_request_id: "adopt:one".into(),
        };
        let refused = workspace
            .module
            .apply(&context(), request("wrong-host", adopt("remote")))
            .unwrap_err();
        assert_eq!(refused.code, CoreErrorCode::Conflict);
        workspace.kernel.writer().call(|connection| {
            connection.execute_batch("CREATE TRIGGER fail_adoption BEFORE INSERT ON project_session_execution_bindings BEGIN SELECT RAISE(ABORT,'injected'); END;")?; Ok(())
        }).unwrap();
        assert!(
            workspace
                .module
                .apply(&context(), request("adopt-failed", adopt("local")))
                .is_err()
        );
        let ProjectWorkspaceReadValue::Session { session: retained } = read(
            &workspace.module,
            ProjectWorkspaceRead::Session {
                session_id: "session:native".into(),
            },
        ) else {
            panic!("Session")
        };
        assert_eq!(
            retained.thread_id.as_deref(),
            Some("thread:native"),
            "Failed binding insertion rolls back the Native relation removal"
        );
        assert!(retained.execution_ref.is_none());
        workspace
            .kernel
            .writer()
            .call(|connection| {
                connection.execute_batch("DROP TRIGGER fail_adoption")?;
                Ok(())
            })
            .unwrap();
        let first = workspace
            .module
            .apply(&context(), request("adopt", adopt("local")))
            .unwrap();
        let repeated = workspace
            .module
            .apply(&context(), request("adopt", adopt("local")))
            .unwrap();
        assert_eq!(first.committed.commit_seq, repeated.committed.commit_seq);
        let ProjectWorkspaceReadValue::SessionExecutionObserver {
            observer: Some(observer),
        } = read(
            &workspace.module,
            ProjectWorkspaceRead::SessionExecutionObserver {
                session_id: "session:native".into(),
            },
        )
        else {
            panic!("Execution observer")
        };
        observation.agent = Some(nodex_core_contracts::library::AgentWorkSelection {
            instance_id: "codex".into(),
            model: "native-model".into(),
            effort: Some("high".into()),
        });
        assert_eq!(observer.observation, Some(observation));
        assert_eq!(observer.revision, 2);
        apply(
            &workspace.module,
            "native-background-update",
            ProjectWorkspaceIntent::UpsertThread {
                thread_id: "thread:native".into(),
                patch: Box::new(ProjectWorkspaceThreadPatch {
                    thread_preview: Some("Background source".into()),
                    ..Default::default()
                }),
            },
        );
        let ProjectWorkspaceReadValue::SessionWindow { sessions, .. } = read(
            &workspace.module,
            ProjectWorkspaceRead::SessionWindow {
                provenance: None,
                order: None,
                archived: false,
                projectless_only: None,
                exclude_drafts: None,
                lifecycle: Default::default(),
                chat_list_only: None,
                project_id: None,
                query: None,
                native_only: None,
                execution_refs: None,
                session_ids: None,
                window: CollectionWindowRequest {
                    after: None,
                    first: Some(100),
                },
            },
        ) else {
            panic!("Session window")
        };
        assert_eq!(sessions.items.len(), 1);
        let session = &sessions.items[0].task.session;
        assert_eq!(session.id, "session:native");
        assert!(session.pinned);
        assert_eq!(
            session.execution_ref.as_ref().unwrap().thread_id,
            "runtime:adopted"
        );
        assert!(sessions.items[0].task.thread.is_none());
        let ProjectWorkspaceReadValue::PageChatWindow { chats } = read(
            &workspace.module,
            ProjectWorkspaceRead::PageChatWindow {
                page_id: "page:linked".into(),
                include_archived: None,
                window: CollectionWindowRequest {
                    after: None,
                    first: Some(10),
                },
            },
        ) else {
            panic!("Page chats")
        };
        assert_eq!(chats.items[0].session_id, "session:native");
        assert_eq!(
            chats.items[0].execution_ref.as_ref().unwrap().thread_id,
            "runtime:adopted"
        );
    }
}
