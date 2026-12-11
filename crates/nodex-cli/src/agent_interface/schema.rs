//! Offline schemas reuse the exact Rust serialization types at each CLI boundary.
use std::collections::BTreeMap;

use nodex_core_contracts::{administration::*, database::*, document::*, library::*};
use serde_json::{Value, json};
use utoipa::ToSchema;

/// Return a self-contained JSON Schema. Recursive references remain local and resolvable.
pub(crate) fn document<T: ToSchema>() -> Value {
    let mut dependencies = Vec::new();
    T::schemas(&mut dependencies);
    let mut definitions = serde_json::Map::new();
    for (name, schema) in dependencies {
        definitions.insert(
            name,
            serde_json::to_value(schema).expect("schema serialization"),
        );
    }
    definitions.insert(
        T::name().into_owned(),
        serde_json::to_value(T::schema()).expect("schema serialization"),
    );
    let mut document = json!({
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$ref": format!("#/$defs/{}", T::name()),
        "$defs": definitions,
    });
    localize_references(&mut document);
    document
}

fn combine<const N: usize>(mut root: Value, dependencies: [Value; N]) -> Value {
    for dependency in dependencies {
        root["$defs"]
            .as_object_mut()
            .expect("root definitions")
            .extend(
                dependency["$defs"]
                    .as_object()
                    .expect("dependency definitions")
                    .clone(),
            );
    }
    root
}

fn localize_references(value: &mut Value) {
    match value {
        Value::Object(object) => {
            if let Some(Value::String(reference)) = object.get_mut("$ref") {
                *reference = reference.replace("#/components/schemas/", "#/$defs/");
            }
            for value in object.values_mut() {
                localize_references(value);
            }
        }
        Value::Array(values) => {
            for value in values {
                localize_references(value);
            }
        }
        _ => {}
    }
}

