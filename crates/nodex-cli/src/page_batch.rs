use crate::cli::MutationArgs;
use crate::content_context::ProjectSelector;
use crate::deeplink::LinkedPage;
use crate::error::{CliError, CliErrorCode};
use crate::input::read_json;
use crate::runtime::{CommandOutput, map_client_error, map_core_error};
use clap::Args;
use nodex_core_contracts::library::{
    LibraryAgentCreatePageDraft, LibraryAgentCreatePagesRequest, LibraryAgentPageDestination,
    LibraryIntent, LibraryPageCopyValue,
};
use nodex_core_contracts::{LIBRARY_CONTRACT_VERSION, ModuleApplyRequest, StoreEpoch};
use nodex_core_protocol::{ResponseEnvelope, client::CoreClient};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Clone, Debug, PartialEq, Args)]
pub struct PageCreateBatchArgs {
    /// Page batch JSON with destination and 1–16 pages; - reads stdin.
    #[arg(long, default_value = "-")]
    pub input: PathBuf,
    #[arg(skip)]
    pub(crate) prepared: Option<PageBatchInput>,
    #[command(flatten)]
    pub mutation: MutationArgs,
}
#[derive(Clone, Debug, PartialEq, Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct PageBatchInput {
    pub destination: LibraryAgentPageDestination,
    #[schema(min_items = 1, max_items = 16)]
    pub pages: Vec<PageBatchDraft>,
    #[serde(default)]
    #[schema(default = false)]
    pub include_block_ids: bool,
    #[serde(default = "default_true")]
    #[schema(default = true)]
    pub include_etags: bool,
}
#[derive(Clone, Debug, PartialEq, Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct PageBatchDraft {
    pub title_markdown: String,
    pub markdown: String,
    #[serde(default)]
    pub values: Vec<LibraryPageCopyValue>,
    #[serde(default)]
    pub schedule: Option<nodex_core_contracts::schedule::PageScheduleDraft>,
}
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct PageBatchOutput {
    pub operation_id: String,
    pub duplicate: bool,
    pub commit_seq: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit: Option<nodex_core_contracts::library::LibraryCommitValue>,
    pub pages: Vec<LinkedPage<nodex_core_contracts::library::LibraryAgentCreatedPage>>,
    pub document_commits: Vec<nodex_core_contracts::library::LibraryBlockTransferDocumentCommit>,
    pub affected_database_ids: Vec<String>,
}
fn default_true() -> bool {
    true
}
pub(crate) fn prepare(args: &mut PageCreateBatchArgs) -> Result<(), CliError> {
    args.prepared = Some(
        read_json(&args.input, "Page batch")
            .map_err(|error| crate::input::with_schema_hint(error, "page create-batch"))?,
    );
    Ok(())
}
pub(crate) fn execute(
    client: &CoreClient,
    projects: &ProjectSelector,
    args: PageCreateBatchArgs,
) -> Result<CommandOutput, CliError> {
    crate::page_mutation::validate_return_fields(&args.mutation.r#return)?;
    let input = args.prepared.ok_or_else(|| {
        CliError::new(CliErrorCode::Internal, "Page batch input was not prepared")
    })?;
    let context = projects.context(client)?;
    let request = LibraryAgentCreatePagesRequest {
        destination: input.destination,
        pages: input
            .pages
            .into_iter()
            .map(|page| {
                Ok(LibraryAgentCreatePageDraft {
                    schedule: page.schedule,
                    title_markdown: page.title_markdown,
                    markdown: page.markdown,
                    values: page.values,
                })
            })
            .collect::<Result<_, CliError>>()?,
        include_block_ids: input.include_block_ids,
        include_etags: input.include_etags,
    };
    let response = client
        .library_apply(
            context.project_id(),
            ModuleApplyRequest {
                contract_version: LIBRARY_CONTRACT_VERSION,
                operation_id: crate::retry_key::admit(
                    client,
                    context.project_id(),
                    "page create-batch",
                    args.mutation.idempotency_key.as_deref(),
                    &request,
                )?,
                store_epoch: StoreEpoch(client.handshake.store_epoch.clone()),
                intent: LibraryIntent::CreatePagesFromText { request },
            },
        )
        .map_err(map_client_error)?;
    let committed = match response.0 {
        ResponseEnvelope::Ok(value) => value,
        ResponseEnvelope::Error(error) => return Err(map_core_error(error)),
    };
    let pages = committed
        .outcome()
        .agent_create_pages
        .as_ref()
        .ok_or_else(|| {
            CliError::new(
                CliErrorCode::Internal,
                "Core omitted the created Page batch",
            )
        })?;
    serde_json::to_value(PageBatchOutput {
        operation_id: committed.receipt().mutation.operation_id.clone(),
        duplicate: committed.receipt().mutation.duplicate,
        commit_seq: committed.commit_cursor(),
        commit: args
            .mutation
            .r#return
            .iter()
            .any(|field| field == "commit")
            .then(|| committed.outcome().clone()),
        pages: pages
            .pages
            .iter()
            .cloned()
            .map(|page| LinkedPage::new(page, |page| &page.page_id))
            .collect::<Result<_, _>>()?,
        document_commits: pages.document_commits.clone(),
        affected_database_ids: pages.affected_database_ids.clone(),
    })
    .map(CommandOutput::Json)
    .map_err(|error| CliError::new(CliErrorCode::Internal, error.to_string()))
}
