//! Who a request comes from, resolved as part of running it.
//!
//! Identity lives in the Store, so looking it up is work like any other: it waits for admission,
//! counts against the request's deadline and stops when the request is cancelled. This is the only
//! way to obtain a caller's context, which keeps that lookup from ever happening beside the queue.

use super::*;

impl ServerState {
    pub(crate) async fn execute_bound<T: Send + 'static>(
        self: &Arc<Self>,
        headers: &HeaderMap,
        bound: &BoundConnection,
        default_class: RequestClass,
        operation: impl Into<RequestOperation>,
        run: impl FnOnce(&Arc<Self>, &BoundModuleContext) -> Result<T, CoreError> + Send + 'static,
    ) -> Result<Result<T, CoreError>, AdmissionRefusal> {
        let state = Arc::clone(self);
        let request_headers = headers.clone();
        let request_bound = bound.clone();
        self.request_executor
            .execute(&bound.id, headers, default_class, operation, move || {
                let context = module_context(&state, &request_headers, &request_bound)?;
                run(&state, &context)
            })
            .await
    }
}

fn module_context(
    state: &ServerState,
    headers: &HeaderMap,
    bound: &BoundConnection,
) -> Result<BoundModuleContext, CoreError> {
    let delegated = optional_header(headers, host_bridge::INVOCATION_HEADER, "Host invocation")?;
    if delegated.is_some()
        && (bound.principal.is_some() || bound.adapter != AdapterKind::ElectronHost)
    {
        return Err(unauthorized(
            "Host invocation requires its local execution owner",
        ));
    }
    let principal = delegated
        .as_ref()
        .map(|token| {
            state
                .host_bridge
                .principal(token, &state.workspace)
                .or_else(|error| match error.code {
                    CoreErrorCode::Unauthorized => {
                        state.phone_bridge.principal(token, &state.workspace, true)
                    }
                    _ => Err(error),
                })
        })
        .transpose()?
        .or_else(|| bound.principal.clone());
    if let Some(principal) = &principal
        && (principal.space_id != state.library_id
            || !state
                .membership
                .active(principal)
                .map_err(apply_response_store_error)?)
    {
        return Err(unauthorized("Remote membership has been revoked"));
    }
    let attribution = agent_attribution(state, headers)?;
    let adapter = if delegated.is_some() {
        AdapterKind::RemoteMember
    } else {
        bound.adapter.clone()
    };
    // The local connection only transports this call. Core derives authorship from
    // the invocation's verified Member, including its prohibition on Agent claims.
    let actor = state
        .membership
        .actor(&adapter, principal.as_ref(), attribution.as_ref())
        .map_err(|error| match error.code {
            StoreErrorCode::Unauthorized | StoreErrorCode::NotFound
                if attribution.is_some() && principal.is_none() =>
            {
                agent_session_unavailable()
            }
            StoreErrorCode::Unauthorized | StoreErrorCode::NotFound => unauthorized(&error.message),
            // Core could not look the caller up. That says nothing about who they are.
            _ => apply_response_store_error(error),
        })?;
    Ok(BoundModuleContext {
        actor,
        authorizing_member_id: None,
        profile_id: ProfileId(state.profile_id.clone()),
        library_id: LibraryId(state.library_id.clone()),
        project_id: optional_header(headers, PROJECT_HEADER, "Project")?.map(ProjectId),
        connection_id: bound.id.clone(),
        adapter,
        principal,
        editor_history_owner: editor_history_owner(headers, bound)?,
        agent_attribution: attribution,
    })
}

/// An invalid presented credential refuses admission; identity never degrades.
fn agent_attribution(
    state: &ServerState,
    headers: &HeaderMap,
) -> Result<Option<nodex_core_contracts::BoundAgentAttribution>, CoreError> {
    let Some(credential) = optional_header(
        headers,
        nodex_core_protocol::AGENT_ATTRIBUTION_HEADER,
        "Agent attribution",
    )?
    else {
        return Ok(None);
    };
    let attribution = state.agent_attribution.verify(&credential);
    attribution
        .map(Some)
        .ok_or_else(|| CoreError {
            code: CoreErrorCode::AgentGenerationChanged,
            message: "Core could not verify this Agent connection. Run nodex context again from the active Turn.".into(),
            retryable: false,
            recovery: CoreErrorRecovery::None,
        })
}

fn editor_history_owner(
    headers: &HeaderMap,
    bound: &BoundConnection,
) -> Result<Option<nodex_core_contracts::BoundEditorHistoryOwner>, CoreError> {
    let Some(id) = optional_header(headers, EDITOR_HISTORY_OWNER_HEADER, "Editor history owner")?
    else {
        return Ok(None);
    };
    if bound.adapter != AdapterKind::ElectronHost {
        return Err(unauthorized(
            "Editor history lifetimes require the authenticated desktop Host",
        ));
    }
    let peer = bound
        .peer_process
        .ok_or_else(|| unauthorized("Editor history requires authenticated process identity"))?;
    Ok(Some(nodex_core_contracts::BoundEditorHistoryOwner {
        id,
        peer_pid: peer.pid,
        peer_started: peer.started,
    }))
}
