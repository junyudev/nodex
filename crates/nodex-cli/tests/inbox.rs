//! Run after `cargo build -p nodex-core-server`; the workspace test gate builds both binaries.

mod support;

use support::cli_command;

use std::io::Write;
use std::path::Path;
use std::process::Stdio;

use nodex_core_contracts::collection::CollectionWindowRequest;
use nodex_core_contracts::inbox::{
    ProjectWorkspaceInboxScope, ProjectWorkspaceInboxSource, ProjectWorkspaceInboxWindowFilter,
};
use nodex_core_contracts::workspace::{
    PROJECT_WORKSPACE_CONTRACT_VERSION, ProjectWorkspaceIntent, ProjectWorkspacePageCreationTarget,
    ProjectWorkspaceRead, ProjectWorkspaceReadValue,
};
use nodex_core_contracts::{ModuleApplyRequest, StoreEpoch};
use nodex_core_protocol::ResponseEnvelope;
use nodex_core_protocol::client::connect_or_launch;
use serde_json::Value;

const PROJECT: &str = "019b1000-1000-7000-8000-000000000101";

struct CoreGuard(u32);
impl Drop for CoreGuard {
    fn drop(&mut self) {
        let _ = nodex_platform::process::terminate_process(self.0);
    }
}

fn nodex(home: &Path, cwd: &Path, args: &[&str], stdin: Option<&str>) -> Value {
    let mut process = cli_command()
        .arg("--json")
        .args(args)
        .env("NODEX_HOME", home)
        .current_dir(cwd)
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    if let Some(text) = stdin {
        process
            .stdin
            .take()
            .unwrap()
            .write_all(text.as_bytes())
            .unwrap();
    }
    let output = process.wait_with_output().unwrap();
    let envelope: Value = serde_json::from_slice(if output.status.success() {
        &output.stdout
    } else {
        &output.stderr
    })
    .unwrap_or_else(|error| {
        panic!(
            "{args:?}: {error}; stderr: {}",
            String::from_utf8_lossy(&output.stderr)
        )
    });
    assert_eq!(envelope["ok"], true, "{args:?}: {envelope}");
    envelope["result"].clone()
}