pub(super) fn result(path: &[&str]) -> Value {
    let mut schema = match path {
        ["discussions", "list"] => {
            document::<nodex_core_contracts::discussions::DiscussionWindow>()
        }
        ["discussions", "show"] => {
            document::<nodex_core_contracts::discussions::DiscussionDetail>()
        }
        ["discussions", _] => {
            document::<nodex_core_contracts::discussions::DiscussionCommandResult>()
        }
        ["automations", "list"] => combine(
            document::<
                nodex_core_contracts::collection::CollectionWindow<
                    nodex_core_contracts::automation::Automation,
                >,
            >(),
            [document::<nodex_core_contracts::automation::Automation>()],
        ),
        ["automations", "show"] => document::<nodex_core_contracts::automation::Automation>(),
        ["automations", _] => document::<crate::automations::AutomationMutationResult>(),
        ["sources", "list"] => document::<Vec<nodex_core_contracts::sources::Source>>(),
        ["sources", "status"] => document::<Vec<crate::sources::SourceStatus>>(),
        ["sources", "links"] => document::<nodex_core_contracts::sources::GitHubThreadLinks>(),
        ["sources", "triggers"] => document::<crate::sources::SourceTriggerWindow>(),
        ["sql", "schema"] => document::<nodex_core_contracts::sql::SqlSchema>(),
        ["visual", "check" | "snapshot"] => document::<crate::visual::VisualResult>(),
        ["sql", "query"] => document::<nodex_core_contracts::sql::SqlResult>(),
        ["capabilities"] => document::<super::AgentCapabilitiesV1>(),
        ["setup"] | ["skills", _] => document::<crate::skills::install::SkillOperationResult>(),
        ["ls"] => document::<crate::browse::BrowseOutput>(),
        ["search"] => document::<crate::search::SearchOutput>(),
        ["page", "properties", "prepare-batch"] => document::<crate::selection_batch::BatchEdits>(),
        ["page", "properties", "set"] => document::<crate::page_properties::PropertySetResult>(),
        ["page", "properties", "apply"] => {
            document::<crate::page_properties::PropertyBatchReceipt>()
        }
        ["data-source", "configure"] => combine(
            document::<crate::runtime::CompactReceipt<DatabaseCommitValue, DatabaseReceipt>>(),
            [
                document::<DatabaseCommitValue>(),
                document::<DatabaseReceipt>(),
            ],
        ),
        ["page", "create-batch"] => document::<crate::page_batch::PageBatchOutput>(),
        ["context"] => document::<crate::runtime::ContextOutput>(),
        ["serve", "init"] => document::<crate::serve::HostInitResult>(),
        ["serve", "start" | "status"] => document::<crate::serve::HostStatus>(),
        ["serve", "invite"] => document::<nodex_core_contracts::team::InviteResponse>(),
        ["serve", "devices"] => document::<Vec<nodex_core_contracts::team::MemberDevice>>(),
        ["serve", "revoke"] => document::<bool>(),
        ["serve", "members"] => document::<Vec<Member>>(),
        ["serve" | "space", "rename"] => document::<nodex_core_contracts::team::SpaceName>(),
        ["serve" | "space", "display-name"] => document::<Member>(),
        ["space", "listen"] => document::<nodex_core_contracts::team::ListenerInfo>(),
        ["space", "invite"] => document::<nodex_core_contracts::team::InviteResponse>(),
        ["space", "revoke" | "revoke-device" | "remove-member"] => document::<bool>(),
        ["space", "remote-access", "on"] => document::<nodex_core_contracts::team::ListenerInfo>(),
        ["space", "remote-access", "off" | "status"] => {
            document::<nodex_core_contracts::team::RemoteAccessState>()
        }
        ["space", "link-device"] => document::<nodex_core_contracts::team::DeviceLinkOffer>(),
        ["space", "members"] => document::<Vec<Member>>(),
        ["space", "devices"] => document::<Vec<nodex_core_contracts::team::MemberDevice>>(),
        ["work", "holds"] => document::<Vec<nodex_core_contracts::workspace::ExecutionHold>>(),
        ["work", "pause"] | ["work", "resume"] => document::<crate::work::WorkHoldChange>(),
        ["members", "list"] => document::<Vec<Member>>(),
        ["members", "me"] => document::<Member>(),
        ["tree"] => document::<crate::runtime::TreeRoot>(),
        ["read"] => document::<crate::deeplink::LinkedPage<LibraryPageProjectionFile>>(),
        ["page", "show"] => document::<crate::runtime::PageShowResult>(),
        ["page", "prepare"] => document::<LibraryPageOperationPreparation>(),
        ["sed"] => document::<crate::runtime::SedOutput>(),
        ["docs", "markdown"] => document::<String>(),
        ["rg"] => document::<ProcessResult>(),
        ["open", _] => document::<crate::open::OpenResult>(),
        ["patch"] | ["page", "insert" | "replace" | "rename"] | ["block", _] => {
            document::<crate::page_mutation::SemanticMutationResult>()
        }
        ["page", "accept"] => document::<crate::page_lifecycle::PageAcceptanceResult>(),
        ["page", "create"] => document::<crate::page_lifecycle::PageCreationResult>(),
        ["page", "move"] => document::<crate::page_lifecycle::PageMoveOutput>(),
        ["page", "duplicate"] => document::<crate::page_lifecycle::PageCopyResult>(),
        ["page", "delete"] => document::<crate::page_lifecycle::PageDeletionResult>(),
        ["page", "file", "list"] => {
            document::<nodex_core_contracts::library::LibraryPageFileInventory>()
        }
        ["page", "file", "read"] => document::<crate::page_files::PageFileDownloadResult>(),
        ["import", "preview"] => document::<nodex_core_contracts::library::ImportPreview>(),
        ["import", "list"] => document::<Vec<nodex_core_contracts::library::ImportSummary>>(),
        ["import", "show"] => document::<nodex_core_contracts::library::ImportReport>(),
        ["import", _] => document::<nodex_core_contracts::library::ImportSummary>(),
        ["file", "read"] => document::<crate::files::FileDownloadResult>(),
        ["file", _] | ["page", "file", _] => document::<crate::files::FileMutationResult>(),
        ["history"] => document::<LibraryPageHistoryPage>(),
        ["inbox", "send"] => document::<crate::inbox::InboxSendResult>(),
        ["backup", "list"] => document::<crate::runtime::BackupListOutput>(),
        ["backup", "create"] => combine(
            document::<
                crate::runtime::CompactReceipt<
                    StoreAdministrationCommitValue,
                    StoreAdministrationReceipt,
                >,
            >(),
            [
                document::<StoreAdministrationCommitValue>(),
                document::<StoreAdministrationReceipt>(),
            ],
        ),
        ["profile", "clone"] => document::<nodex_profile::ProfileCloneReceipt>(),
        ["profile", "check"] => document::<nodex_profile::ProfileStoreCheck>(),
        ["doctor"] => document::<crate::runtime::DoctorOutput>(),
        ["draft", "create"] => document::<crate::draft::DraftWorkspaceResult>(),
        ["draft", "diff"] => document::<crate::draft::DraftDiffResult>(),
        ["draft", "discard"] => document::<crate::draft::DraftDiscardResult>(),
        ["draft", "apply"] => draft_apply_schema(),
        ["service", _] => document::<crate::service::ServiceReport>(),
        _ => panic!("missing typed result schema for {}", path.join(" ")),
    };
    prune_definitions(&mut schema);
    schema
}

