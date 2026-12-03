use std::collections::BTreeSet;
use std::fmt::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use clap::{Args, Subcommand};
use nodex_core_contracts::library::{
    ImportContainerMode, ImportDestination, ImportNotice, ImportOptions, ImportOutlineNode,
    ImportPreview, ImportPreviewFailureCode, ImportPreviewResult, ImportState, ImportSummary,
    LIBRARY_CONTRACT_VERSION, LibraryCommitValue, LibraryIntent, LibraryRead, LibraryReadValue,
    LibraryReceipt,
};
use nodex_core_contracts::{ApplyResponse, ModuleApplyRequest, ModuleName, StoreEpoch};
use nodex_core_protocol::ResponseEnvelope;
use nodex_core_protocol::client::CoreClient;
use serde::Serialize;

use crate::error::{CliError, CliErrorCode};
use crate::runtime::{
    CommandOutput, canonical_page_selector, map_client_error, map_core_error,
    resolve_page_selector, selected_project, unwrap_library,
};

#[derive(Clone, Debug, PartialEq, Args)]
pub struct ImportArgs {
    #[command(subcommand)]
    pub command: ImportCommand,
}

#[derive(Clone, Debug, PartialEq, Subcommand)]
pub enum ImportCommand {
    /// Review the source's outline and earlier imports.
    Preview {
        /// Local notes folder, vault or export to inspect.
        path: PathBuf,
    },
    /// Start a durable import from a local source.
    Start(ImportStartArgs),
    /// List recent imports.
    List {
        /// Maximum number of recent imports to return.
        #[arg(long)]
        limit: Option<u32>,
    },
    /// Show one import's progress, notices and failures.
    Show {
        /// Import ID returned by start or list.
        import_id: String,
    },
    /// Stop an import and keep the content it created.
    Cancel(ImportMutationArgs),
    /// Resume a canceled import or retry a failed import or item.
    Retry(ImportMutationArgs),
}

#[derive(Clone, Debug, PartialEq, Args)]
pub struct ImportStartArgs {
    /// Local notes folder, vault or export to import.
    path: PathBuf,
    /// Parent Page for the imported content.
    #[arg(long, value_name = "PAGE_SELECTOR")]
    to: Option<String>,
    /// Import this preview container key as a Database. Repeat for more containers.
    #[arg(long, value_name = "KEY")]
    database: Vec<String>,
    /// Import this preview container key as Pages. Repeat for more containers.
    #[arg(long, value_name = "KEY")]
    pages: Vec<String>,
    /// Exclude this preview item key. Repeat for more items.
    #[arg(long, value_name = "KEY")]
    skip: Vec<String>,
    /// Include this preview item key. Repeat for more items.
    #[arg(long, value_name = "KEY")]
    include: Vec<String>,
    /// Wait for the import to stop running before returning.
    #[arg(long)]
    wait: bool,
    /// Reuse this key when retrying the same request.
    #[arg(long)]
    idempotency_key: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Args)]
pub struct ImportMutationArgs {
    /// Import ID returned by start or list.
    import_id: String,
    /// Reuse this key when retrying the same request.
    #[arg(long)]
    idempotency_key: Option<String>,
}

