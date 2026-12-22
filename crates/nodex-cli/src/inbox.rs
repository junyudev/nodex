use std::path::Path;

use crate::identity::stable_entity_id as stable_uuid;
use nodex_core_contracts::workspace::{PROJECT_WORKSPACE_CONTRACT_VERSION, ProjectWorkspaceIntent};
use nodex_core_contracts::{ModuleApplyRequest, StoreEpoch};
use nodex_core_protocol::ResponseEnvelope;
use nodex_core_protocol::client::CoreClient;

use crate::cli::InboxSendArgs;
use crate::error::{CliError, CliErrorCode};
use crate::page_mutation::read_content_input;
use crate::runtime::{CommandOutput, map_client_error, map_core_error, selected_project};

const MAX_MESSAGE_BYTES: usize = 64 * 1024;

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(crate) struct InboxSendResult {
    operation_id: String,
    duplicate: bool,
    page_id: String,
    /// The Project whose Inbox received the message; null for the Library Inbox.
    project_id: Option<String>,
}

/// Sends from inside a Project land in that Project's Inbox; anywhere else the message
/// waits in the Library Inbox, labeled as coming from the command line.
pub(crate) fn send(
    client: &CoreClient,
    explicit_project: Option<&str>,
    cwd: &Path,
    arguments: InboxSendArgs,
) -> Result<CommandOutput, CliError> {
    let text = match arguments.text {
        Some(text) if text != "-" => text,
        _ => read_content_input(None, MAX_MESSAGE_BYTES, "Inbox message")?,
    };
    if text.trim().is_empty() {
        return Err(CliError::new(
            CliErrorCode::InvalidInput,
            "Inbox message is empty",
        ));
    }
    if text.len() > MAX_MESSAGE_BYTES {
        return Err(CliError::new(
            CliErrorCode::InvalidInput,
            format!("Inbox message exceeds {MAX_MESSAGE_BYTES} bytes"),
        ));
    }
    let project = match selected_project(client, explicit_project, cwd) {
        Ok(project) => Some(project.id),
        Err(error) if explicit_project.is_none() && error.code == CliErrorCode::ProjectNotFound => {
            None
        }
        Err(error) => return Err(error),
    };
    let operation_id = crate::retry_key::admit(
        client,
        project.as_deref(),
        "inbox send",
        arguments.idempotency_key.as_deref(),
        (&text, &arguments.title),
    )?;
    let page_id = stable_uuid(&operation_id, "inbox-page");
    let response = client
        .workspace_apply(
            project.as_deref(),
            ModuleApplyRequest {
                contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                operation_id: operation_id.clone(),
                store_epoch: StoreEpoch(client.handshake.store_epoch.clone()),
                intent: ProjectWorkspaceIntent::SendInboxMessage {
                    agent: None,
                    start: None,
                    reply_to_page_id: None,
                    expected_store_epoch: Some(client.handshake.store_epoch.clone()),
                    page_id: page_id.clone(),
                    document_id: stable_uuid(&operation_id, "inbox-document"),
                    body: text,
                    title: arguments.title,
                    // Core places the message in the Inbox of the Project this connection binds.
                    project_id: None,
                },
            },
        )
        .map_err(map_client_error)?;
    let committed = match response.0 {
        ResponseEnvelope::Ok(committed) => committed,
        ResponseEnvelope::Error(error) => return Err(map_core_error(error)),
    };
    let result = InboxSendResult {
        operation_id: committed.receipt().mutation.operation_id.clone(),
        duplicate: committed.receipt().mutation.duplicate,
        page_id,
        project_id: project,
    };
    serde_json::to_value(result)
        .map(CommandOutput::Json)
        .map_err(|error| CliError::new(CliErrorCode::Internal, error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::stable_uuid;

    #[test]
    fn retried_sends_name_the_same_page() {
        let page = stable_uuid("cli:retry", "inbox-page");
        assert_eq!(page, stable_uuid("cli:retry", "inbox-page"));
        assert_ne!(page, stable_uuid("cli:retry", "inbox-document"));
        assert_ne!(page, stable_uuid("cli:other", "inbox-page"));
        assert_eq!(page.len(), 36);
        assert_eq!(&page[14..15], "7");
    }
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(crate) struct InboxListResult {
    items: Vec<nodex_core_contracts::inbox::ProjectWorkspaceInboxItem>,
    next_cursor: Option<String>,
    projection_revision: i64,
}

pub(crate) fn list(
    client: &CoreClient,
    explicit_project: Option<&str>,
    cwd: &Path,
    arguments: crate::cli::InboxListArgs,
) -> Result<CommandOutput, CliError> {
    use nodex_core_contracts::collection::CollectionWindowRequest;
    use nodex_core_contracts::inbox::{
        ProjectWorkspaceInboxScope as Scope, ProjectWorkspaceInboxWindowFilter as Filter,
    };
    use nodex_core_contracts::workspace::{ProjectWorkspaceRead, ProjectWorkspaceReadValue};

    let scope = match (explicit_project, arguments.library) {
        (Some(project), false) => Scope::Project {
            project_id: selected_project(client, Some(project), cwd)?.id,
        },
        (None, true) => Scope::Library,
        (None, false) => Scope::All,
        (Some(_), true) => {
            return Err(CliError::new(
                CliErrorCode::InvalidInput,
                "--project and --library are mutually exclusive",
            ));
        }
    };
    let response = client
        .workspace_read(
            None,
            ProjectWorkspaceRead::InboxWindow {
                scope,
                filter: if arguments.snoozed {
                    Filter::Snoozed
                } else if arguments.follow_ups {
                    Filter::FollowUps
                } else {
                    Filter::Inbox
                },
                window: CollectionWindowRequest {
                    first: Some(arguments.limit),
                    after: arguments.cursor,
                },
            },
        )
        .map_err(map_client_error)?;
    let value = match response.0 {
        ResponseEnvelope::Ok(snapshot) => snapshot.value,
        ResponseEnvelope::Error(error) => return Err(map_core_error(error)),
    };
    let ProjectWorkspaceReadValue::InboxWindow { items } = value else {
        return Err(CliError::new(
            CliErrorCode::Internal,
            "Core returned an unexpected Inbox window",
        ));
    };
    serde_json::to_value(InboxListResult {
        items: items.items,
        next_cursor: items.next_cursor,
        projection_revision: items.authority.projection_revision,
    })
    .map(CommandOutput::Json)
    .map_err(internal)
}

#[derive(serde::Deserialize, serde::Serialize, utoipa::ToSchema)]
pub(crate) struct InboxDecisionFailure {
    code: String,
    message: Option<String>,
}

#[derive(serde::Deserialize, serde::Serialize, utoipa::ToSchema)]
pub(crate) struct InboxDecisionResult {
    #[serde(alias = "pageId")]
    page_id: String,
    ok: bool,
    #[serde(alias = "operationId", skip_serializing_if = "Option::is_none")]
    operation_id: Option<String>,
    #[serde(alias = "sessionIds", skip_serializing_if = "Option::is_none")]
    session_ids: Option<Vec<String>>,
    #[serde(alias = "createdPageIds", skip_serializing_if = "Option::is_none")]
    created_page_ids: Option<Vec<String>>,
    #[serde(alias = "notesPageId", skip_serializing_if = "Option::is_none")]
    notes_page_id: Option<String>,
    #[serde(alias = "undoToken", skip_serializing_if = "Option::is_none")]
    undo_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    replay: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<InboxDecisionFailure>,
}

#[derive(serde::Deserialize, serde::Serialize, utoipa::ToSchema)]
pub(crate) struct InboxDecideResult {
    #[serde(alias = "operationId")]
    operation_id: String,
    results: Vec<InboxDecisionResult>,
}

pub(crate) fn managed_shell_required() -> CliError {
    CliError::new(
        CliErrorCode::IdentityUnauthorized,
        "inbox decide runs from a managed Nodex shell during an active Agent Turn.",
    )
}

pub(crate) fn decide(
    client: &CoreClient,
    arguments: crate::cli::InboxDecideArgs,
) -> Result<CommandOutput, CliError> {
    if !client.is_scoped_agent() {
        return Err(managed_shell_required());
    }
    if arguments.input.in_library
        && !matches!(
            arguments.input.decision,
            crate::cli::InboxDecisionKind::NewChat | crate::cli::InboxDecisionKind::StartBatch
        )
    {
        return Err(CliError::new(
            CliErrorCode::InvalidInput,
            "--in-library is for new_chat and start_batch",
        ));
    }
    let mut decision = serde_json::to_value(&arguments.input).map_err(internal)?;
    if arguments.input.in_library {
        decision["projectId"] = serde_json::Value::Null;
    }
    let mut input = serde_json::json!({
        "decisions": [{ "pageId": arguments.page_id, "decision": decision }],
    });
    if let Some(key) = arguments.idempotency_key {
        input["idempotencyKey"] = serde_json::Value::String(key);
    }
    let response = client
        .agent_inbox_decide(&input)
        .map_err(map_client_error)?;
    let mut payload = match response {
        ResponseEnvelope::Ok(value) => value,
        ResponseEnvelope::Error(error) => return Err(map_core_error(error)),
    };
    if let Some(result) = payload.get_mut("result") {
        let result: InboxDecideResult = serde_json::from_value(result.take()).map_err(internal)?;
        return serde_json::to_value(result)
            .map(CommandOutput::Json)
            .map_err(internal);
    }
    let code = match payload["error"]["code"].as_str() {
        Some("invalid_arguments") => CliErrorCode::InvalidInput,
        Some("idempotency_key_reused") => CliErrorCode::IdempotencyKeyReused,
        Some("idempotency_window_expired") => CliErrorCode::IdempotencyWindowExpired,
        Some("agent_turn_ended" | "call_withdrawn") => CliErrorCode::AgentTurnEnded,
        Some("authority_unavailable" | "unauthorized") => CliErrorCode::IdentityUnauthorized,
        _ => CliErrorCode::CoreUnavailable,
    };
    Err(CliError::new(
        code,
        payload["message"]
            .as_str()
            .unwrap_or("The Host could not apply the Inbox decision."),
    ))
}

fn internal(error: serde_json::Error) -> CliError {
    CliError::new(CliErrorCode::Internal, error.to_string())
}