/// Keep only reachable definitions so one command's help never carries unrelated contracts.
fn prune_definitions(schema: &mut Value) {
    let mut pending = Vec::new();
    let mut reachable = std::collections::BTreeSet::new();
    let mut root = schema.clone();
    root.as_object_mut().expect("schema object").remove("$defs");
    collect_references(&root, &mut pending);
    while let Some(name) = pending.pop() {
        if !reachable.insert(name.clone()) {
            continue;
        }
        if let Some(definition) = schema["$defs"].get(&name) {
            collect_references(definition, &mut pending);
        }
    }
    schema["$defs"]
        .as_object_mut()
        .expect("definitions")
        .retain(|name, _| reachable.contains(name));
}

fn collect_references(value: &Value, output: &mut Vec<String>) {
    match value {
        Value::Object(object) => {
            if let Some(Value::String(reference)) = object.get("$ref")
                && let Some(name) = reference.strip_prefix("#/$defs/")
            {
                output.push(name.to_owned());
            }
            for child in object.values() {
                collect_references(child, output);
            }
        }
        Value::Array(values) => {
            for child in values {
                collect_references(child, output);
            }
        }
        _ => {}
    }
}

#[derive(serde::Serialize, ToSchema)]
pub(crate) struct ProcessResult {
    pub stdout: String,
    pub exit_status: i32,
}

fn draft_apply_schema() -> Value {
    let mut schema = combine(
        document::<crate::page_mutation::SemanticMutationResult>(),
        [
            document::<crate::draft::DraftApplicationIdentity>(),
            document::<crate::draft::DraftNoChangeResult>(),
        ],
    );
    schema.as_object_mut().expect("schema").remove("$ref");
    schema["anyOf"] = json!([
        { "allOf": [{ "$ref": "#/$defs/SemanticMutationResult" }, { "$ref": "#/$defs/DraftApplicationIdentity" }] },
        { "$ref": "#/$defs/DraftNoChangeResult" }
    ]);
    schema
}