pub(crate) fn execute(
    client: &CoreClient,
    project: Option<&str>,
    cwd: &Path,
    command: ImportCommand,
    json_output: bool,
) -> Result<CommandOutput, CliError> {
    match command {
        ImportCommand::Preview { path } => {
            let value = preview(client, absolute(cwd, &path)?)?;
            output(&value, json_output, || {
                let mut text = String::new();
                write_node(&mut text, &value.outline.root, 0);
                let totals = value.outline.totals;
                let _ = writeln!(
                    text,
                    "{} Pages, {} Databases, {} Files ({} bytes), {} Canvases, {} links ({} unresolved)",
                    totals.pages,
                    totals.databases,
                    totals.files,
                    totals.file_bytes,
                    totals.canvases,
                    totals.links,
                    totals.unresolved_links,
                );
                write_notices(&mut text, &value.outline.notices);
                if !value.previous.is_empty() {
                    let _ = writeln!(text, "{} earlier imports", value.previous.len());
                }
                text
            })
        }
        ImportCommand::Start(arguments) => start(client, project, cwd, arguments, json_output),
        ImportCommand::List { limit } => {
            let LibraryReadValue::Imports { items } = read(client, LibraryRead::Imports { limit })?
            else {
                return Err(internal("Core returned the wrong import list"));
            };
            output(&items, json_output, || {
                if items.is_empty() {
                    return "No imports yet.\n".to_owned();
                }
                items.iter().map(summary_text).collect()
            })
        }
        ImportCommand::Show { import_id } => {
            let value = report(client, import_id)?;
            output(&value, json_output, || {
                let mut text = summary_text(&value.summary);
                write_notices(&mut text, &value.notices);
                for failure in &value.failures {
                    let _ = writeln!(text, "{}: {}", failure.source_path, failure.message);
                }
                text
            })
        }
        ImportCommand::Cancel(args) => mutate(client, args, true, json_output),
        ImportCommand::Retry(args) => mutate(client, args, false, json_output),
    }
}

fn start(
    client: &CoreClient,
    project: Option<&str>,
    cwd: &Path,
    arguments: ImportStartArgs,
    json_output: bool,
) -> Result<CommandOutput, CliError> {
    let path = absolute(cwd, &arguments.path)?;
    let admitted = crate::retry_key::admit_with_replay(
        client,
        None,
        "import start",
        arguments.idempotency_key.as_deref(),
        (
            &path,
            project,
            &arguments.to,
            &arguments.database,
            &arguments.pages,
            &arguments.skip,
            &arguments.include,
        ),
        Some(ModuleName::Library),
    )?;
    let mut value = if let Some(replay) = admitted.replay {
        let result: ApplyResponse<LibraryCommitValue, LibraryReceipt> =
            serde_json::from_value(replay.result).map_err(internal)?;
        import_outcome(&result)?
    } else {
        let review = preview(client, path)?;
        let options = choices(&review.outline.root, &arguments)?;
        let destination = match arguments.to {
            Some(selector) => ImportDestination::Page {
                page_id: destination_page(client, project, cwd, &selector)?,
            },
            None => ImportDestination::Library,
        };
        apply(
            client,
            admitted.operation_id,
            LibraryIntent::StartImport {
                source_path: review.source_path,
                source_kind: review.kind,
                destination,
                options,
            },
        )?
    };
    if arguments.wait {
        while matches!(value.state, ImportState::Planning | ImportState::Running) {
            std::thread::sleep(Duration::from_millis(250));
            value = report(client, value.import_id)?.summary;
        }
    }
    output(&value, json_output, || summary_text(&value))
}

fn destination_page(
    client: &CoreClient,
    project: Option<&str>,
    cwd: &Path,
    selector: &str,
) -> Result<String, CliError> {
    if let Some(page_id) = canonical_page_selector(selector)? {
        return Ok(page_id.to_owned());
    }
    if !selector.contains('/') && !selector.trim().starts_with('#') {
        let read = read(
            client,
            LibraryRead::PageLifecyclePreflight {
                page_id: selector.to_owned(),
            },
        )?;
        let LibraryReadValue::PageLifecyclePreflight { value } = read else {
            return Err(internal("Core returned the wrong Page identity preflight"));
        };
        if value.page.is_some_and(|page| page.lifecycle == "active") {
            return Ok(selector.to_owned());
        }
    }
    let project = selected_project(client, project, cwd)?;
    resolve_page_selector(client, &project.id, selector)
}

