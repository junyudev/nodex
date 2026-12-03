mod support;

use support::cli_command;

use std::fs;

use serde_json::Value;

#[test]
fn capabilities_succeeds_without_resolving_a_profile_or_starting_core() {
    let temp = nodex_platform::test_support::tempdir().expect("temporary HOME");
    let unavailable_home = temp.path().join("must-not-be-created");
    let output = cli_command()
        .args([
            "--expect-profile",
            "missing-profile",
            "--project",
            "missing-project",
            "--json",
            "capabilities",
        ])
        .current_dir(temp.path())
        .env("HOME", temp.path())
        .env("NODEX_HOME", &unavailable_home)
        .output()
        .expect("run nodex capabilities");

    assert!(
        output.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let envelope: Value = serde_json::from_slice(&output.stdout).expect("JSON envelope");
    assert_eq!(envelope["version"], 1);
    assert_eq!(envelope["ok"], true);
    assert_eq!(envelope["result"]["schemaVersion"], 1);
    assert_eq!(envelope["result"]["agentApi"]["minimumRevision"], 1);
    assert_eq!(envelope["result"]["agentApi"]["maximumRevision"], 1);
    assert_eq!(
        envelope["result"]["bundle"]["status"],
        Value::String("unavailable".into())
    );
    assert!(
        !unavailable_home.exists(),
        "capabilities must not resolve or create NODEX_HOME"
    );
    assert!(
        fs::read_dir(temp.path())
            .expect("temporary HOME")
            .all(|entry| entry.expect("entry").path() != unavailable_home)
    );
}

#[test]
fn capabilities_report_the_markdown_revision_that_docs_describe() {
    let run = |args: &[&str]| {
        let output = cli_command().args(args).output().expect("run nodex");
        assert!(output.status.success());
        output.stdout
    };
    let envelope: Value =
        serde_json::from_slice(&run(&["--json", "capabilities"])).expect("JSON envelope");
    let revision = envelope["result"]["formats"]["markdownRevision"]
        .as_u64()
        .expect("Nodex Markdown revision");
    let docs = String::from_utf8(run(&["docs", "markdown"])).expect("UTF-8 docs");
    let described = docs
        .split_once("revision: `")
        .and_then(|(_, rest)| rest.split_once('`'))
        .map(|(value, _)| value)
        .expect("docs name their revision");
    assert_eq!(described, revision.to_string());
}

#[test]
fn top_level_help_points_to_desktop_tools_in_chat() {
    let output = cli_command()
        .arg("--help")
        .output()
        .expect("run nodex --help");
    assert!(output.status.success());
    let help = String::from_utf8(output.stdout).expect("text help");
    let signpost = help.trim_end().lines().last().expect("help footer");
    assert!(signpost.contains("`node_repl` MCP server"));
    assert!(signpost.contains("Browser skill"));
}

#[test]
fn every_leaf_exposes_machine_readable_help_without_core() {
    let output = cli_command()
        .args(["--json", "page", "move", "--help"])
        .output()
        .expect("run machine help");

    assert!(output.status.success());
    let document: Value = serde_json::from_slice(&output.stdout).expect("machine help JSON");
    assert_eq!(document["schemaVersion"], 4);
    assert_eq!(document["command"], "nodex page move");
    assert_eq!(document["capability"], "pageWrite");
    assert_eq!(document["effect"], "write");
    assert_eq!(document["resultSchemaRevision"], 3);
}

#[test]
fn actual_offline_results_and_errors_obey_the_published_schemas() {
    let directory = nodex_platform::test_support::tempdir().expect("isolated directory");
    let nonexistent_home = directory.path().join("must-not-exist");
    let invoke = |args: &[&str]| {
        cli_command()
            .args(args)
            .env("HOME", directory.path())
            .env("NODEX_HOME", &nonexistent_home)
            .current_dir(directory.path())
            .output()
            .expect("invoke CLI")
    };
    for command in ["capabilities", "docs"] {
        let path = if command == "docs" {
            vec!["docs", "markdown"]
        } else {
            vec![command]
        };
        let mut help_args = vec!["--json"];
        help_args.extend_from_slice(&path);
        help_args.extend(["--help-schema", "all"]);
        let help_output = invoke(&help_args);
        assert!(
            help_output.status.success(),
            "{}",
            String::from_utf8_lossy(&help_output.stderr)
        );
        let help: Value = serde_json::from_slice(&help_output.stdout).expect("help document");
        let validator = jsonschema::validator_for(&help["resultSchema"]).expect("result schema");
        let mut args = vec!["--json"];
        args.extend_from_slice(&path);
        let output = invoke(&args);
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let envelope: Value = serde_json::from_slice(&output.stdout).expect("output envelope");
        validator
            .validate(&envelope["result"])
            .expect("actual output matches schema");
        assert!(!validator.is_valid(&serde_json::json!(42)));
        let mut invalid_args = args;
        invalid_args.push("--unknown-option");
        let failed = invoke(&invalid_args);
        assert_eq!(failed.status.code(), Some(2));
        assert!(failed.stdout.is_empty());
        let error: Value = serde_json::from_slice(&failed.stderr).expect("error envelope");
        jsonschema::validator_for(&help["errorSchema"])
            .expect("error schema")
            .validate(&error)
            .expect("actual error matches schema");
    }
    assert!(
        !nonexistent_home.exists(),
        "help, docs, and invalid inputs must not start Core"
    );
}

#[test]
fn query_help_is_progressive_and_schema_selection_is_offline() {
    let home = nodex_platform::test_support::tempdir().unwrap();
    let nonexistent = home.path().join("no-core");
    let invoke = |args: &[&str]| {
        cli_command()
            .args(args)
            .env("NODEX_HOME", &nonexistent)
            .output()
            .unwrap()
    };
    for path in [["sql", "query"], ["sql", "schema"]] {
        let concise = invoke(&[path[0], path[1], "--json", "--help"]);
        assert!(
            concise.status.success(),
            "{}",
            String::from_utf8_lossy(&concise.stderr)
        );
        assert!(
            concise.stdout.len() < 8192,
            "ordinary help exceeded its 8 KiB context budget: {}",
            concise.stdout.len()
        );
        let guide: Value = serde_json::from_slice(&concise.stdout).unwrap();
        assert!(guide.get("resultSchema").is_none());
        assert!(guide.get("payloadSchemas").is_none());
        assert!(!guide["schemaHelp"].as_str().unwrap().is_empty());
        assert!(guide["examples"].as_array().unwrap().len() >= 2);
        let full = invoke(&[path[0], path[1], "--help-schema", "result"]);
        assert!(full.status.success());
        let full: Value = serde_json::from_slice(&full.stdout).unwrap();
        jsonschema::validator_for(&full["resultSchema"]).unwrap();
        assert!(full.get("payloadSchemas").is_none());
        let text = invoke(&[path[0], path[1], "--help"]);
        let text = String::from_utf8(text.stdout).unwrap();
        for example in guide["examples"].as_array().unwrap() {
            assert!(
                text.contains(example.as_str().unwrap()),
                "human and machine examples disagree"
            );
        }
    }
    let input = invoke(&["page", "properties", "prepare-batch", "--help-schema=input"]);
    assert!(input.status.success());
    let input: Value = serde_json::from_slice(&input.stdout).unwrap();
    let validator = jsonschema::validator_for(&input["payloadSchemas"]["--set value"]).unwrap();
    assert!(validator.is_valid(&serde_json::json!({"kind":"number","value":2})));
    assert!(!validator.is_valid(&serde_json::json!({"kind":"number","value":"two"})));
    assert!(input.get("resultSchema").is_none());
    let invalid = invoke(&["sql", "query", "--help-schema", "bogus"]);
    assert_eq!(invalid.status.code(), Some(2));
    let error: Value = serde_json::from_slice(&invalid.stderr).unwrap();
    assert_eq!(error["error"]["details"]["argument"], "--help-schema");
    assert!(!nonexistent.exists());
}

#[test]
fn page_help_points_to_trash_and_lists_named_payload_schemas() {
    let directory = nodex_platform::test_support::tempdir().unwrap();
    let home = directory.path().join("no-core");
    let invoke = |args: &[&str]| {
        cli_command()
            .arg("--home")
            .arg(&home)
            .args(args)
            .output()
            .unwrap()
    };
    for format in ["--json", "--output-format=text"] {
        let unknown = invoke(&[format, "page", "archive", "--help"]);
        assert_eq!(unknown.status.code(), Some(2));
        assert!(String::from_utf8_lossy(&unknown.stderr).contains("nodex page delete"));
    }
    let list = invoke(&["page", "properties", "apply", "--help-schema", "names"]);
    assert!(list.status.success(), "{:?}", list.stderr);
    let names: Vec<String> = serde_json::from_slice(&list.stdout).unwrap();
    assert!(names.iter().any(|name| name == "DatabasePropertyValueEdit"));
    let one = invoke(&[
        "page",
        "properties",
        "apply",
        "--help-schema",
        "input:DatabasePropertyValueEdit",
    ]);
    assert!(one.status.success(), "{:?}", one.stderr);
    let schema: Value = serde_json::from_slice(&one.stdout).unwrap();
    assert!(schema["$schema"].is_string());
    assert!(
        one.stdout
            .windows(b"replace_one_relation".len())
            .any(|part| part == b"replace_one_relation")
    );
}

#[test]
fn property_set_teaches_the_corrected_positional_invocation_offline() {
    let directory = nodex_platform::test_support::tempdir().unwrap();
    let home = directory.path().join("no-core");
    let output = cli_command()
        .args([
            "--json",
            "page",
            "properties",
            "set",
            "NODEX-4",
            "Status",
            "done",
        ])
        .env("NODEX_HOME", &home)
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert!(
        String::from_utf8_lossy(&output.stderr)
            .contains("nodex page properties set NODEX-4 --set Status=done")
    );
    assert!(!home.exists());
}