pub(super) fn payloads(path: &[&str]) -> BTreeMap<String, Value> {
    match path {
        ["discussions", "list"] => BTreeMap::from([(
            "--cursor".into(),
            document::<nodex_core_contracts::discussions::DiscussionCursor>(),
        )]),
        ["discussions", "create"] => BTreeMap::from([
            (
                "--ask-agent-json".into(),
                document::<nodex_core_contracts::discussions::DiscussionAskAgent>(),
            ),
            (
                "--anchor-json".into(),
                document::<nodex_core_contracts::discussions::DiscussionAnchor>(),
            ),
            (
                "--text-range-json".into(),
                document::<nodex_core_contracts::discussions::DiscussionTextRange>(),
            ),
        ]),
        ["discussions", "reply"] => BTreeMap::from([
            (
                "--ask-agent-json".into(),
                document::<nodex_core_contracts::discussions::DiscussionAskAgent>(),
            ),
            (
                "--evidence-json".into(),
                document::<Vec<nodex_core_contracts::discussions::DiscussionEvidence>>(),
            ),
        ]),

        ["automations", "create" | "update"] => BTreeMap::from([(
            "--file".into(),
            document::<nodex_core_contracts::automation::AutomationInput>(),
        )]),
        ["data-source", "configure"] => BTreeMap::from([(
            "--input".into(),
            document::<nodex_core_contracts::database_configuration::DatabaseConfigurationScript>(),
        )]),
        ["page", "properties", "set"] => BTreeMap::from([
            (
                "PageIds".into(),
                combine(
                    document::<crate::input_document::InputDocument<Vec<String>>>(),
                    [document::<Vec<String>>()],
                ),
            ),
            (
                "SqlSelection".into(),
                combine(
                    document::<crate::selection_batch::SelectionInput>(),
                    [document::<nodex_core_contracts::sql::SqlResult>()],
                ),
            ),
        ]),
        ["page", "properties", "prepare-batch"] => BTreeMap::from([
            (
                "--values".into(),
                document::<BTreeMap<String, DatabasePropertyValueInput>>(),
            ),
            (
                "--set value".into(),
                document::<DatabasePropertyValueInput>(),
            ),
            (
                "--selection".into(),
                combine(
                    document::<crate::selection_batch::SelectionInput>(),
                    [document::<nodex_core_contracts::sql::SqlResult>()],
                ),
            ),
        ]),
        ["page", "properties", "apply"] => BTreeMap::from([(
            "--input".into(),
            combine(
                document::<crate::page_properties::PropertyApplyDocument>(),
                [document::<crate::page_properties::PropertyApplyInput>()],
            ),
        )]),
        ["page", "create-batch"] => BTreeMap::from([(
            "--input".into(),
            document::<crate::page_batch::PageBatchInput>(),
        )]),
        ["block", "insert"] => BTreeMap::from([(
            "--block-json".into(),
            document::<DocumentSemanticBlockDraft>(),
        )]),
        ["block", "update"] => BTreeMap::from([(
            "--patch-json".into(),
            document::<DocumentBlockUpdatePatch>(),
        )]),
        ["history"] => {
            BTreeMap::from([("--before".into(), document::<LibraryPageHistoryCursor>())])
        }
        _ => BTreeMap::new(),
    }
}

pub(super) fn payload_names(path: &[&str]) -> Vec<String> {
    let mut names = std::collections::BTreeSet::new();
    for (argument, schema) in payloads(path) {
        names.insert(argument);
        if let Some(definitions) = schema["$defs"].as_object() {
            names.extend(definitions.keys().cloned());
        }
    }
    names.into_iter().collect()
}