fn choices(
    root: &ImportOutlineNode,
    arguments: &ImportStartArgs,
) -> Result<ImportOptions, CliError> {
    let mut options = ImportOptions::default();
    let mut available = BTreeSet::new();
    let mut pending = vec![root];
    while let Some(node) = pending.pop() {
        available.insert(node.key.as_str());
        if node.skipped_by_default {
            options.skipped.insert(node.key.clone());
        }
        pending.extend(&node.children);
    }
    let mut explicit = BTreeSet::new();
    for (keys, mode) in [
        (&arguments.database, ImportContainerMode::Database),
        (&arguments.pages, ImportContainerMode::Pages),
    ] {
        for key in keys {
            if !available.contains(key.as_str()) || !explicit.insert(key) {
                return Err(invalid(format!(
                    "Choose one mode for the outline key {key:?}"
                )));
            }
            options.modes.insert(key.clone(), mode);
        }
    }
    explicit.clear();
    for (keys, skip) in [(&arguments.skip, true), (&arguments.include, false)] {
        for key in keys {
            if !available.contains(key.as_str()) || !explicit.insert(key) {
                return Err(invalid(format!(
                    "Choose whether to include or skip the outline key {key:?}"
                )));
            }
            if skip {
                options.skipped.insert(key.clone());
            } else {
                options.skipped.remove(key);
            }
        }
    }
    Ok(options)
}

fn mutate(
    client: &CoreClient,
    args: ImportMutationArgs,
    cancel: bool,
    json_output: bool,
) -> Result<CommandOutput, CliError> {
    let (command, intent) = if cancel {
        (
            "import cancel",
            LibraryIntent::CancelImport {
                import_id: args.import_id,
            },
        )
    } else {
        (
            "import retry",
            LibraryIntent::RetryImport {
                import_id: args.import_id,
            },
        )
    };
    let operation = crate::retry_key::admit(
        client,
        None,
        command,
        args.idempotency_key.as_deref(),
        &intent,
    )?;
    let value = apply(client, operation, intent)?;
    output(&value, json_output, || summary_text(&value))
}

fn absolute(cwd: &Path, path: &Path) -> Result<String, CliError> {
    cwd.join(path)
        .into_os_string()
        .into_string()
        .map_err(|_| invalid("The source path must contain valid Unicode"))
}

fn preview(client: &CoreClient, source_path: String) -> Result<ImportPreview, CliError> {
    let LibraryReadValue::ImportPreview { value } =
        read(client, LibraryRead::ImportPreview { source_path })?
    else {
        return Err(internal("Core returned the wrong import preview"));
    };
    match value {
        ImportPreviewResult::Ready { preview } => Ok(*preview),
        ImportPreviewResult::Failed { code, message } => {
            let code = match code {
                ImportPreviewFailureCode::NotFound => CliErrorCode::ScopeNotFound,
                ImportPreviewFailureCode::TooLarge => CliErrorCode::ScopeBudgetExceeded,
                ImportPreviewFailureCode::Unsupported | ImportPreviewFailureCode::Unreadable => {
                    CliErrorCode::InvalidInput
                }
            };
            Err(CliError::new(code, message))
        }
    }
}

fn report(
    client: &CoreClient,
    import_id: String,
) -> Result<nodex_core_contracts::library::ImportReport, CliError> {
    let LibraryReadValue::Import { value } = read(client, LibraryRead::Import { import_id })?
    else {
        return Err(internal("Core returned the wrong import report"));
    };
    Ok(value)
}

fn read(client: &CoreClient, request: LibraryRead) -> Result<LibraryReadValue, CliError> {
    Ok(unwrap_library(client.library_read(None, request))?.value)
}

fn apply(
    client: &CoreClient,
    operation_id: String,
    intent: LibraryIntent,
) -> Result<ImportSummary, CliError> {
    let response = client
        .library_apply(
            None,
            ModuleApplyRequest {
                contract_version: LIBRARY_CONTRACT_VERSION,
                operation_id,
                store_epoch: StoreEpoch(client.handshake.store_epoch.clone()),
                intent,
            },
        )
        .map_err(map_client_error)?;
    match response.0 {
        ResponseEnvelope::Ok(value) => import_outcome(&value),
        ResponseEnvelope::Error(error) => Err(map_core_error(error)),
    }
}

