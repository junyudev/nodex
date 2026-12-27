use std::collections::HashSet;
use std::env;
use std::io::{self, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use nodex_core_contracts::administration::{
    BackupTrigger, MaintenanceTask, StoreAdministrationContract, StoreAdministrationIntent,
    StoreAdministrationRead, StoreAdministrationReadValue,
};
use nodex_core_contracts::collection::CollectionWindowRequest;
use nodex_core_contracts::database::{
    DatabaseIdentityTarget, DatabaseRead, DatabaseReadValue, DatabaseViewReadTarget,
};
use nodex_core_contracts::library::{
    LibraryCatalogKind, LibraryLifecycle, LibraryLocationSegment, LibraryNavigationNode,
    LibraryNavigationParent, LibraryPageHistoryCursor, LibraryPageKeyTarget, LibraryPageOperation,
    LibraryPageProjectionFileKind, LibraryPlacedResourceTarget, LibraryRead, LibraryReadValue,
    LibraryResourceLocation, LibraryRouteTarget, LibrarySearchSnapshotScope,
};
use nodex_core_contracts::workspace::{
    ProjectWorkspaceProject, ProjectWorkspaceRead, ProjectWorkspaceReadValue,
};
use nodex_core_contracts::{
    ApplyResponse, CoreError, CoreErrorCode, ModuleApplyRequest, StoreEpoch,
    VersionedModuleContract,
};
use nodex_core_protocol::client::{ClientError, CoreClient, connect_or_launch};

/// Host gateway connection supplied by the managed shell dispatcher.
pub const AGENT_ENDPOINT_ENV: &str = "NODEX_AGENT_ENDPOINT";
pub const AGENT_CREDENTIAL_ENV: &str = "NODEX_AGENT_CREDENTIAL";

/// An agent marker exported with an empty value is unset: shells commonly carry
/// such placeholders, and treating them as present would scope ordinary commands.
fn env_marker(name: &str) -> Option<std::ffi::OsString> {
    env::var_os(name).filter(|value| !value.is_empty())
}
use nodex_core_protocol::{
    DatabaseReadResponse, LibraryReadResponse, ProjectWorkspaceReadResponse, ResponseEnvelope,
    StoreAdministrationApplyResponse, StoreAdministrationReadResponse,
};
use serde::Serialize;
use serde_json::{Value, json};

use crate::browse::BrowseChild;
use crate::cli::{
    BackupCommand, BlockArgs, BlockCommand, Cli, Command, DraftArgs, DraftCommand, HistoryArgs,
    InboxArgs, InboxCommand, OpenArgs, OpenCommand, PageArgs, PageCommand, PagePrepareArgs,
    PrepareOperation, ProfileArgs, ProfileCloneArgs, ProfileCommand, ReadArgs, RgArgs, SedArgs,
    ServiceArgs,
};
use crate::content_context::{ContentContext, ProjectSelector};
use crate::deeplink::{LinkedPage, page_url};
use crate::error::{CliError, CliErrorCode};

#[derive(Clone, Debug)]
pub enum CommandOutput {
    Json(Value),
    Text(String),
    Bytes(Vec<u8>),
    Process { stdout: Vec<u8>, exit_status: i32 },
}

/// CLI callers consume semantic receipts; Desktop owns the LocalCommit delivery packet.
#[derive(serde::Serialize, utoipa::ToSchema)]
#[serde(tag = "status", rename_all = "snake_case")]
pub(crate) enum CompactReceipt<T, R> {
    Committed {
        outcome: T,
        receipt: R,
        commit_seq: i64,
    },
    Duplicate {
        outcome: T,
        receipt: R,
        commit_seq: i64,
    },
    NoOp {
        outcome: T,
        receipt: R,
        commit_seq: i64,
    },
}

pub(crate) fn compact_receipt<T: serde::Serialize, R: serde::Serialize>(
    response: ApplyResponse<T, R>,
    duplicate: bool,
) -> Result<CommandOutput, CliError> {
    let commit_seq = response.commit_cursor();
    let result = match response {
        ApplyResponse::Committed {
            outcome, receipt, ..
        }
        | ApplyResponse::NoOp {
            outcome, receipt, ..
        } if duplicate => CompactReceipt::Duplicate {
            outcome,
            receipt,
            commit_seq,
        },
        ApplyResponse::Committed {
            outcome, receipt, ..
        } => CompactReceipt::Committed {
            outcome,
            receipt,
            commit_seq,
        },
        ApplyResponse::NoOp {
            outcome, receipt, ..
        } => CompactReceipt::NoOp {
            outcome,
            receipt,
            commit_seq,
        },
    };
    serde_json::to_value(result)
        .map(CommandOutput::Json)
        .map_err(internal)
}

impl CommandOutput {
    pub fn exit_status(&self) -> i32 {
        match self {
            Self::Process { exit_status, .. } => *exit_status,
            _ => crate::EXIT_SUCCESS,
        }
    }

    pub fn write(self, json_output: bool) -> Result<(), CliError> {
        let mut stdout = io::stdout().lock();
        if json_output {
            let result = match self {
                Self::Json(value) => value,
                Self::Text(value) => Value::String(value),
                Self::Bytes(value) => Value::String(String::from_utf8(value).map_err(|_| {
                    CliError::new(
                        CliErrorCode::Internal,
                        "command returned non-UTF-8 bytes for JSON output",
                    )
                })?),
                Self::Process {
                    stdout,
                    exit_status,
                } => serde_json::to_value(crate::agent_interface::schema::ProcessResult {
                    stdout: String::from_utf8(stdout).map_err(|_| {
                        CliError::new(
                            CliErrorCode::Internal,
                            "command returned non-UTF-8 process output for JSON output",
                        )
                    })?,
                    exit_status,
                })
                .map_err(internal)?,
            };
            serde_json::to_writer(
                &mut stdout,
                &json!({ "version": 1, "ok": true, "result": result }),
            )
            .map_err(internal)?;
            stdout.write_all(b"\n").map_err(internal)?;
            return Ok(());
        }

        self.write_human(&mut stdout)
    }

    fn write_human(self, writer: &mut impl Write) -> Result<(), CliError> {
        match self {
            Self::Bytes(value) => writer.write_all(&value).map_err(internal),
            Self::Json(value) => write_line_terminated(
                writer,
                serde_json::to_string_pretty(&value)
                    .map_err(internal)?
                    .as_bytes(),
            ),
            Self::Text(value) => write_line_terminated(writer, value.as_bytes()),
            Self::Process { stdout, .. } => writer.write_all(&stdout).map_err(internal),
        }
    }
}

fn write_line_terminated(writer: &mut impl Write, bytes: &[u8]) -> Result<(), CliError> {
    writer.write_all(bytes).map_err(internal)?;
    if bytes.ends_with(b"\n") {
        return Ok(());
    }
    writer.write_all(b"\n").map_err(internal)
}

pub fn execute(cli: Cli) -> Result<CommandOutput, CliError> {
    let presentation = crate::presentation::resolve(
        cli.requested_output(),
        crate::presentation::output_kind(&cli.command),
        io::stdin().is_terminal(),
        io::stdout().is_terminal(),
    );
    execute_with_presentation(cli, presentation)
}

pub(crate) fn execute_with_presentation(
    mut cli: Cli,
    presentation: crate::presentation::Presentation,
) -> Result<CommandOutput, CliError> {
    if cli.remote_connection.is_some() && !matches!(cli.command, Command::Space(_)) {
        return Err(CliError::new(
            CliErrorCode::InvalidInput,
            "A remote connection admits Space commands only",
        ));
    }
    let cwd = env::current_dir().map_err(core_unavailable)?;
    let environment_home = env::var_os("NODEX_HOME");
    let home_flag = cli.home.as_deref();
    let explicit_home = home_flag
        .map(Path::as_os_str)
        .or(environment_home.as_deref())
        .filter(|value| !value.is_empty() && !value.to_string_lossy().trim().is_empty())
        .map(|path| cwd.join(path));
    let bound_home = env_marker("NODEX_AGENT_PROFILE_HOME").map(PathBuf::from);
    let different_home = explicit_home.as_ref().is_some_and(|home| {
        bound_home
            .as_ref()
            .is_none_or(|bound| !same_profile_home(home, bound))
    });
    let agent_endpoint = env_marker(AGENT_ENDPOINT_ENV);
    let agent_credential = env_marker(AGENT_CREDENTIAL_ENV);
    let scoped_agent = !different_home
        && (agent_endpoint.is_some()
            || agent_credential.is_some()
            || env_marker("NODEX_CLI_TASK_ID").is_some()
            || env_marker("NODEX_AGENT_SHELL").is_some());
    if scoped_agent && (cli.remote_connection.is_some() || !agent_content_command(&cli.command)) {
        return Err(CliError::new(
            CliErrorCode::InvalidInput,
            "Agent Turn credentials admit content commands only. Host administration is unavailable.",
        ));
    }
    if let Command::Serve(arguments) = &cli.command {
        if cli.expect_profile.is_some()
            || cli.project.is_some()
            || cli.database.is_some()
            || cli.page.is_some()
        {
            return Err(CliError::new(
                CliErrorCode::InvalidInput,
                "serve selects its Space with --home; Profile and content selectors are unavailable",
            ));
        }
        return crate::serve::execute(arguments.clone(), cli.home);
    }
    if matches!(
        &cli.command,
        Command::Sql(crate::sql::SqlArgs {
            command: crate::sql::SqlCommand::Query { raw: true, .. }
        })
    ) && cli.requested_output() == crate::presentation::OutputFormat::Json
    {
        return Err(CliError::new(
            CliErrorCode::InvalidInput,
            "--raw cannot be combined with JSON output",
        ));
    }
    if matches!(&cli.command, Command::Docs(_)) {
        return Ok(CommandOutput::Bytes(
            include_bytes!("../../../agent-skills/nodex/references/markdown.md").to_vec(),
        ));
    }
    if matches!(&cli.command, Command::Capabilities) {
        return crate::agent_interface::capabilities().map(CommandOutput::Json);
    }
    if matches!(&cli.command, Command::Setup(_) | Command::Skills(_)) {
        reject_skill_scope_flags(&cli)?;
        return match cli.command {
            Command::Setup(arguments) => {
                crate::skills::execute_setup(arguments, !presentation.interactive)
            }
            Command::Skills(arguments) => {
                crate::skills::execute_skills(arguments, !presentation.interactive)
            }
            _ => unreachable!("guarded by the Skill command match"),
        };
    }
    if let Command::Profile(ProfileArgs { command }) = &cli.command {
        reject_profile_scope_flags(&cli)?;
        return match command {
            ProfileCommand::Clone(arguments) => clone_profile(arguments),
            ProfileCommand::Check => {
                let home = cli.home.as_deref().ok_or_else(|| {
                    CliError::new(CliErrorCode::InvalidInput, "profile check requires --home")
                })?;
                check_profile(home)
            }
        }
        .map(CommandOutput::Json);
    }
    match &mut cli.command {
        Command::DataSource(args) => crate::data_source::prepare(args)?,
        Command::Sql(args) => crate::sql::prepare(args)?,
        Command::Page(PageArgs {
            command: PageCommand::Properties(args),
        }) => crate::page_properties::prepare(args)?,
        Command::Page(PageArgs {
            command: PageCommand::CreateBatch(args),
        }) => crate::page_batch::prepare(args)?,
        _ => {}
    }
    crate::page_mutation::prepare_block_input(&mut cli.command)?;
    match &cli.command {
        Command::Draft(DraftArgs {
            command: DraftCommand::Diff { directory },
        }) => return crate::draft::diff(directory),
        Command::Draft(DraftArgs {
            command: DraftCommand::Discard { directory },
        }) => return crate::draft::discard(directory),
        _ => {}
    }
    if !scoped_agent
        && matches!(
            &cli.command,
            Command::Inbox(InboxArgs {
                command: InboxCommand::Decide(_)
            })
        )
    {
        return Err(crate::inbox::managed_shell_required());
    }
    let home = if scoped_agent {
        cwd.join(".nodex-agent-content")
    } else if let Some(home) = explicit_home {
        home
    } else {
        resolve_home(&cwd)?
    };
    if let Command::Service(ServiceArgs { command }) = &cli.command {
        return serde_json::to_value(crate::service::execute(*command, &home))
            .map(CommandOutput::Json)
            .map_err(internal);
    }
    let client = if let Some(path) = &cli.remote_connection {
        let metadata = nodex_platform::private_fs::checked_metadata(
            path,
            nodex_platform::private_fs::EntryKind::File,
            Some(0o600),
        )
        .map_err(internal)?;
        if metadata.len() > 16 * 1024 {
            return Err(CliError::new(
                CliErrorCode::InvalidInput,
                "Remote connection file exceeds its bound",
            ));
        }
        let bytes = std::fs::read(path).map_err(internal)?;
        let connection: nodex_core_protocol::client::RemoteConnection =
            serde_json::from_slice(&bytes).map_err(internal)?;
        CoreClient::connect_remote(&connection, env!("CARGO_PKG_VERSION")).map_err(map_client_error)
    } else if scoped_agent {
        match (agent_endpoint.and_then(|value| value.into_string().ok()), agent_credential.and_then(|value| value.into_string().ok())) {
            (Some(endpoint), Some(credential)) => CoreClient::connect_agent(&endpoint, &credential).map_err(|error| match error {
                ClientError::InvalidRuntime(_) => malformed_agent_binding(),
                ClientError::Io(_) => CliError::new(CliErrorCode::AgentGenerationChanged, "The Agent Host connection is unavailable. Resume the Session in Nodex and run nodex context again."),
                error => map_client_error(error),
            }),
            _ => Err(malformed_agent_binding()),
        }
    } else {
        connect_or_launch(
            &home,
            option_env!("NODEX_RELEASE_VERSION").unwrap_or(env!("CARGO_PKG_VERSION")),
            None,
        )
        .map_err(map_client_error)
    }?;
    validate_expected_profile(cli.expect_profile.as_deref(), &client, &home)?;
    let projects = match cli.project.take() {
        Some(selector) => ProjectSelector::Flag(selector),
        None if client.is_scoped_agent() => ProjectSelector::Chat(client.agent_project_id.clone()),
        None => ProjectSelector::WorkingDirectory(cwd.clone()),
    };
    let profile_source = if scoped_agent {
        "host_binding"
    } else if home_flag.is_some() {
        "flag"
    } else if environment_home.is_some() {
        "environment"
    } else {
        "default"
    };

    match cli.command {
        Command::Serve(_) => unreachable!("serve is handled before connecting to Core"),
        Command::Automations(args) => crate::automations::execute(&client, args),
        Command::Work(args) => crate::work::execute(&client, args),
        Command::Members(args) => crate::members::execute(&client, args),
        Command::Calendar(arguments) => {
            crate::page_schedule::calendar(&client, &projects, arguments)
        }
        Command::Sources(args) => crate::sources::execute(&client, args),
        Command::Space(args) => crate::space::execute(&client, args),
        Command::Sql(args) => {
            crate::sql::execute(&client, &projects, cli.database.as_deref(), args)
        }
        Command::Page(PageArgs {
            command: PageCommand::CreateBatch(arguments),
        }) => crate::page_batch::execute(&client, &projects, arguments),
        Command::Search(arguments) => crate::search::execute(&client, &projects, arguments),
        Command::Ls(arguments) => crate::browse::execute(&client, &projects, arguments),
        Command::DataSource(arguments) => {
            crate::data_source::execute(&client, &projects, cli.database.as_deref(), arguments)
        }
        Command::Page(PageArgs {
            command: PageCommand::Properties(arguments),
        }) => crate::page_properties::execute(&client, &projects, arguments),
        Command::Context => context(
            &client,
            &projects,
            cli.database.as_deref(),
            cli.page.as_deref(),
            &home,
            profile_source,
        ),
        Command::Page(PageArgs {
            command: PageCommand::Prepare(arguments),
        }) => prepare_page(&client, &projects, arguments),
        Command::Page(PageArgs {
            command: PageCommand::Show(arguments),
        }) => show_page(
            &client,
            &projects,
            &arguments.page,
            presentation.json_result,
        ),
        Command::Read(arguments) => {
            read_page(&client, &projects, arguments, presentation.json_result)
        }
        Command::Sed(arguments) => {
            sed_page(&client, &projects, arguments, presentation.json_result)
        }
        Command::Rg(arguments) => rg_pages(
            &client,
            &projects,
            cli.database.as_deref(),
            cli.page.as_deref(),
            arguments,
        ),
        Command::History(arguments) => history(&client, &projects, arguments),
        Command::Inbox(InboxArgs {
            command: InboxCommand::Send(arguments),
        }) => crate::inbox::send(&client, &projects, arguments),
        Command::Inbox(InboxArgs {
            command: InboxCommand::List(arguments),
        }) => crate::inbox::list(&client, &projects, arguments),
        Command::Inbox(InboxArgs {
            command: InboxCommand::Decide(arguments),
        }) => crate::inbox::decide(&client, *arguments),
        Command::Patch(arguments) => {
            crate::page_mutation::patch_page(&client, &projects, arguments)
        }
        Command::Open(OpenArgs {
            command: OpenCommand::Page(arguments),
        }) => crate::open::page(&client, &projects, arguments, presentation.json_result),
        Command::Open(OpenArgs {
            command: OpenCommand::View(arguments),
        }) => crate::open::view(&client, &projects, arguments, presentation.json_result),
        Command::Page(PageArgs {
            command: PageCommand::Accept(arguments),
        }) => crate::page_lifecycle::accept_page(&client, &projects, arguments),
        Command::Page(PageArgs {
            command: PageCommand::Create(arguments),
        }) => crate::page_lifecycle::create_page(&client, &projects, arguments),
        Command::Page(PageArgs {
            command: PageCommand::Schedule(arguments),
        }) => crate::page_schedule::execute(&client, &projects, arguments.command),
        Command::Page(PageArgs {
            command: PageCommand::Move(arguments),
        }) => crate::page_lifecycle::move_page(&client, &projects, arguments),
        Command::Page(PageArgs {
            command: PageCommand::Duplicate(arguments),
        }) => crate::page_lifecycle::duplicate_page(&client, &projects, arguments),
        Command::Page(PageArgs {
            command: PageCommand::Delete(arguments),
        }) => crate::page_lifecycle::delete_page(&client, &projects, arguments),
        Command::Page(PageArgs {
            command: PageCommand::File(arguments),
        }) => crate::page_files::execute(
            &client,
            &projects,
            arguments.command,
            presentation.json_result,
        ),
        Command::Import(arguments) => {
            crate::import::execute(&client, &cwd, arguments.command, presentation.json_result)
        }
        Command::File(arguments) => crate::files::execute(
            &client,
            &projects,
            arguments.command,
            presentation.json_result,
        ),
        Command::Page(PageArgs {
            command: PageCommand::Insert(arguments),
        }) => crate::page_mutation::insert_page_content(&client, &projects, arguments),
        Command::Page(PageArgs {
            command: PageCommand::Replace(arguments),
        }) => crate::page_mutation::replace_page(&client, &projects, arguments),
        Command::Page(PageArgs {
            command: PageCommand::Rename(arguments),
        }) => crate::page_mutation::set_page_title(&client, &projects, arguments),
        Command::Block(BlockArgs {
            command: BlockCommand::Insert(arguments),
        }) => crate::page_mutation::insert_block(&client, &projects, arguments),
        Command::Block(BlockArgs {
            command: BlockCommand::Update(arguments),
        }) => crate::page_mutation::update_block(&client, &projects, arguments),
        Command::Block(BlockArgs {
            command: BlockCommand::Move(arguments),
        }) => crate::page_mutation::move_block(&client, &projects, arguments),
        Command::Block(BlockArgs {
            command: BlockCommand::Delete(arguments),
        }) => crate::page_mutation::delete_block(&client, &projects, arguments),
        Command::Tree { scope } => tree(
            &client,
            &projects,
            cli.database.as_deref(),
            cli.page.as_deref(),
            scope.as_deref(),
            presentation.json_result,
        ),
        Command::Backup(backup) => match backup.command {
            BackupCommand::List => backup_list(&client),
            BackupCommand::Create { label, mutation } => {
                backup_create(&client, mutation.idempotency_key.as_deref(), label)
            }
        },
        Command::Doctor(arguments) => doctor(
            &client,
            arguments.full,
            arguments.mutation.idempotency_key.as_deref(),
        ),
        Command::Draft(DraftArgs {
            command: DraftCommand::Create { page, output },
        }) => crate::draft::create(&client, &projects, &page, &output),
        Command::Draft(DraftArgs {
            command: DraftCommand::Apply { directory },
        }) => crate::draft::apply(&client, &projects, &directory),
        _ => Err(CliError::new(
            CliErrorCode::InvalidInput,
            "this native CLI command is parsed but not implemented yet",
        )),
    }
}

/// Local lifecycle and administration commands never run with a scoped Agent audience.
fn agent_content_command(command: &Command) -> bool {
    matches!(
        command,
        Command::Automations(_)
            | Command::Members(_)
            | Command::Calendar(_)
            | Command::Work(_)
            | Command::Open(_)
            | Command::Sources(_)
            | Command::Sql(_)
            | Command::Read(_)
            | Command::Search(_)
            | Command::Capabilities
            | Command::Docs(_)
            | Command::Context
            | Command::Ls(_)
            | Command::DataSource(_)
            | Command::Tree { .. }
            | Command::Sed(_)
            | Command::Rg(_)
            | Command::Patch(_)
            | Command::Inbox(_)
            | Command::Page(_)
            | Command::File(_)
            | Command::Block(_)
            | Command::History(_)
            | Command::Draft(_)
    )
}

fn clone_profile(arguments: &ProfileCloneArgs) -> Result<Value, CliError> {
    let backup = if arguments.backup == "latest" {
        nodex_profile::ProfileCloneBackupSelection::Latest
    } else {
        nodex_profile::ProfileCloneBackupSelection::Id(arguments.backup.clone())
    };
    let receipt = nodex_profile::materialize_profile_clone(nodex_profile::ProfileCloneRequest {
        source_profile_home: arguments.source.clone(),
        target_profile_home: arguments.target.clone(),
        backup,
    })
    .map_err(|error| {
        let code = if error.is_invalid_input() {
            CliErrorCode::InvalidInput
        } else {
            CliErrorCode::Internal
        };
        CliError::new(code, error.to_string())
    })?;
    serde_json::to_value(receipt).map_err(internal)
}

fn check_profile(home: &Path) -> Result<Value, CliError> {
    let check = nodex_profile::check_profile_store(home)
        .map_err(|error| CliError::new(CliErrorCode::InvalidInput, error.message))?;
    serde_json::to_value(check).map_err(internal)
}

fn reject_profile_scope_flags(cli: &Cli) -> Result<(), CliError> {
    if cli.expect_profile.is_none()
        && cli.project.is_none()
        && cli.database.is_none()
        && cli.page.is_none()
    {
        return Ok(());
    }
    Err(CliError::new(
        CliErrorCode::InvalidInput,
        "profile commands do not accept Profile, Project, Database, or Page selectors",
    ))
}

fn reject_skill_scope_flags(cli: &Cli) -> Result<(), CliError> {
    if cli.expect_profile.is_none()
        && cli.project.is_none()
        && cli.database.is_none()
        && cli.page.is_none()
    {
        return Ok(());
    }
    Err(CliError::new(
        CliErrorCode::InvalidInput,
        "global Agent Skill setup does not accept Profile, Project, Database, or Page scope",
    ))
}

fn rg_pages(
    client: &CoreClient,
    projects: &ProjectSelector,
    explicit_database: Option<&str>,
    explicit_page: Option<&str>,
    arguments: RgArgs,
) -> Result<CommandOutput, CliError> {
    let invocation = crate::ripgrep::parse(arguments.arguments)?;
    if invocation.scope.is_some() && (explicit_database.is_some() || explicit_page.is_some()) {
        return Err(CliError::new(
            CliErrorCode::RgArgumentUnsupported,
            "the positional rg scope cannot be combined with --database or --page",
        ));
    }
    if explicit_database.is_some() && explicit_page.is_some() {
        return Err(CliError::new(
            CliErrorCode::ScopeAmbiguous,
            "--database and --page select different rg scope kinds",
        ));
    }
    let context = projects.context(client)?;
    let scope = if let Some(selector) = invocation.scope.as_deref() {
        resolve_search_scope(client, &context, selector)?
    } else if let Some(selector) = explicit_page {
        LibrarySearchSnapshotScope::Page {
            page_id: resolve_page_scope(client, context.project_id(), selector)?,
        }
    } else if let Some(selector) = explicit_database {
        LibrarySearchSnapshotScope::Database {
            database_id: resolve_database_selector(client, &context, selector)?,
        }
    } else {
        LibrarySearchSnapshotScope::Database {
            database_id: context.default_database(NAME_AN_RG_SCOPE)?.to_owned(),
        }
    };
    let snapshot = unwrap_library(client.library_read(
        context.project_id(),
        LibraryRead::AcquireSearchSnapshot {
            scope,
            strict_materialization: true,
        },
    ))?;
    let LibraryReadValue::SearchSnapshotLease { value: lease } = snapshot.value else {
        return Err(internal("Core returned the wrong search snapshot lease"));
    };

    let searched = crate::ripgrep::run(&lease, &invocation);
    let released = unwrap_library(client.library_read(
        context.project_id(),
        LibraryRead::ReleaseSearchSnapshot {
            lease_id: lease.lease_id.clone(),
        },
    ));
    match (searched, released) {
        (Err(error), _) => Err(error),
        (Ok(_), Err(error)) => Err(error),
        (Ok(output), Ok(snapshot)) => {
            let LibraryReadValue::SearchSnapshotRelease { value } = snapshot.value else {
                return Err(internal("Core returned the wrong search snapshot release"));
            };
            if !value.released {
                return Err(CliError::new(
                    CliErrorCode::SnapshotExpired,
                    "Core search snapshot lease expired before release",
                ));
            }
            Ok(CommandOutput::Process {
                stdout: output.stdout,
                exit_status: output.exit_status,
            })
        }
    }
}

const NAME_AN_RG_SCOPE: &str = "Name a Page, Database or Data Source to search, pass --project, or use nodex search to find Pages across the Library.";

fn resolve_search_scope(
    client: &CoreClient,
    context: &ContentContext,
    selector: &str,
) -> Result<LibrarySearchSnapshotScope, CliError> {
    if selector == "database" {
        return Ok(LibrarySearchSnapshotScope::Database {
            database_id: context.default_database(NAME_AN_RG_SCOPE)?.to_owned(),
        });
    }
    if let Some(data_source_id) = selector.strip_prefix("data_source:") {
        return Ok(LibrarySearchSnapshotScope::DataSource {
            data_source_id: stable_scope_id(data_source_id, "Data Source scope")?,
        });
    }
    let identity = selector.strip_prefix('@').unwrap_or(selector);
    let page = unwrap_library(client.library_read(
        context.project_id(),
        LibraryRead::PageLifecyclePreflight {
            page_id: identity.to_owned(),
        },
    ))?;
    let LibraryReadValue::PageLifecyclePreflight { value } = page.value else {
        return Err(internal("Core returned the wrong Page scope preflight"));
    };
    if value.page.is_some_and(|page| page.lifecycle == "active") {
        return Ok(LibrarySearchSnapshotScope::Page {
            page_id: identity.to_owned(),
        });
    }
    let database = client
        .database_read(
            context.project_id(),
            DatabaseRead::Database {
                target: DatabaseIdentityTarget::Database {
                    database_id: identity.to_owned(),
                },
            },
        )
        .map_err(map_client_error)?;
    match database.0 {
        ResponseEnvelope::Ok(snapshot) => {
            let DatabaseReadValue::Database { .. } = snapshot.value else {
                return Err(internal("Core returned the wrong Database scope snapshot"));
            };
            return Ok(LibrarySearchSnapshotScope::Database {
                database_id: identity.to_owned(),
            });
        }
        ResponseEnvelope::Error(error) if error.code == CoreErrorCode::NotFound => {}
        ResponseEnvelope::Error(error) => return Err(map_core_error(error)),
    }
    let source = client
        .database_read(
            context.project_id(),
            DatabaseRead::DataSource {
                data_source_id: identity.to_owned(),
            },
        )
        .map_err(map_client_error)?;
    match source.0 {
        ResponseEnvelope::Ok(snapshot) => {
            let DatabaseReadValue::DataSource { .. } = snapshot.value else {
                return Err(internal(
                    "Core returned the wrong Data Source scope snapshot",
                ));
            };
            Ok(LibrarySearchSnapshotScope::DataSource {
                data_source_id: identity.to_owned(),
            })
        }
        ResponseEnvelope::Error(error) if error.code == CoreErrorCode::NotFound => {
            match resolve_content_selector(client, context, selector)? {
                ContentScope::Database { database_id } => {
                    Ok(LibrarySearchSnapshotScope::Database { database_id })
                }
                ContentScope::Page { page_id } => Ok(LibrarySearchSnapshotScope::Page { page_id }),
                ContentScope::Library => Err(CliError::new(
                    CliErrorCode::RgArgumentUnsupported,
                    format!("rg cannot search the whole Library. {NAME_AN_RG_SCOPE}"),
                )),
            }
        }
        ResponseEnvelope::Error(error) => Err(map_core_error(error)),
    }
}

fn stable_scope_id(value: &str, label: &str) -> Result<String, CliError> {
    let value = value.strip_prefix('@').unwrap_or(value);
    if value.is_empty() || value.len() > 512 || value.trim() != value {
        return Err(CliError::new(
            CliErrorCode::InvalidInput,
            format!("{label} must contain one bounded stable identity"),
        ));
    }
    Ok(value.to_owned())
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum ContentScope {
    Library,
    Database { database_id: String },
    Page { page_id: String },
}

pub(crate) fn resolve_content_selector(
    client: &CoreClient,
    context: &ContentContext,
    selector: &str,
) -> Result<ContentScope, CliError> {
    if selector == "library" {
        return Ok(ContentScope::Library);
    }
    if selector.starts_with('@') || looks_like_uuid(selector) {
        match resolve_page_scope(client, context.project_id(), selector) {
            Ok(page_id) => return Ok(ContentScope::Page { page_id }),
            Err(error) if error.code == CliErrorCode::ScopeNotFound => {}
            Err(error) => return Err(error),
        }
        return resolve_database_selector(client, context, selector)
            .map(|database_id| ContentScope::Database { database_id });
    }
    if selector.contains('/') {
        return resolve_page_selector(client, context.project_id(), selector)
            .map(|page_id| ContentScope::Page { page_id });
    }
    let database = resolve_database_selector(client, context, selector);
    let page = resolve_page_scope(client, context.project_id(), selector);
    match (database, page) {
        (Ok(database_id), Err(error)) if error.code == CliErrorCode::ScopeNotFound => {
            Ok(ContentScope::Database { database_id })
        }
        (Err(error), Ok(page_id)) if error.code == CliErrorCode::ScopeNotFound => {
            Ok(ContentScope::Page { page_id })
        }
        (Err(error), Ok(_)) => Err(error),
        (Ok(database_id), Ok(page_id)) => Err(CliError::new(
            CliErrorCode::ScopeAmbiguous,
            format!("scope '{selector}' matches both Database {database_id} and Page {page_id}"),
        )),
        (Err(database_error), Err(page_error))
            if database_error.code == CliErrorCode::ScopeNotFound
                && page_error.code == CliErrorCode::ScopeNotFound =>
        {
            Err(CliError::new(
                CliErrorCode::ScopeNotFound,
                format!("no available Database or Page matches '{selector}'"),
            ))
        }
        (Err(error), _) if error.code != CliErrorCode::ScopeNotFound => Err(error),
        (_, Err(error)) => Err(error),
    }
}

fn resolve_database_selector(
    client: &CoreClient,
    context: &ContentContext,
    selector: &str,
) -> Result<String, CliError> {
    if selector == "database" {
        return context
            .default_database("Pass a Database ID or unique name, or --project.")
            .map(str::to_owned);
    }
    crate::data_source::resolve_database(client, context.project_id(), selector)
}

pub(crate) fn looks_like_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

fn resolve_page_scope(
    client: &CoreClient,
    project_id: Option<&str>,
    selector: &str,
) -> Result<String, CliError> {
    let page_id = resolve_page_selector(client, project_id, selector)?;
    let snapshot = unwrap_library(client.library_read(
        project_id,
        LibraryRead::PageLifecyclePreflight {
            page_id: page_id.clone(),
        },
    ))?;
    let LibraryReadValue::PageLifecyclePreflight { value } = snapshot.value else {
        return Err(internal("Core returned the wrong Page scope preflight"));
    };
    if value.page.is_some_and(|page| page.lifecycle == "active") {
        return Ok(page_id);
    }
    Err(CliError::new(
        CliErrorCode::ScopeNotFound,
        format!("Page scope '{page_id}' is unavailable"),
    ))
}

fn read_page(
    client: &CoreClient,
    projects: &ProjectSelector,
    arguments: ReadArgs,
    json_output: bool,
) -> Result<CommandOutput, CliError> {
    let context = projects.context(client)?;
    let page_id = resolve_page_selector(client, context.project_id(), &arguments.page)?;
    let file_kind = if arguments.meta {
        LibraryPageProjectionFileKind::MetaYaml
    } else {
        LibraryPageProjectionFileKind::BodyMarkdown
    };
    let snapshot = unwrap_library(client.library_read(
        context.project_id(),
        LibraryRead::PageProjectionFile {
            page_id,
            file_kind,
            prepare: None,
        },
    ))?;
    let LibraryReadValue::PageProjectionFile { value } = snapshot.value else {
        return Err(internal("Core returned the wrong Page file snapshot"));
    };
    if json_output {
        return Ok(CommandOutput::Json(
            serde_json::to_value(LinkedPage::new(*value, |page| &page.page_id)?)
                .map_err(internal)?,
        ));
    }
    Ok(CommandOutput::Bytes(value.content.into_bytes()))
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct PageShowResult {
    pub page: LinkedPage<nodex_core_contracts::library::LibraryPageProjectionFile>,
    pub turn: nodex_core_contracts::workspace::PageTurn,
    pub follows: Vec<nodex_core_contracts::sources::PageThreadFollow>,
    pub unresolved_deliveries: Vec<nodex_core_contracts::sources::ThreadDelivery>,
}
fn show_page(
    client: &CoreClient,
    projects: &ProjectSelector,
    selector: &str,
    json_output: bool,
) -> Result<CommandOutput, CliError> {
    let context = projects.context(client)?;
    let page_id = resolve_page_selector(client, context.project_id(), selector)?;
    let snapshot = unwrap_library(client.library_read(
        context.project_id(),
        LibraryRead::PageProjectionFile {
            page_id: page_id.clone(),
            file_kind: LibraryPageProjectionFileKind::MetaYaml,
            prepare: None,
        },
    ))?;
    let LibraryReadValue::PageProjectionFile { value: page } = snapshot.value else {
        return Err(internal("Core returned the wrong Page metadata"));
    };
    let snapshot = unwrap_workspace(client.workspace_read(
        context.project_id(),
        ProjectWorkspaceRead::PageTurn {
            page_id: page_id.clone(),
        },
    ))?;
    let ProjectWorkspaceReadValue::PageTurn { turn, .. } = snapshot.value else {
        return Err(internal("Core returned the wrong Page Turn"));
    };
    let mut follows = Vec::new();
    let mut after = None;
    loop {
        let snapshot = unwrap_workspace(client.workspace_read(
            context.project_id(),
            ProjectWorkspaceRead::Sources {
                read: nodex_core_contracts::sources::SourceRead::PageFollows {
                    page_id: page_id.clone(),
                    after_thread_id: after,
                    limit: 100,
                },
            },
        ))?;
        let ProjectWorkspaceReadValue::Sources {
            value: nodex_core_contracts::sources::SourceReadValue::PageFollows { follows: items },
        } = snapshot.value
        else {
            return Err(internal("Core returned the wrong Page follows"));
        };
        let complete = items.len() < 100;
        after = items.last().map(|f| f.thread.id.clone());
        follows.extend(items);
        if complete {
            break;
        }
    }
    let snapshot = unwrap_workspace(client.workspace_read(
        context.project_id(),
        ProjectWorkspaceRead::Sources {
            read: nodex_core_contracts::sources::SourceRead::Deliveries {
                page_id: Some(page_id),
                state: Some("unresolved".into()),
                after_id: None,
                limit: 100,
            },
        },
    ))?;
    let ProjectWorkspaceReadValue::Sources {
        value:
            nodex_core_contracts::sources::SourceReadValue::Deliveries {
                deliveries: unresolved_deliveries,
            },
    } = snapshot.value
    else {
        return Err(internal("Core returned the wrong Page deliveries"));
    };
    if json_output {
        return Ok(CommandOutput::Json(
            serde_json::to_value(PageShowResult {
                page: LinkedPage::new(*page, |page| &page.page_id)?,
                turn,
                follows,
                unresolved_deliveries,
            })
            .map_err(internal)?,
        ));
    }
    Ok(CommandOutput::Text(format!(
        "{}\nturn: {}\nfollowing: {}\nunresolved_deliveries: {}\n",
        page.content,
        serde_json::to_string(&turn).map_err(internal)?,
        serde_json::to_string(&follows).map_err(internal)?,
        serde_json::to_string(&unresolved_deliveries).map_err(internal)?
    )))
}

fn prepare_page(
    client: &CoreClient,
    projects: &ProjectSelector,
    arguments: PagePrepareArgs,
) -> Result<CommandOutput, CliError> {
    if (arguments.view.is_some() || arguments.to.is_some())
        && arguments.operation != PrepareOperation::Move
    {
        return Err(CliError::new(
            CliErrorCode::InvalidInput,
            "--view and --to are only valid with --operation move",
        ));
    }
    let context = projects.context(client)?;
    let page_id = resolve_page_selector(client, context.project_id(), &arguments.page)?;
    let operation = match arguments.operation {
        PrepareOperation::Delete => LibraryPageOperation::Delete,
        PrepareOperation::Move if let Some(to) = &arguments.to => LibraryPageOperation::MoveTo {
            destination: crate::page_lifecycle::resolve_page_destination(
                client,
                &context,
                to,
                None,
                &crate::cli::DataSourcePlacementArgs {
                    view: arguments.view,
                    group: None,
                    unassigned: false,
                },
            )?,
        },
        PrepareOperation::Move => LibraryPageOperation::Move {
            view_id: arguments
                .view
                .as_deref()
                .map(|view| stable_scope_id(view, "--view"))
                .transpose()?,
        },
    };
    let snapshot = unwrap_library(client.library_read(
        context.project_id(),
        LibraryRead::PreparePageOperation { page_id, operation },
    ))?;
    let LibraryReadValue::PageOperationPreparation { value } = snapshot.value else {
        return Err(internal("Core returned the wrong Page preparation"));
    };
    serde_json::to_value(value)
        .map(CommandOutput::Json)
        .map_err(internal)
}

fn sed_page(
    client: &CoreClient,
    projects: &ProjectSelector,
    arguments: SedArgs,
    json_output: bool,
) -> Result<CommandOutput, CliError> {
    let range = crate::sed::parse_program(&arguments.program)?;
    let context = projects.context(client)?;
    let page_id = resolve_page_selector(client, context.project_id(), &arguments.page)?;
    let snapshot = unwrap_library(client.library_read(
        context.project_id(),
        LibraryRead::PageProjectionFile {
            page_id,
            file_kind: LibraryPageProjectionFileKind::BodyMarkdown,
            prepare: None,
        },
    ))?;
    let LibraryReadValue::PageProjectionFile { value } = snapshot.value else {
        return Err(internal("Core returned the wrong Page file snapshot"));
    };
    let selected = crate::sed::select_lines(&value.content, range);
    if json_output {
        return serde_json::to_value(SedOutput {
            content: selected,
            range: LineRangeOutput {
                start: range.start,
                end: range.end,
            },
            url: page_url(&value.page_id)?,
            page_id: value.page_id,
            page_key: value.page_key,
        })
        .map(CommandOutput::Json)
        .map_err(internal);
    }
    Ok(CommandOutput::Bytes(selected.into_bytes()))
}

fn history(
    client: &CoreClient,
    projects: &ProjectSelector,
    arguments: HistoryArgs,
) -> Result<CommandOutput, CliError> {
    let context = projects.context(client)?;
    let page_id = resolve_page_selector(client, context.project_id(), &arguments.page)?;
    let before = arguments
        .before
        .as_deref()
        .map(|value| {
            serde_json::from_str::<LibraryPageHistoryCursor>(value).map_err(|_| {
                CliError::new(
                    CliErrorCode::InvalidInput,
                    "history --before must be the JSON cursor emitted by a prior history result",
                )
            })
        })
        .transpose()?;
    let snapshot = unwrap_library(client.library_read(
        context.project_id(),
        LibraryRead::PageHistory {
            page_id,
            before,
            limit: arguments.limit,
        },
    ))?;
    let LibraryReadValue::PageHistory { value } = snapshot.value else {
        return Err(internal("Core returned the wrong Page history snapshot"));
    };
    Ok(CommandOutput::Json(
        serde_json::to_value(value).map_err(internal)?,
    ))
}

fn tree(
    client: &CoreClient,
    projects: &ProjectSelector,
    explicit_database: Option<&str>,
    explicit_page: Option<&str>,
    positional_scope: Option<&str>,
    json_output: bool,
) -> Result<CommandOutput, CliError> {
    let context = projects.context(client)?;
    let selection_count = [
        explicit_database.is_some(),
        explicit_page.is_some(),
        positional_scope.is_some(),
    ]
    .into_iter()
    .filter(|selected| *selected)
    .count();
    if selection_count > 1 {
        return Err(CliError::new(
            CliErrorCode::ScopeAmbiguous,
            "tree accepts only one positional, --database, or --page scope",
        ));
    }
    let scope = if let Some(selector) = positional_scope {
        resolve_content_selector(client, &context, selector)?
    } else if let Some(selector) = explicit_database {
        ContentScope::Database {
            database_id: resolve_database_selector(client, &context, selector)?,
        }
    } else if let Some(selector) = explicit_page {
        ContentScope::Page {
            page_id: resolve_page_scope(client, context.project_id(), selector)?,
        }
    } else {
        match context.default_scope()? {
            Some(database_id) => ContentScope::Database {
                database_id: database_id.to_owned(),
            },
            None => ContentScope::Library,
        }
    };
    let mut budget = TreeBudget::default();
    let root = match scope {
        ContentScope::Library => TreeRoot::Library {
            library_id: client.handshake.library_id.clone(),
            children: library_children(client, context.project_id(), &mut budget)?,
        },
        ContentScope::Page { page_id } => {
            let page = read_page_tree_node(client, context.project_id(), &page_id, 0, &mut budget)?;
            TreeRoot::Page { page }
        }
        ContentScope::Database { database_id } => {
            let (name, pages) =
                database_tree(client, context.project_id(), &database_id, &mut budget)?;
            TreeRoot::Database {
                database_id,
                name,
                pages,
            }
        }
    };
    if json_output {
        return Ok(CommandOutput::Json(
            serde_json::to_value(root).map_err(internal)?,
        ));
    }
    let mut rendered = String::new();
    render_tree_root(&root, &mut rendered);
    Ok(CommandOutput::Text(rendered))
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum PageSelectorLookup {
    PageKey,
    TitlePath,
}

const PAGE_SELECTOR_LOOKUP_ORDER: [PageSelectorLookup; 2] =
    [PageSelectorLookup::PageKey, PageSelectorLookup::TitlePath];

pub(crate) fn canonical_page_selector(selector: &str) -> Result<Option<&str>, CliError> {
    if let Some(page_id) = selector.strip_prefix('@') {
        if !page_id.is_empty() && page_id.len() <= 512 && page_id.trim() == page_id {
            return Ok(Some(page_id));
        }
        return Err(CliError::new(
            CliErrorCode::InvalidInput,
            "a Page selector must contain one bounded stable ID",
        ));
    }
    Ok(looks_like_uuid(selector).then_some(selector))
}

pub(crate) fn resolve_page_selector(
    client: &CoreClient,
    project_id: Option<&str>,
    selector: &str,
) -> Result<String, CliError> {
    if let Some(page_id) = canonical_page_selector(selector)? {
        return Ok(page_id.to_owned());
    }
    // Stable imported IDs need not be UUIDs; identity wins over a matching title.
    if !selector.contains('/') && !selector.trim().starts_with('#') {
        let snapshot = unwrap_library(client.library_read(
            project_id,
            LibraryRead::PageLifecyclePreflight {
                page_id: selector.to_owned(),
            },
        ))?;
        let LibraryReadValue::PageLifecyclePreflight { value } = snapshot.value else {
            return Err(internal("Core returned the wrong Page identity preflight"));
        };
        if value.page.is_some_and(|page| page.lifecycle == "active") {
            return Ok(selector.to_owned());
        }
    }
    for lookup in PAGE_SELECTOR_LOOKUP_ORDER {
        match lookup {
            PageSelectorLookup::PageKey => {
                if let Some(page_id) = resolve_page_key_selector(client, project_id, selector)? {
                    return Ok(page_id);
                }
                if selector.trim().starts_with('#') {
                    return Err(CliError::new(
                        CliErrorCode::InvalidInput,
                        "the explicit Page key was not found in this Library",
                    ));
                }
            }
            PageSelectorLookup::TitlePath => {
                return resolve_page_title_selector(client, project_id, selector);
            }
        }
    }
    Err(internal("Page selector resolution has no terminal lookup"))
}

fn resolve_page_key_selector(
    client: &CoreClient,
    project_id: Option<&str>,
    selector: &str,
) -> Result<Option<String>, CliError> {
    let key_target = unwrap_library(client.library_read(
        project_id,
        LibraryRead::PageKeyTarget {
            page_key: selector.to_owned(),
        },
    ))?;
    let LibraryReadValue::PageKeyTarget { value: key_target } = key_target.value else {
        return Err(internal("Core returned the wrong Page-key target snapshot"));
    };
    page_key_target_selector_outcome(key_target)
}

fn page_key_target_selector_outcome(
    key_target: LibraryPageKeyTarget,
) -> Result<Option<String>, CliError> {
    match key_target {
        LibraryPageKeyTarget::NotFound => Ok(None),
        LibraryPageKeyTarget::Resolved { page_id, .. } => Ok(Some(page_id)),
        LibraryPageKeyTarget::Ambiguous => Err(CliError::new(
            CliErrorCode::InvalidInput,
            "the Page key is ambiguous; use its canonical hyphenated form (for example LAB-13) or an @Page ID",
        )),
    }
}

fn resolve_page_title_selector(
    client: &CoreClient,
    project_id: Option<&str>,
    selector: &str,
) -> Result<String, CliError> {
    let components = selector.split('/').collect::<Vec<_>>();
    if components.is_empty()
        || components.len() > 64
        || components
            .iter()
            .any(|component| component.is_empty() || component.len() > 4_096)
    {
        return Err(CliError::new(
            CliErrorCode::InvalidInput,
            "a Page title path must contain 1 to 64 non-empty bounded components",
        ));
    }
    let query = components.last().expect("non-empty selector");
    let mut cursor = None;
    let mut candidates = Vec::new();
    loop {
        let snapshot = unwrap_library(client.library_read(
            None,
            LibraryRead::Catalog {
                query: Some((*query).to_owned()),
                kinds: Some(vec![LibraryCatalogKind::Page]),
                lifecycle: Some(LibraryLifecycle::Active),
                cursor,
                limit: Some(100),
            },
        ))?;
        let LibraryReadValue::Catalog {
            items,
            next_cursor,
            has_more,
            ..
        } = snapshot.value
        else {
            return Err(internal("Core returned the wrong Page catalog snapshot"));
        };
        for item in items {
            if item.title != *query {
                continue;
            }
            let LibraryPlacedResourceTarget::Page { page_id } = item.target else {
                return Err(internal("Core Page catalog contained a non-Page target"));
            };
            candidates.push(page_id);
            if candidates.len() > 10_000 {
                return Err(CliError::new(
                    CliErrorCode::ScopeBudgetExceeded,
                    "Page title resolution exceeds the 10000-candidate limit",
                ));
            }
        }
        if !has_more {
            break;
        }
        cursor = next_cursor;
        if cursor.is_none() {
            return Err(internal("Core Page catalog pagination has no cursor"));
        }
    }
    let mut matches = Vec::new();
    for candidate in candidates {
        let content = match unwrap_library(client.library_read(
            project_id,
            LibraryRead::PageContent {
                page_id: candidate.clone(),
            },
        )) {
            Ok(content) => content,
            Err(error)
                if matches!(
                    error.code,
                    CliErrorCode::ScopeNotFound | CliErrorCode::IdentityUnauthorized
                ) =>
            {
                continue;
            }
            Err(error) => return Err(error),
        };
        let LibraryReadValue::PageContent { value: content } = content.value else {
            return Err(internal("Core returned the wrong Page content snapshot"));
        };
        if content.title != *query {
            continue;
        }
        let ownership = unwrap_library(client.library_read(
            project_id,
            LibraryRead::ResourceLocation {
                target: LibraryRouteTarget::Page {
                    page_id: candidate.clone(),
                },
            },
        ))?;
        let LibraryReadValue::ResourceLocation { value: Some(path) } = ownership.value else {
            continue;
        };
        let LibraryResourceLocation::Available { segments, .. } = *path else {
            continue;
        };
        // Title selectors match only the contiguous Page path within its owning Database or Space.
        let first_page = segments
            .iter()
            .rposition(|segment| matches!(segment, LibraryLocationSegment::Database { .. }))
            .map_or(0, |index| index + 1);
        let mut titles = segments
            .into_iter()
            .skip(first_page)
            .map(|segment| match segment {
                LibraryLocationSegment::Page { title, .. } => title,
                LibraryLocationSegment::Database { .. } => {
                    unreachable!("after the closest Database")
                }
            })
            .collect::<Vec<_>>();
        titles.push(content.title);
        if titles
            .iter()
            .map(String::as_str)
            .eq(components.iter().copied())
        {
            matches.push(candidate);
        }
    }
    matches.sort();
    matches.dedup();
    match matches.as_slice() {
        [] => Err(CliError::new(
            CliErrorCode::ScopeNotFound,
            format!("no current Library Page matches title path '{selector}'"),
        )),
        [page_id] => Ok(page_id.clone()),
        _ => Err(CliError::new(
            CliErrorCode::ScopeAmbiguous,
            format!(
                "title path '{selector}' matches multiple Pages: {}",
                matches.join(", ")
            ),
        )),
    }
}

const MAX_TREE_DEPTH: usize = 64;
const MAX_TREE_NODES: usize = 10_000;

#[derive(Default)]
struct TreeBudget {
    commit_head: Option<i64>,
    nodes: usize,
    seen_pages: HashSet<String>,
}

impl TreeBudget {
    fn observe(&mut self, commit_head: i64) -> Result<(), CliError> {
        if self
            .commit_head
            .is_some_and(|expected| expected != commit_head)
        {
            return Err(CliError::new(
                CliErrorCode::EtagConflict,
                "Nodex changed while the tree was being assembled; retry the command",
            ));
        }
        self.commit_head = Some(commit_head);
        Ok(())
    }

    fn enter_page(&mut self, page_id: &str, depth: usize) -> Result<(), CliError> {
        if depth > MAX_TREE_DEPTH {
            return Err(CliError::new(
                CliErrorCode::ScopeBudgetExceeded,
                format!("Page tree exceeds the {MAX_TREE_DEPTH}-level depth limit"),
            ));
        }
        if self.nodes == MAX_TREE_NODES {
            return Err(CliError::new(
                CliErrorCode::ScopeBudgetExceeded,
                format!("Page tree exceeds the {MAX_TREE_NODES}-node limit"),
            ));
        }
        if !self.seen_pages.insert(page_id.to_owned()) {
            return Err(CliError::new(
                CliErrorCode::InvalidInput,
                format!("Page tree repeats or cycles through @{page_id}"),
            ));
        }
        self.nodes += 1;
        Ok(())
    }

    fn add_leaf(&mut self) -> Result<(), CliError> {
        if self.nodes == MAX_TREE_NODES {
            return Err(CliError::new(
                CliErrorCode::ScopeBudgetExceeded,
                format!("Page tree exceeds the {MAX_TREE_NODES}-node limit"),
            ));
        }
        self.nodes += 1;
        Ok(())
    }
}

#[derive(Serialize, utoipa::ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum TreeRoot {
    /// Top-level resources only; name one of them to see below it.
    Library {
        library_id: String,
        children: Vec<BrowseChild>,
    },
    Database {
        database_id: String,
        name: String,
        pages: Vec<TreeNode>,
    },
    Page {
        page: TreeNode,
    },
}

#[derive(Serialize, utoipa::ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum TreeNode {
    Page {
        page_id: String,
        url: String,
        title: String,
        #[schema(no_recursion)]
        children: Vec<TreeNode>,
    },
    Database {
        database_id: String,
        title: String,
    },
    Canvas {
        canvas_id: String,
        title: String,
    },
}

fn library_children(
    client: &CoreClient,
    project_id: Option<&str>,
    budget: &mut TreeBudget,
) -> Result<Vec<BrowseChild>, CliError> {
    let mut children = Vec::new();
    let mut cursor = None;
    loop {
        let snapshot = unwrap_library(client.library_read(
            project_id,
            LibraryRead::Children {
                parent: LibraryNavigationParent::Library,
                cursor,
                limit: Some(100),
                force_include_target: None,
            },
        ))?;
        budget.observe(snapshot.commit_head)?;
        let LibraryReadValue::Children {
            items,
            next_cursor,
            has_more,
            ..
        } = snapshot.value
        else {
            return Err(internal("Core returned the wrong Library child snapshot"));
        };
        for item in items {
            budget.add_leaf()?;
            children.push(BrowseChild::try_from(item)?);
        }
        if !has_more {
            return Ok(children);
        }
        cursor = next_cursor;
        if cursor.is_none() {
            return Err(internal("Core Library child pagination has no cursor"));
        }
    }
}

fn database_tree(
    client: &CoreClient,
    project_id: Option<&str>,
    database_id: &str,
    budget: &mut TreeBudget,
) -> Result<(String, Vec<TreeNode>), CliError> {
    let database = unwrap_database(client.database_read(
        project_id,
        DatabaseRead::Database {
            target: DatabaseIdentityTarget::Database {
                database_id: database_id.to_owned(),
            },
        },
    ))?;
    budget.observe(database.commit_head)?;
    let DatabaseReadValue::Database { value: database } = database.value else {
        return Err(internal("Core returned the wrong Database tree descriptor"));
    };
    let name = database.database.name;
    let view_id = database
        .database
        .default_view_id
        .ok_or_else(|| internal("Core Database tree has no default View"))?;
    let mut pages = Vec::new();
    let mut cursor = None;
    loop {
        let window = unwrap_database(client.database_read(
            project_id,
            DatabaseRead::ViewWindow {
                search_query: None,
                target: DatabaseViewReadTarget::View {
                    view_id: view_id.clone(),
                },
                window: CollectionWindowRequest {
                    after: cursor,
                    first: Some(200),
                },
                group_scope: None,
            },
        ))?;
        budget.observe(window.commit_head)?;
        let DatabaseReadValue::ViewWindow { value } = window.value else {
            return Err(internal("Core returned the wrong Database tree window"));
        };
        for row in value.rows.items {
            pages.push(read_page_tree_node(
                client,
                project_id,
                &row.page_id,
                0,
                budget,
            )?);
        }
        let Some(next_cursor) = value.rows.next_cursor else {
            break;
        };
        cursor = Some(next_cursor);
    }
    Ok((name, pages))
}

fn read_page_tree_node(
    client: &CoreClient,
    project_id: Option<&str>,
    page_id: &str,
    depth: usize,
    budget: &mut TreeBudget,
) -> Result<TreeNode, CliError> {
    budget.enter_page(page_id, depth)?;
    let content = unwrap_library(client.library_read(
        project_id,
        LibraryRead::PageContent {
            page_id: page_id.to_owned(),
        },
    ))?;
    budget.observe(content.commit_head)?;
    let LibraryReadValue::PageContent { value: content } = content.value else {
        return Err(internal("Core returned the wrong Page tree content"));
    };
    let mut cursor = None;
    let mut children = Vec::new();
    loop {
        let snapshot = unwrap_library(client.library_read(
            project_id,
            LibraryRead::Children {
                parent: LibraryNavigationParent::Page {
                    page_id: page_id.to_owned(),
                },
                cursor,
                limit: Some(100),
                force_include_target: None,
            },
        ))?;
        budget.observe(snapshot.commit_head)?;
        let LibraryReadValue::Children {
            items,
            next_cursor,
            has_more,
            ..
        } = snapshot.value
        else {
            return Err(internal("Core returned the wrong Page child snapshot"));
        };
        for child in items {
            match child {
                LibraryNavigationNode::Page { page_id, .. } => children.push(read_page_tree_node(
                    client,
                    project_id,
                    &page_id,
                    depth + 1,
                    budget,
                )?),
                LibraryNavigationNode::Database {
                    database_id, title, ..
                } => {
                    budget.add_leaf()?;
                    children.push(TreeNode::Database { database_id, title });
                }
                LibraryNavigationNode::Canvas {
                    canvas_id, title, ..
                } => {
                    budget.add_leaf()?;
                    children.push(TreeNode::Canvas { canvas_id, title });
                }
                LibraryNavigationNode::View { .. } => {
                    return Err(internal("a Page tree unexpectedly contained a View"));
                }
            }
        }
        if !has_more {
            break;
        }
        cursor = next_cursor;
        if cursor.is_none() {
            return Err(internal("Core Page child pagination has no cursor"));
        }
    }
    Ok(TreeNode::Page {
        url: page_url(&content.page_id)?,
        page_id: content.page_id,
        title: content.title,
        children,
    })
}

fn render_tree_root(root: &TreeRoot, output: &mut String) {
    match root {
        TreeRoot::Database {
            database_id,
            name,
            pages,
        } => {
            output.push_str(&format!("Database {name} @{database_id}\n"));
            for page in pages {
                render_tree_node(page, 1, output);
            }
        }
        TreeRoot::Library { children, .. } => {
            output.push_str("Library\n");
            for child in children {
                output.push_str(&format!("  {}\n", child.label()));
            }
        }
        TreeRoot::Page { page } => render_tree_node(page, 0, output),
    }
}

fn render_tree_node(node: &TreeNode, depth: usize, output: &mut String) {
    output.push_str(&"  ".repeat(depth));
    match node {
        TreeNode::Page {
            page_id,
            title,
            children,
            ..
        } => {
            output.push_str(&format!("Page {title} @{page_id}\n"));
            for child in children {
                render_tree_node(child, depth + 1, output);
            }
        }
        TreeNode::Database { database_id, title } => {
            output.push_str(&format!("Database {title} @{database_id}\n"));
        }
        TreeNode::Canvas { canvas_id, title } => {
            output.push_str(&format!("Canvas {title} @{canvas_id}\n"));
        }
    }
}

fn context(
    client: &CoreClient,
    projects: &ProjectSelector,
    explicit_database: Option<&str>,
    explicit_page: Option<&str>,
    home: &Path,
    profile_source: &'static str,
) -> Result<CommandOutput, CliError> {
    if explicit_database.is_some() && explicit_page.is_some() {
        return Err(CliError::new(
            CliErrorCode::ScopeAmbiguous,
            "context accepts only one of --database or --page",
        ));
    }
    let actor = client.actor().map_err(map_client_error)?;
    let resolved = projects.resolve(client)?;
    let content = projects.context_in(resolved.as_ref().map(|resolved| &resolved.project));
    let readiness = if client.is_scoped_agent() {
        "ready".to_owned()
    } else {
        format!("{:?}", client.health().map_err(map_client_error)?.status).to_ascii_lowercase()
    };
    let scope = if let Some(selector) = explicit_database {
        ContextScope {
            kind: "database",
            id: resolve_database_selector(client, &content, selector)?,
        }
    } else if let Some(selector) = explicit_page {
        ContextScope {
            kind: "page",
            id: resolve_page_scope(client, content.project_id(), selector)?,
        }
    } else {
        match content.default_scope()? {
            Some(database_id) => ContextScope {
                kind: "database",
                id: database_id.to_owned(),
            },
            None => ContextScope {
                kind: "library",
                id: client.handshake.library_id.clone(),
            },
        }
    };
    let background_registration = if client.is_scoped_agent() {
        "not_applicable".to_owned()
    } else {
        crate::service::status(home).status
    };
    let value = serde_json::to_value(ContextOutput {
        profile: ContextProfile {
            id: client.handshake.generation.profile_id.clone(),
            library_id: client.handshake.library_id.clone(),
            source: profile_source,
        },
        actor,
        project_source: projects.source(),
        matched_by: resolved.as_ref().and_then(|entry| entry.matched_by),
        matched_root: resolved
            .as_ref()
            .and_then(|entry| entry.matched_root.clone()),
        primary_database_id: resolved
            .as_ref()
            .map(|entry| entry.project.database_id.clone()),
        project: resolved.map(|entry| entry.project),
        scope,
        core: ContextCore {
            pid: client.handshake.generation.pid,
            build_id: client.handshake.artifact.build_id.clone(),
            transport_version: client.handshake.selected_transport_version,
            schema_version: client.handshake.schema_version,
            store_epoch: client.handshake.store_epoch.clone(),
            readiness,
        },
        background_registration,
    })
    .map_err(internal)?;
    Ok(CommandOutput::Json(value))
}

fn backup_list(client: &CoreClient) -> Result<CommandOutput, CliError> {
    let mut items = Vec::new();
    let mut after = None;
    loop {
        let snapshot = unwrap_administration(client.administration_read(
            StoreAdministrationRead::Backups {
                window: CollectionWindowRequest {
                    after,
                    first: Some(200),
                },
            },
        ))?;
        let StoreAdministrationReadValue::Backups { backups, .. } = snapshot.value else {
            return Err(CliError::new(
                CliErrorCode::Internal,
                "Core returned the wrong backup window",
            ));
        };
        items.extend(backups.items);
        after = backups.next_cursor;
        if after.is_none() {
            break;
        }
    }
    serde_json::to_value(BackupListOutput { backups: items })
        .map(CommandOutput::Json)
        .map_err(internal)
}

fn backup_create(
    client: &CoreClient,
    key: Option<&str>,
    label: Option<String>,
) -> Result<CommandOutput, CliError> {
    let intent = StoreAdministrationIntent::CreateBackup {
        label,
        include_assets: true,
        trigger: BackupTrigger::Manual,
    };
    let operation_id = crate::retry_key::admit(client, None, "backup create", key, &intent)?;
    let committed = unwrap_administration_apply(client.administration_apply(ModuleApplyRequest {
        contract_version: StoreAdministrationContract::VERSION,
        operation_id,
        store_epoch: StoreEpoch(client.handshake.store_epoch.clone()),
        intent,
    }))?;
    let duplicate = committed.receipt().mutation.duplicate;
    compact_receipt(committed, duplicate)
}

fn doctor(
    client: &CoreClient,
    full: bool,
    idempotency_key: Option<&str>,
) -> Result<CommandOutput, CliError> {
    if !full && idempotency_key.is_some() {
        return Err(CliError::new(
            CliErrorCode::InvalidInput,
            "--idempotency-key requires doctor --full",
        ));
    }
    let maintenance = if full {
        let operation_id = crate::retry_key::admit(client, None, "doctor", idempotency_key, ())?;
        Some(unwrap_administration_apply(client.administration_apply(
            ModuleApplyRequest {
                contract_version: StoreAdministrationContract::VERSION,
                operation_id,
                store_epoch: StoreEpoch(client.handshake.store_epoch.clone()),
                intent: StoreAdministrationIntent::RunMaintenance {
                    tasks: vec![
                        MaintenanceTask::IntegrityCheck,
                        MaintenanceTask::ForeignKeyCheck,
                    ],
                    block_retention_count: None,
                    work_token: None,
                },
            },
        ))?)
    } else {
        None
    };
    let status =
        unwrap_administration(client.administration_read(StoreAdministrationRead::Status))?;
    let health = client.health().map_err(map_client_error)?;
    serde_json::to_value(DoctorOutput {
        status: status.value,
        health,
        maintenance,
    })
    .map(CommandOutput::Json)
    .map_err(internal)
}

fn validate_expected_profile(
    expected: Option<&str>,
    client: &CoreClient,
    home: &Path,
) -> Result<(), CliError> {
    let Some(expected) = expected else {
        return Ok(());
    };
    let actual = &client.handshake.generation.profile_id;
    if expected == actual {
        return Ok(());
    }
    Err(CliError::new(
        CliErrorCode::ProfileMismatch,
        format!("Expected Profile {expected}, but connected to Profile {actual}. Run nodex context without the assertion to inspect the connection."),
    ).with_details(json!({ "expected": expected, "actual": actual, "home": home })))
}

fn same_profile_home(left: &Path, right: &Path) -> bool {
    left == right
        || std::fs::canonicalize(left)
            .ok()
            .zip(std::fs::canonicalize(right).ok())
            .is_some_and(|(left, right)| left == right)
}

fn resolve_home(cwd: &Path) -> Result<PathBuf, CliError> {
    crate::config::resolve_home(
        cwd,
        env::var_os("NODEX_HOME").as_deref(),
        env::var_os(nodex_platform::process::HOME_VARIABLE).as_deref(),
    )
}

pub(crate) fn fresh_operation_id() -> Result<String, CliError> {
    let mut random = [0_u8; 16];
    getrandom::fill(&mut random).map_err(|error| {
        CliError::new(
            CliErrorCode::Internal,
            format!("could not generate idempotency key: {error}"),
        )
    })?;
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(internal)?
        .as_millis();
    let expires = timestamp + nodex_core_contracts::OPERATION_RECEIPT_WINDOW_MS as u128;
    Ok(format!(
        "nodexop:v1:{timestamp}:{expires}:cli:{}",
        hex::encode(random)
    ))
}

pub(crate) fn unwrap_workspace(
    result: Result<ProjectWorkspaceReadResponse, ClientError>,
) -> Result<nodex_core_contracts::ModuleReadSnapshot<ProjectWorkspaceReadValue>, CliError> {
    match result.map_err(map_client_error)?.0 {
        ResponseEnvelope::Ok(snapshot) => Ok(snapshot),
        ResponseEnvelope::Error(error) => Err(map_core_error(error)),
    }
}

pub(crate) fn unwrap_library(
    result: Result<LibraryReadResponse, ClientError>,
) -> Result<nodex_core_contracts::ModuleReadSnapshot<LibraryReadValue>, CliError> {
    match result.map_err(map_client_error)?.0 {
        ResponseEnvelope::Ok(snapshot) => Ok(snapshot),
        ResponseEnvelope::Error(error) => Err(map_core_error(error)),
    }
}

pub(crate) fn unwrap_database(
    result: Result<DatabaseReadResponse, ClientError>,
) -> Result<nodex_core_contracts::ModuleReadSnapshot<DatabaseReadValue>, CliError> {
    match result.map_err(map_client_error)?.0 {
        ResponseEnvelope::Ok(snapshot) => Ok(snapshot),
        ResponseEnvelope::Error(error) => Err(map_core_error(error)),
    }
}

fn unwrap_administration(
    result: Result<StoreAdministrationReadResponse, ClientError>,
) -> Result<nodex_core_contracts::ModuleReadSnapshot<StoreAdministrationReadValue>, CliError> {
    match result.map_err(map_client_error)?.0 {
        ResponseEnvelope::Ok(snapshot) => Ok(snapshot),
        ResponseEnvelope::Error(error) => Err(map_core_error(error)),
    }
}

fn unwrap_administration_apply(
    result: Result<StoreAdministrationApplyResponse, ClientError>,
) -> Result<
    nodex_core_contracts::ApplyResponse<
        nodex_core_contracts::administration::StoreAdministrationCommitValue,
        nodex_core_contracts::administration::StoreAdministrationReceipt,
    >,
    CliError,
> {
    match result.map_err(map_client_error)?.0 {
        ResponseEnvelope::Ok(committed) => Ok(committed),
        ResponseEnvelope::Error(error) => Err(map_core_error(error)),
    }
}

pub(crate) fn map_client_error(error: ClientError) -> CliError {
    match error {
        ClientError::ProtocolIncompatible(message) => {
            CliError::new(CliErrorCode::ProtocolIncompatible, message)
        }
        ClientError::Http {
            core_error: Some(error),
            ..
        } => map_core_error(*error),
        ClientError::Http {
            status: 401 | 403, ..
        } => CliError::new(
            CliErrorCode::IdentityUnauthorized,
            format!("{error}. Run nodex context to verify the connection."),
        ),
        ClientError::Http { .. } | ClientError::Json(_) => {
            CliError::new(CliErrorCode::ProtocolIncompatible, error.to_string())
        }
        ClientError::RequestTooLarge { .. } | ClientError::ResponseTooLarge { .. } => {
            CliError::new(CliErrorCode::ScopeBudgetExceeded, error.to_string())
        }
        error => CliError::new(CliErrorCode::CoreUnavailable, error.to_string()),
    }
}

fn malformed_agent_binding() -> CliError {
    CliError::new(
        CliErrorCode::AgentBindingMalformed,
        "The Agent CLI binding is missing or malformed. Use plain nodex from the active Turn to preserve Agent authorship.",
    )
}

pub(crate) fn map_core_error(error: CoreError) -> CliError {
    let code = match error.code {
        CoreErrorCode::NotFound => CliErrorCode::ScopeNotFound,
        CoreErrorCode::Ambiguous => CliErrorCode::ScopeAmbiguous,
        CoreErrorCode::Unauthorized => CliErrorCode::IdentityUnauthorized,
        CoreErrorCode::AgentTurnEnded => CliErrorCode::AgentTurnEnded,
        CoreErrorCode::AgentSessionUnavailable => CliErrorCode::AgentSessionUnavailable,
        CoreErrorCode::AgentGenerationChanged => CliErrorCode::AgentGenerationChanged,
        CoreErrorCode::AgentBindingMalformed => CliErrorCode::AgentBindingMalformed,

        CoreErrorCode::ResourceExhausted => CliErrorCode::ScopeBudgetExceeded,
        CoreErrorCode::PatchNotFound => CliErrorCode::PatchNotFound,
        CoreErrorCode::PatchAmbiguous => CliErrorCode::PatchAmbiguous,
        CoreErrorCode::PatchOverlap => CliErrorCode::PatchOverlap,
        CoreErrorCode::IdempotencyKeyReused => CliErrorCode::IdempotencyKeyReused,
        CoreErrorCode::IdempotencyWindowExpired | CoreErrorCode::LegacyIdempotencyUnavailable => {
            CliErrorCode::IdempotencyWindowExpired
        }
        CoreErrorCode::ProtectedOwnerDeletion => CliErrorCode::ProtectedOwnerDeletion,
        CoreErrorCode::MaterializationStale => CliErrorCode::MaterializationStale,
        CoreErrorCode::ProtocolIncompatible => CliErrorCode::ProtocolIncompatible,
        CoreErrorCode::CoreUnavailable | CoreErrorCode::Overloaded => CliErrorCode::CoreUnavailable,
        CoreErrorCode::RevisionConflict
        | CoreErrorCode::GenerationConflict
        | CoreErrorCode::HeadConflict
        | CoreErrorCode::StaleStoreEpoch => CliErrorCode::EtagConflict,
        _ => CliErrorCode::InvalidInput,
    };
    if code == CliErrorCode::IdempotencyWindowExpired {
        return CliError::new(code,
            "The outcome is unknown to Core; re-read state before issuing a fresh call with a new key or no key.")
            .with_recovery(error.retryable, error.recovery);
    }
    if code == CliErrorCode::IdempotencyKeyReused {
        return CliError::new(
            code,
            "This key is bound to different arguments; use a new key for a new intent.",
        )
        .with_recovery(error.retryable, error.recovery);
    }
    CliError::new(code, error.message).with_recovery(error.retryable, error.recovery)
}

fn core_unavailable(error: impl std::fmt::Display) -> CliError {
    CliError::new(CliErrorCode::CoreUnavailable, error.to_string())
}

fn internal(error: impl std::fmt::Display) -> CliError {
    CliError::new(CliErrorCode::Internal, error.to_string())
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct ContextOutput {
    profile: ContextProfile,
    actor: nodex_core_contracts::actor::Actor,
    project: Option<ProjectWorkspaceProject>,
    project_source: &'static str,
    matched_by: Option<&'static str>,
    matched_root: Option<String>,
    primary_database_id: Option<String>,
    /// What a command reads when it names no resource.
    scope: ContextScope,
    core: ContextCore,
    background_registration: String,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct ContextProfile {
    id: String,
    library_id: String,
    source: &'static str,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct ContextScope {
    kind: &'static str,
    id: String,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct ContextCore {
    pid: u32,
    build_id: String,
    transport_version: u32,
    schema_version: u32,
    store_epoch: String,
    readiness: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_selector_order_keeps_canonical_ids_first_and_titles_last() {
        assert_eq!(
            canonical_page_selector("@019b1000-1000-7000-8000-000000000002")
                .expect("canonical selector"),
            Some("019b1000-1000-7000-8000-000000000002")
        );
        assert!(canonical_page_selector("LAB-13").unwrap().is_none());
        assert_eq!(
            PAGE_SELECTOR_LOOKUP_ORDER,
            [PageSelectorLookup::PageKey, PageSelectorLookup::TitlePath]
        );
        assert_eq!(
            canonical_page_selector("@ ")
                .expect_err("invalid canonical selector")
                .code,
            CliErrorCode::InvalidInput
        );
    }

    #[test]
    fn ambiguous_page_key_selector_requires_a_canonical_key_or_page_id() {
        let error = page_key_target_selector_outcome(LibraryPageKeyTarget::Ambiguous)
            .expect_err("compact Page-key ambiguity");

        assert_eq!(error.code, CliErrorCode::InvalidInput);
        assert!(error.message.contains("canonical hyphenated form"));
    }

    #[test]
    fn human_bytes_are_written_exactly_while_structured_output_gets_a_final_lf() {
        let mut bytes = Vec::new();
        CommandOutput::Bytes(Vec::new())
            .write_human(&mut bytes)
            .expect("empty exact output");
        assert!(bytes.is_empty());

        CommandOutput::Bytes(b"body without lf".to_vec())
            .write_human(&mut bytes)
            .expect("nonempty exact output");
        assert_eq!(bytes, b"body without lf");

        let mut text = Vec::new();
        CommandOutput::Text("status".to_owned())
            .write_human(&mut text)
            .expect("line-oriented output");
        assert_eq!(text, b"status\n");
    }
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct SedOutput {
    pub url: String,
    content: String,
    range: LineRangeOutput,
    page_id: String,
    page_key: Option<String>,
}
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct LineRangeOutput {
    start: usize,
    end: usize,
}
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct BackupListOutput {
    backups: Vec<nodex_core_contracts::administration::BackupRecord>,
}
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct DoctorOutput {
    status: StoreAdministrationReadValue,
    health: nodex_core_protocol::HealthResponse,
    maintenance: Option<
        nodex_core_contracts::ApplyResponse<
            nodex_core_contracts::administration::StoreAdministrationCommitValue,
            nodex_core_contracts::administration::StoreAdministrationReceipt,
        >,
    >,
}