pub(super) fn named_payload(path: &[&str], name: &str) -> Option<Value> {
    let mut schemas = payloads(path);
    if let Some(mut schema) = schemas.remove(name) {
        prune_definitions(&mut schema);
        return Some(schema);
    }
    let mut schema = schemas
        .into_values()
        .find(|schema| schema["$defs"].get(name).is_some())?;
    schema["$ref"] = Value::String(format!("#/$defs/{name}"));
    prune_definitions(&mut schema);
    Some(schema)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::de::DeserializeOwned;

    #[test]
    fn every_published_schema_compiles_with_only_local_references() {
        for command in super::super::COMMANDS {
            let result = result(command.path);
            assert_local_references(&result, &result, &command.path.join(" "));
            jsonschema::validator_for(&result).unwrap_or_else(|error| {
                panic!("{} result schema: {error}", command.path.join(" "))
            });
            for (argument, payload) in payloads(command.path) {
                assert_local_references(&payload, &payload, &command.path.join(" "));
                jsonschema::validator_for(&payload).unwrap_or_else(|error| {
                    panic!(
                        "{} {argument} payload schema: {error}",
                        command.path.join(" ")
                    )
                });
            }
        }
    }

    fn assert_local_references(root: &Value, value: &Value, label: &str) {
        match value {
            Value::Object(object) => {
                if let Some(Value::String(reference)) = object.get("$ref") {
                    let pointer = reference
                        .strip_prefix('#')
                        .expect("offline local reference");
                    assert!(
                        root.pointer(pointer).is_some(),
                        "{label}: unresolved {reference}"
                    );
                }
                for value in object.values() {
                    assert_local_references(root, value, label);
                }
            }
            Value::Array(values) => {
                for value in values {
                    assert_local_references(root, value, label);
                }
            }
            _ => {}
        }
    }

    #[test]
    fn profile_clone_schema_validates_store_provenance_and_optional_execution() {
        let schema = result(&["profile", "clone"]);
        let validator = jsonschema::validator_for(&schema).expect("Profile clone schema");
        let receipt = json!({
            "version": 6,
            "sourceProfileFingerprint": "source",
            "backupIntegrityEvidenceVersion": 1,
            "missingManagedAssetCount": 0,
            "backupId": "backup",
            "backupCreatedAt": "2026-09-22T00:00:00Z",
            "clonedAt": "2026-09-22T01:00:00Z",
            "storeSchemaVersion": 1,
            "sourceStoreEpoch": "source-epoch",
            "storeEpoch": "clone-epoch",
            "profileId": "profile",
            "libraryId": "library",
            "execution": {
                "capturedAt": "2026-09-22T01:00:00Z",
                "databaseBytes": 4096,
                "attachmentFiles": 1,
                "attachmentBytes": 100
            }
        });
        let typed: nodex_profile::ProfileCloneReceipt =
            serde_json::from_value(receipt.clone()).expect("typed Profile receipt");
        let serialized = serde_json::to_value(typed).unwrap();
        assert!(validator.is_valid(&serialized));
        let mut incomplete = serialized.clone();
        incomplete.as_object_mut().unwrap().remove("profileId");
        assert!(
            !validator.is_valid(&incomplete),
            "Store provenance is required"
        );
        let mut without_execution = serialized.clone();
        without_execution["execution"] = Value::Null;
        assert!(validator.is_valid(&without_execution));
        let mut invalid = serialized;
        invalid["execution"]["databaseBytes"] = json!("one");
        assert!(!validator.is_valid(&invalid));
    }

    #[test]
    fn payload_schemas_agree_with_the_real_decoders() {
        assert_decoder::<DocumentSemanticBlockDraft>(json!({
            "local_id": "note", "block_type": "paragraph", "props": {},
            "content": {"kind": "absent"}, "children": []
        }));
        assert_decoder::<DocumentBlockUpdatePatch>(
            json!({"content": {"kind": "absent"}, "unset_content": false}),
        );
        assert_decoder::<DatabaseDataSourceQuery>(json!({
            "filter": {"kind": "group", "operator": "and", "children": []}, "sort": []
        }));
        assert_decoder::<crate::page_properties::PropertyApplyInput>(json!({"edits": [{
            "address": {"page_id": "page", "data_source_id": "source", "property_id": "status"},
            "edit": {"kind": "replace", "expected_value_revision": 0, "value": {"kind": "select", "option_id": "done"}}
        }]}));
        assert_decoder::<crate::page_batch::PageBatchInput>(json!({
            "destination": {"kind": "page", "page_id": "parent"},
            "pages": [{"title_markdown": "Agenda", "markdown": "Discussion"}]
        }));
    }

    fn assert_decoder<T: DeserializeOwned + ToSchema>(valid: Value) {
        let schema = document::<T>();
        let validator = jsonschema::validator_for(&schema).expect("compile payload schema");
        serde_json::from_value::<T>(valid.clone())
            .unwrap_or_else(|error| panic!("{}: {error}", T::name()));
        assert!(
            validator.is_valid(&valid),
            "{}: {:?}",
            T::name(),
            validator.iter_errors(&valid).collect::<Vec<_>>()
        );
        let mut unknown = valid;
        unknown["unexpected_input"] = json!(true);
        assert!(serde_json::from_value::<T>(unknown.clone()).is_err());
        assert!(
            !validator.is_valid(&unknown),
            "{} schema must reject unknown fields",
            T::name()
        );
        assert!(serde_json::from_value::<T>(Value::Null).is_err());
        assert!(!validator.is_valid(&Value::Null));
    }
}