fn import_outcome(
    result: &ApplyResponse<LibraryCommitValue, LibraryReceipt>,
) -> Result<ImportSummary, CliError> {
    result
        .outcome()
        .import
        .clone()
        .ok_or_else(|| internal("Core returned an import receipt without its summary"))
}

fn output(
    value: &impl Serialize,
    json: bool,
    text: impl FnOnce() -> String,
) -> Result<CommandOutput, CliError> {
    if json {
        return serde_json::to_value(value)
            .map(CommandOutput::Json)
            .map_err(internal);
    }
    Ok(CommandOutput::Text(text()))
}

fn write_node(text: &mut String, node: &ImportOutlineNode, depth: usize) {
    let mode = match (node.mode, node.database.is_some()) {
        (ImportContainerMode::Database, _) => "Database",
        (ImportContainerMode::Pages, true) => "Pages (Database available)",
        (ImportContainerMode::Pages, false) => "Pages",
    };
    let skip = if node.skipped_by_default {
        " · skipped by default"
    } else {
        ""
    };
    let _ = writeln!(
        text,
        "{}- {} [{}] · {mode} · {} Pages, {} Files{skip}",
        "  ".repeat(depth),
        node.title,
        node.key,
        node.pages,
        node.files
    );
    for child in &node.children {
        write_node(text, child, depth + 1);
    }
}

fn write_notices(text: &mut String, notices: &[ImportNotice]) {
    use nodex_core_contracts::library::ImportNoticeCode::*;
    for notice in notices {
        let label = match notice.code {
            UnresolvedLink => "Unresolved links",
            UnsupportedEmbed => "Embeds converted to links",
            LiveQuery => "Live queries copied as code",
            Footnotes => "Footnotes copied to a list",
            ColumnsFlattened => "Columns placed in order",
            ComputedValueCopied => "Computed values copied",
            PropertyBecameText => "Properties converted to text",
            RelationOutsideImport => "Relations outside the import",
            EncryptedContent => "Encrypted content",
            MissingAttachment => "Missing attachments",
            FileTooLarge => "Files over the size limit",
            NoteTooLarge => "Notes over the size limit",
            UnreadableFile => "Files that could not be read",
            UnsupportedBlock => "Blocks converted to text",
            UnreadableDrawing => "Drawings that could not be read",
            PageDecorationDropped => "Page icons and covers omitted",
        };
        let _ = writeln!(text, "{label}: {}", notice.count);
        for sample in &notice.samples {
            let detail = sample
                .detail
                .as_ref()
                .map_or(String::new(), |detail| format!(" — {detail}"));
            let _ = writeln!(text, "  {}{detail}", sample.path);
        }
    }
}

fn summary_text(summary: &ImportSummary) -> String {
    let progress = summary.progress;
    let state = match summary.state {
        ImportState::Planning => "Planning",
        ImportState::Running => "Running",
        ImportState::Completed => "Completed",
        ImportState::Canceled => "Canceled",
        ImportState::Failed => "Failed",
    };
    let mut text = format!(
        "{} · {} · {} · {}/{} imported, {} failed\n",
        summary.import_id,
        summary.source_name,
        state,
        progress.done,
        progress.total,
        progress.failed
    );
    if let Some(root) = &summary.root_page_id {
        let _ = writeln!(text, "Root Page: nodex://pages/{root}");
    }
    if let Some(error) = &summary.error {
        let _ = writeln!(text, "{error}");
    }
    text
}

fn invalid(message: impl Into<String>) -> CliError {
    CliError::new(CliErrorCode::InvalidInput, message)
}
fn internal(message: impl std::fmt::Display) -> CliError {
    CliError::new(CliErrorCode::Internal, message.to_string())
}