#[test]
fn command_line_sends_wait_in_the_follow_ups_of_their_project() {
    let directory = nodex_platform::test_support::tempdir().unwrap();
    let home = directory.path().join("profile");
    let workspace = directory.path().join("workspace");
    let elsewhere = directory.path().join("elsewhere");
    for path in [&home, &workspace, &elsewhere] {
        nodex_platform::private_fs::create_dir(path).unwrap();
    }
    let core_binary = Path::new(env!("CARGO_BIN_EXE_nodex"))
        .with_file_name(nodex_platform::process::executable_name("nodex-core"));
    let client = connect_or_launch(&home, "inbox-cli-integration", Some(&core_binary)).unwrap();
    let _guard = CoreGuard(client.handshake.generation.pid);
    let created = client
        .workspace_apply(
            None,
            ModuleApplyRequest {
                contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                operation_id: "inbox-cli:project".to_owned(),
                store_epoch: StoreEpoch(client.handshake.store_epoch.clone()),
                intent: ProjectWorkspaceIntent::CreateProject {
                    project_id: PROJECT.to_owned(),
                    name: "Search".to_owned(),
                    description: String::new(),
                    appearance: None,
                    source_roots: vec![workspace.to_string_lossy().into_owned()],
                    page_key_prefix: None,
                },
            },
        )
        .unwrap();
    assert!(matches!(created.0, ResponseEnvelope::Ok(_)));
    let created = client
        .workspace_apply(
            None,
            ModuleApplyRequest {
                contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                operation_id: "inbox-cli:page".to_owned(),
                store_epoch: StoreEpoch(client.handshake.store_epoch.clone()),
                intent: ProjectWorkspaceIntent::CreatePageFor {
                    target: ProjectWorkspacePageCreationTarget::Project {
                        project_id: PROJECT.to_owned(),
                    },
                    page_id: "019b1000-1000-7000-8000-000000000102".to_owned(),
                    document_id: "019b1000-1000-7000-8000-000000000103".to_owned(),
                    title: "Notes".to_owned(),
                },
            },
        )
        .unwrap();
    assert!(matches!(created.0, ResponseEnvelope::Ok(_)));
    let shown = nodex(
        &home,
        &workspace,
        &["page", "show", "019b1000-1000-7000-8000-000000000102"],
        None,
    );
    assert_eq!(shown["turn"]["actor"]["kind"], "none");
    assert_eq!(shown["turn"]["reason"], Value::Null);
    assert!(
        shown["turn"]["episode"]
            .as_str()
            .is_some_and(|id| !id.is_empty())
    );
    let response = client
        .workspace_read(
            None,
            ProjectWorkspaceRead::PageTurn {
                page_id: "019b1000-1000-7000-8000-000000000102".into(),
            },
        )
        .unwrap();
    let ResponseEnvelope::Ok(snapshot) = response.0 else {
        panic!("Turn read");
    };
    let ProjectWorkspaceReadValue::PageTurn { turn, .. } = snapshot.value else {
        panic!("Turn value");
    };
    assert_eq!(shown["turn"], serde_json::to_value(turn).unwrap());

    let args = [
        "inbox",
        "send",
        "Benchmark search on the large fixture",
        "--title",
        "Search benchmark",
        "--idempotency-key",
        "inbox-cli-1",
    ];
    let sent = nodex(&home, &workspace, &args, None);
    assert_eq!(sent["project_id"], PROJECT);
    assert_eq!(sent["duplicate"], false);
    let replay = nodex(&home, &workspace, &args, None);
    assert_eq!(replay["duplicate"], true);
    assert_eq!(replay["page_id"], sent["page_id"]);

    let outside = nodex(
        &home,
        &elsewhere,
        &["inbox", "send"],
        Some("Try the new tokenizer\nOnly after the benchmark lands."),
    );
    assert_eq!(outside["project_id"], Value::Null);

    let follow_ups = |cwd: &Path, args: &[&str]| {
        let args = [&["inbox", "list", "--follow-ups"], args].concat();
        nodex(&home, cwd, &args, None)
    };
    let first = follow_ups(&workspace, &["--limit", "1"]);
    let cursor = first["next_cursor"].as_str().expect("a second follow-up");
    let next = follow_ups(&workspace, &["--limit", "1", "--cursor", cursor]);
    let listed = [&first["items"][0]["page_id"], &next["items"][0]["page_id"]];
    assert!(listed.contains(&&sent["page_id"]));
    assert!(listed.contains(&&outside["page_id"]));
    let library = follow_ups(&workspace, &["--library"]);
    assert_eq!(library["items"][0]["page_id"], outside["page_id"]);
    let scoped = follow_ups(&elsewhere, &["--project", PROJECT]);
    assert_eq!(scoped["items"][0]["page_id"], sent["page_id"]);
    let inbox = nodex(&home, &workspace, &["inbox", "list"], None);
    assert_eq!(inbox["items"], serde_json::json!([]));

    let read = |scope: ProjectWorkspaceInboxScope| {
        let window = client
            .workspace_read(
                None,
                ProjectWorkspaceRead::InboxWindow {
                    scope,
                    filter: ProjectWorkspaceInboxWindowFilter::FollowUps,
                    window: CollectionWindowRequest {
                        after: None,
                        first: Some(10),
                    },
                },
            )
            .unwrap();
        let ResponseEnvelope::Ok(snapshot) = window.0 else {
            panic!("Follow-ups window")
        };
        let ProjectWorkspaceReadValue::InboxWindow { items } = snapshot.value else {
            panic!("Follow-ups window value")
        };
        items
            .items
            .into_iter()
            .map(|item| (item.title, item.body, item.source))
            .collect::<Vec<_>>()
    };
    // Sent from outside every Project, the message waits in the Library's Follow-ups.
    // The stream returns canonical Nodex Markdown: consecutive message lines share a Block.
    assert_eq!(
        read(ProjectWorkspaceInboxScope::Library),
        vec![(
            "Try the new tokenizer".to_owned(),
            "Try the new tokenizer\nOnly after the benchmark lands.".to_owned(),
            ProjectWorkspaceInboxSource::CommandLine {
                project_id: None,
                label: "Command line".into(),
            },
        )]
    );
    // Sent from the Project's folder, it waits in that Project's own.
    assert_eq!(
        read(ProjectWorkspaceInboxScope::Project {
            project_id: PROJECT.into(),
        }),
        vec![(
            "Search benchmark".to_owned(),
            "Benchmark search on the large fixture".to_owned(),
            ProjectWorkspaceInboxSource::CommandLine {
                project_id: Some(PROJECT.into()),
                label: "Command line".into(),
            },
        )]
    );
}

#[test]
fn deciding_in_a_plain_terminal_requires_a_managed_shell() {
    let result = cli_command()
        .args(["--json", "inbox", "decide", "test-page", "done"])
        .env_remove("NODEX_AGENT_ENDPOINT")
        .env_remove("NODEX_AGENT_CREDENTIAL")
        .output()
        .unwrap();
    assert!(!result.status.success());
    let envelope: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(envelope["error"]["code"], "IDENTITY_UNAUTHORIZED");
    assert!(
        envelope["error"]["message"]
            .as_str()
            .unwrap()
            .contains("managed Nodex shell")
    );
}
