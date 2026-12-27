#![forbid(unsafe_code)]

pub mod document_module_wire;

use nodex_core_contracts::{
    AddressReset, AddressResetReason, ApplyResponse, AuthorizedDeliveryPacket,
    AuthorizedRecipientLease, CORE_EVENT_VERSION, CoreError, DeliveryAddress, ModuleApplyRequest,
    ModuleContractVersion, ModuleName, ModuleReadRequest, ModuleReadSnapshot, StoreEpoch,
    StreamCheckpoint,
    administration::{
        StoreAdministrationCommitValue, StoreAdministrationIntent, StoreAdministrationRead,
        StoreAdministrationReadValue, StoreAdministrationReceipt,
    },
    automation::{
        AutomationCommitValue, AutomationIntent, AutomationRead, AutomationReadValue,
        AutomationReceipt,
    },
    database::{
        DatabaseCommitValue, DatabaseIntent, DatabaseRead, DatabaseReadValue, DatabaseReceipt,
    },
    document::{
        OwnedDocumentCommitValue, OwnedDocumentEvent, OwnedDocumentIntent, OwnedDocumentRead,
        OwnedDocumentReadValue, OwnedDocumentReceipt,
    },
    library::{
        LibraryCommitValue, LibraryIntent, LibraryRead, LibraryReadValue, LibraryReceipt,
        PreparedBlobReceipt,
    },
    workspace::{
        AppToolOperationIdentity, AppToolOperationRequest, ProjectWorkspaceCommitValue,
        ProjectWorkspaceIntent, ProjectWorkspaceRead, ProjectWorkspaceReadValue,
        ProjectWorkspaceReceipt,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use utoipa::{IntoParams, OpenApi, ToSchema};

pub use nodex_store_format::{
    CURRENT_STORE_SCHEMA_FINGERPRINT, CURRENT_STORE_VERSION, MIN_SUPPORTED_STORE_REVISION,
    STORE_LINEAGE,
};

pub const TRANSPORT_PROTOCOL_MIN: u32 = 14;
pub const TRANSPORT_PROTOCOL_MAX: u32 = 14;
pub const MAX_FILE_BLOB_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_MANAGED_BLOB_BYTES: usize = nodex_core_contracts::MAX_MANAGED_BLOB_BYTES as usize;
pub const COMPATIBILITY_MANIFEST_VERSION: u32 = 1;
/// Carries a Core-issued Agent attribution credential on content requests.
pub const AGENT_ATTRIBUTION_HEADER: &str = "x-nodex-agent-attribution";
pub const MAX_ORDINARY_JSON_REQUEST_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_ORDINARY_JSON_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_EVENT_FRAME_BYTES: usize =
    nodex_core_contracts::document::MAX_CANVAS_MUTATION_EVENT_BYTES;
/// Maximum decoded UTF-8 size of one JSON string on the Document transport.
///
/// This is also the public Page body input bound: JSON escaping may make the
/// encoded request substantially larger than the decoded string.
pub const MAX_DOCUMENT_JSON_STRING_BYTES: usize = 8 * 1024 * 1024;
/// Maximum encoded JSON body accepted by a Document HTTP endpoint.
pub const MAX_DOCUMENT_JSON_REQUEST_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_DOCUMENT_RESPONSE_BYTES: usize =
    MAX_ORDINARY_JSON_RESPONSE_BYTES + MAX_DOCUMENT_JSON_STRING_BYTES + 8;
pub const MIN_REQUEST_DEADLINE_MS: u64 = 250;
pub const MAX_REQUEST_DEADLINE_MS: u64 = 5 * 60_000;
pub const INTERACTIVE_REQUEST_DEADLINE_MS: u64 = 20_000;
pub const BACKGROUND_REQUEST_DEADLINE_MS: u64 = 60_000;
pub const MAINTENANCE_REQUEST_DEADLINE_MS: u64 = 120_000;

#[derive(Clone, Debug, Deserialize, Eq, IntoParams, PartialEq, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct PrepareFileBlobQuery {
    pub operation_id: String,
    pub store_epoch: String,
    pub idempotency_slot: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, IntoParams, PartialEq, Serialize, ToSchema)]
#[into_params(parameter_in = Query)]
pub struct ReadFileBlobQuery {
    #[serde(flatten)]
    pub source: nodex_core_contracts::library::LibraryFileReadSource,
    pub version: Option<i64>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct CoreTransportBudgets {
    pub document_metadata_bytes: u64,
    pub document_content_bytes: u64,
    pub document_state_vector_bytes: u64,
    pub document_update_bytes: u64,
    pub recovery_bundle_bytes: u64,
    pub recovery_manifest_bytes: u64,
    pub recovery_manifest_depth: u64,
    pub recovery_manifest_nodes: u64,
    pub recovery_sections: u64,
    pub recovery_export_bytes: u64,
    pub recovery_preview_bytes: u64,
    pub ordinary_json_request_bytes: u64,
    pub ordinary_json_response_bytes: u64,
    pub event_frame_bytes: u64,
    pub document_json_request_bytes: u64,
    pub document_response_bytes: u64,
    pub file_blob_bytes: u64,
    pub managed_blob_bytes: u64,
    pub request_deadline_min_ms: u64,
    pub request_deadline_max_ms: u64,
    pub interactive_request_deadline_ms: u64,
    pub background_request_deadline_ms: u64,
    pub maintenance_request_deadline_ms: u64,
}

pub const CORE_TRANSPORT_BUDGETS: CoreTransportBudgets = CoreTransportBudgets {
    document_metadata_bytes: document_module_wire::METADATA_BYTES as u64,
    document_content_bytes: document_module_wire::CONTENT_BYTES as u64,
    document_state_vector_bytes: document_module_wire::STATE_VECTOR_BYTES as u64,
    document_update_bytes: document_module_wire::UPDATE_BYTES as u64,
    recovery_bundle_bytes: nodex_core_contracts::document::MAX_RECOVERY_BUNDLE_BYTES as u64,
    recovery_manifest_bytes: nodex_core_contracts::document::MAX_RECOVERY_MANIFEST_BYTES as u64,
    recovery_manifest_depth: nodex_core_contracts::document::MAX_RECOVERY_MANIFEST_DEPTH as u64,
    recovery_manifest_nodes: nodex_core_contracts::document::MAX_RECOVERY_MANIFEST_NODES as u64,
    recovery_sections: nodex_core_contracts::document::MAX_RECOVERY_SECTIONS as u64,
    recovery_export_bytes: nodex_core_contracts::document::MAX_RECOVERY_EXPORT_BYTES as u64,
    recovery_preview_bytes: nodex_core_contracts::document::MAX_RECOVERY_PREVIEW_BYTES as u64,
    ordinary_json_request_bytes: MAX_ORDINARY_JSON_REQUEST_BYTES as u64,
    ordinary_json_response_bytes: MAX_ORDINARY_JSON_RESPONSE_BYTES as u64,
    event_frame_bytes: MAX_EVENT_FRAME_BYTES as u64,
    document_json_request_bytes: MAX_DOCUMENT_JSON_REQUEST_BYTES as u64,
    document_response_bytes: MAX_DOCUMENT_RESPONSE_BYTES as u64,
    file_blob_bytes: MAX_FILE_BLOB_BYTES as u64,
    managed_blob_bytes: MAX_MANAGED_BLOB_BYTES as u64,
    request_deadline_min_ms: MIN_REQUEST_DEADLINE_MS,
    request_deadline_max_ms: MAX_REQUEST_DEADLINE_MS,
    interactive_request_deadline_ms: INTERACTIVE_REQUEST_DEADLINE_MS,
    background_request_deadline_ms: BACKGROUND_REQUEST_DEADLINE_MS,
    maintenance_request_deadline_ms: MAINTENANCE_REQUEST_DEADLINE_MS,
};

pub fn store_format(version: u32) -> Option<StoreFormatIdentity> {
    let format = nodex_store_format::published_store_format(version)?;
    Some(StoreFormatIdentity {
        lineage: STORE_LINEAGE.to_owned(),
        version,
        schema_fingerprint: format.schema_fingerprint.to_owned(),
    })
}

pub fn core_compatibility_manifest() -> CoreCompatibilityManifest {
    CoreCompatibilityManifest {
        manifest_version: COMPATIBILITY_MANIFEST_VERSION,
        transport: VersionRange {
            min: TRANSPORT_PROTOCOL_MIN,
            max: TRANSPORT_PROTOCOL_MAX,
        },
        event_versions: VersionRange::exact(CORE_EVENT_VERSION),
        modules: nodex_core_contracts::module_contract_manifest()
            .into_iter()
            .map(|entry| ModuleContractSupport {
                module: entry.module,
                versions: VersionRange::exact(entry.contract_version),
            })
            .collect(),
        store: StoreFormatSupport {
            readable: vec![store_format(CURRENT_STORE_VERSION).expect("current Store format")],
            migratable: nodex_store_format::PUBLISHED_STORE_FORMATS
                .iter()
                .filter(|format| format.revision != CURRENT_STORE_VERSION)
                .map(|format| store_format(format.revision).expect("published Store format"))
                .collect(),
            current: store_format(CURRENT_STORE_VERSION).expect("current Store format"),
        },
    }
}

pub fn core_client_requirements() -> CoreClientRequirements {
    CoreClientRequirements {
        transport: VersionRange {
            min: TRANSPORT_PROTOCOL_MIN,
            max: TRANSPORT_PROTOCOL_MAX,
        },
        event_version: CORE_EVENT_VERSION,
        modules: nodex_core_contracts::module_contract_manifest().to_vec(),
        accepted_store_formats: vec![
            store_format(CURRENT_STORE_VERSION).expect("current Store format"),
        ],
    }
}

pub fn canonical_manifest_digest(
    manifest: &CoreCompatibilityManifest,
) -> Result<String, CompatibilityMismatch> {
    validate_manifest(manifest)?;
    let encoded = serde_json::to_vec(manifest).map_err(|_| CompatibilityMismatch {
        axis: CompatibilityAxis::Manifest,
        required: "canonical JSON".to_owned(),
        offered: "unencodable manifest".to_owned(),
    })?;
    Ok(hex::encode(Sha256::digest(encoded)))
}

pub fn validate_manifest(
    manifest: &CoreCompatibilityManifest,
) -> Result<(), CompatibilityMismatch> {
    if manifest.manifest_version != COMPATIBILITY_MANIFEST_VERSION
        || !valid_range(manifest.transport)
        || !valid_range(manifest.event_versions)
    {
        return Err(CompatibilityMismatch {
            axis: CompatibilityAxis::Manifest,
            required: format!(
                "manifest version {COMPATIBILITY_MANIFEST_VERSION} with valid ranges"
            ),
            offered: format!("manifest version {}", manifest.manifest_version),
        });
    }
    let expected_modules = nodex_core_contracts::module_contract_manifest();
    if manifest.modules.len() != expected_modules.len()
        || manifest
            .modules
            .windows(2)
            .any(|entries| entries[0].module >= entries[1].module)
        || manifest
            .modules
            .iter()
            .any(|entry| !valid_range(entry.versions))
        || !manifest
            .modules
            .iter()
            .map(|entry| entry.module)
            .eq(expected_modules.iter().map(|entry| entry.module))
    {
        return Err(CompatibilityMismatch {
            axis: CompatibilityAxis::Manifest,
            required: "all Modules in canonical order with non-zero version ranges".to_owned(),
            offered: "invalid Module manifest".to_owned(),
        });
    }
    if !valid_store_support(&manifest.store) {
        return Err(CompatibilityMismatch {
            axis: CompatibilityAxis::Manifest,
            required: "canonical, unique Store format identities".to_owned(),
            offered: "invalid Store support".to_owned(),
        });
    }
    Ok(())
}

pub fn evaluate_compatibility(
    requirements: &CoreClientRequirements,
    manifest: &CoreCompatibilityManifest,
    actual_store_format: &StoreFormatIdentity,
) -> Result<(), Vec<CompatibilityMismatch>> {
    let mut mismatches = Vec::new();
    if let Err(mismatch) = validate_manifest(manifest) {
        mismatches.push(mismatch);
        return Err(mismatches);
    }
    if !valid_range(requirements.transport) || !requirements.transport.overlaps(manifest.transport)
    {
        mismatches.push(CompatibilityMismatch {
            axis: CompatibilityAxis::Transport,
            required: format!(
                "{}..={}",
                requirements.transport.min, requirements.transport.max
            ),
            offered: format!("{}..={}", manifest.transport.min, manifest.transport.max),
        });
    }
    if !manifest.event_versions.contains(requirements.event_version) {
        mismatches.push(CompatibilityMismatch {
            axis: CompatibilityAxis::Event,
            required: requirements.event_version.to_string(),
            offered: format!(
                "{}..={}",
                manifest.event_versions.min, manifest.event_versions.max
            ),
        });
    }
    if requirements.modules.len() != nodex_core_contracts::module_contract_manifest().len()
        || requirements
            .modules
            .windows(2)
            .any(|entries| entries[0].module >= entries[1].module)
    {
        mismatches.push(CompatibilityMismatch {
            axis: CompatibilityAxis::Module,
            required: "all Modules in canonical order".to_owned(),
            offered: "invalid client requirements".to_owned(),
        });
    } else {
        for required in &requirements.modules {
            let offered = manifest
                .modules
                .iter()
                .find(|entry| entry.module == required.module);
            if !offered.is_some_and(|entry| entry.versions.contains(required.contract_version)) {
                mismatches.push(CompatibilityMismatch {
                    axis: CompatibilityAxis::Module,
                    required: format!("{:?}={}", required.module, required.contract_version),
                    offered: offered.map_or_else(
                        || "missing".to_owned(),
                        |entry| format!("{}..={}", entry.versions.min, entry.versions.max),
                    ),
                });
            }
        }
    }
    if !requirements
        .accepted_store_formats
        .contains(actual_store_format)
        || (!manifest.store.readable.contains(actual_store_format)
            && manifest.store.current != *actual_store_format)
    {
        mismatches.push(CompatibilityMismatch {
            axis: CompatibilityAxis::Store,
            required: format_store_formats(&requirements.accepted_store_formats),
            offered: format_store_formats(std::slice::from_ref(actual_store_format)),
        });
    }
    if mismatches.is_empty() {
        Ok(())
    } else {
        Err(mismatches)
    }
}

pub fn replacement_is_forward_safe(
    incumbent: &CoreCompatibilityManifest,
    candidate: &CoreCompatibilityManifest,
    actual_store_format: &StoreFormatIdentity,
) -> Result<(), Vec<CompatibilityMismatch>> {
    let mut mismatches = Vec::new();
    if let Err(mismatch) = validate_manifest(candidate) {
        return Err(vec![mismatch]);
    }
    let candidate_reads_store = candidate.store.current == *actual_store_format
        || candidate.store.readable.contains(actual_store_format)
        || candidate.store.migratable.contains(actual_store_format);
    if !candidate_reads_store {
        mismatches.push(CompatibilityMismatch {
            axis: CompatibilityAxis::Store,
            required: format_store_formats(std::slice::from_ref(actual_store_format)),
            offered: format_store_formats(&candidate.store.readable),
        });
    }
    for incumbent_module in &incumbent.modules {
        let candidate_module = candidate
            .modules
            .iter()
            .find(|entry| entry.module == incumbent_module.module);
        if !candidate_module
            .is_some_and(|entry| entry.versions.max >= incumbent_module.versions.max)
        {
            mismatches.push(CompatibilityMismatch {
                axis: CompatibilityAxis::Module,
                required: format!(
                    "{:?}>={}",
                    incumbent_module.module, incumbent_module.versions.max
                ),
                offered: candidate_module.map_or_else(
                    || "missing".to_owned(),
                    |entry| entry.versions.max.to_string(),
                ),
            });
        }
    }
    if candidate.transport.max < incumbent.transport.max
        || candidate.event_versions.max < incumbent.event_versions.max
    {
        mismatches.push(CompatibilityMismatch {
            axis: CompatibilityAxis::Transport,
            required: format!(
                "transport>={}, event>={}",
                incumbent.transport.max, incumbent.event_versions.max
            ),
            offered: format!(
                "transport={}, event={}",
                candidate.transport.max, candidate.event_versions.max
            ),
        });
    }
    if mismatches.is_empty() {
        Ok(())
    } else {
        Err(mismatches)
    }
}

fn valid_range(range: VersionRange) -> bool {
    range.min > 0 && range.min <= range.max
}

fn valid_store_support(store: &StoreFormatSupport) -> bool {
    valid_store_identity(&store.current)
        && sorted_unique_store_formats(&store.readable)
        && sorted_unique_store_formats(&store.migratable)
        && !store
            .readable
            .iter()
            .any(|format| store.migratable.contains(format))
}

fn sorted_unique_store_formats(formats: &[StoreFormatIdentity]) -> bool {
    formats.iter().all(valid_store_identity)
        && formats.windows(2).all(|formats| formats[0] < formats[1])
}

fn valid_store_identity(format: &StoreFormatIdentity) -> bool {
    !format.lineage.is_empty()
        && format.version > 0
        && format.schema_fingerprint.len() == 64
        && format
            .schema_fingerprint
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn format_store_formats(formats: &[StoreFormatIdentity]) -> String {
    formats
        .iter()
        .map(|format| {
            format!(
                "{}:v{}:{}",
                format.lineage,
                format.version,
                &format.schema_fingerprint[..8.min(format.schema_fingerprint.len())]
            )
        })
        .collect::<Vec<_>>()
        .join(",")
}

pub mod client;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct VersionRange {
    pub min: u32,
    pub max: u32,
}

impl VersionRange {
    pub const fn exact(version: u32) -> Self {
        Self {
            min: version,
            max: version,
        }
    }

    pub const fn contains(self, version: u32) -> bool {
        self.min <= version && version <= self.max
    }

    pub const fn overlaps(self, other: Self) -> bool {
        self.min <= other.max && other.min <= self.max
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ModuleContractSupport {
    pub module: ModuleName,
    pub versions: VersionRange,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Ord, PartialOrd, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StoreFormatIdentity {
    pub lineage: String,
    pub version: u32,
    pub schema_fingerprint: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StoreFormatSupport {
    pub readable: Vec<StoreFormatIdentity>,
    pub migratable: Vec<StoreFormatIdentity>,
    pub current: StoreFormatIdentity,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CoreCompatibilityManifest {
    pub manifest_version: u32,
    pub transport: VersionRange,
    pub event_versions: VersionRange,
    pub modules: Vec<ModuleContractSupport>,
    pub store: StoreFormatSupport,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CoreClientRequirements {
    pub transport: VersionRange,
    pub event_version: u32,
    pub modules: Vec<ModuleContractVersion>,
    pub accepted_store_formats: Vec<StoreFormatIdentity>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CompatibilityAxis {
    Manifest,
    Transport,
    Event,
    Module,
    Store,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CompatibilityMismatch {
    pub axis: CompatibilityAxis,
    pub required: String,
    pub offered: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CoreArtifactIdentity {
    pub sha256: String,
    pub build_id: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CoreSelectionPolicy {
    Compatible,
    PreferCurrentArtifact,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LauncherKind {
    ElectronHost,
    NativeCli,
    Test,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RuntimeDescriptor {
    pub manifest: CoreCompatibilityManifest,
    pub manifest_digest: String,
    pub artifact: CoreArtifactIdentity,
    pub actual_store_format: StoreFormatIdentity,
    pub pid: u32,
    pub start_nonce: String,
    pub endpoint: String,
    pub profile_id: String,
    pub store_epoch: String,
    pub readiness_generation: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ClientKind {
    RemoteMember,
    ElectronHost,
    NativeCli,
    Test,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ClientIdentity {
    pub kind: ClientKind,
    pub build_id: String,
}

/// The desktop Host asks Core to vouch for one Agent execution of a product Session.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AgentAttributionRequest {
    pub session_id: String,
    #[serde(default)]
    pub run_id: Option<String>,
    pub driver: String,
    pub label: String,
}

/// A Runtime-verified Run and the accepted input that opened it.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RecordAgentRunRequest {
    pub session_id: String,
    pub run_id: String,
    /// Core derives the requesting Member from the acceptance evidence.
    #[serde(default)]
    pub message_id: Option<String>,
    /// System inputs use exact evidence when a Member already admitted them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub require_message_admission: Option<bool>,
    pub driver: String,
    pub label: String,
}

/// An opaque credential that Core alone can verify. A caller presents it in the
/// Agent attribution header so content changes name the Session's Agent.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AgentAttributionResponse {
    pub credential: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct HandshakeRequest {
    pub requirements: CoreClientRequirements,
    pub client: ClientIdentity,
    pub connection_id: String,
    pub expected_generation: RuntimeGenerationIdentity,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct HandshakeResponse {
    pub selected_transport_version: u32,
    pub selected_event_version: u32,
    pub selected_module_versions: Vec<ModuleContractVersion>,
    pub manifest_digest: String,
    pub artifact: CoreArtifactIdentity,
    pub actual_store_format: StoreFormatIdentity,
    pub generation: RuntimeGenerationIdentity,
    pub library_id: String,
    pub connection_binding: String,
    pub store_epoch: String,
    pub schema_version: u32,
    pub commit_head: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct HealthResponse {
    pub status: CoreReadiness,
    pub pid: u32,
    pub start_nonce: String,
    pub metrics: CoreHealthMetrics,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct HealthDurationMetric {
    pub count: u64,
    pub total_micros: u64,
    pub last_micros: u64,
    pub max_micros: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CoreRequestClass {
    Interactive,
    Background,
    Maintenance,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct CoreRequestCancelRequest {
    pub request_id: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct CoreRequestCancelResponse {
    pub cancelled: bool,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct RequestClassHealthCounts {
    pub queued: u64,
    pub running: u64,
    pub refused: u64,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct RequestClassHealth {
    pub interactive: RequestClassHealthCounts,
    pub background: RequestClassHealthCounts,
    pub maintenance: RequestClassHealthCounts,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct CoreHealthMetrics {
    #[serde(default)]
    pub active_requests: u64,
    #[serde(default)]
    pub queued_requests: u64,
    #[serde(default)]
    pub request_admission_wait: HealthDurationMetric,
    #[serde(default)]
    pub request_execution_duration: HealthDurationMetric,
    #[serde(default)]
    pub request_deadline_exceeded: u64,
    #[serde(default)]
    pub request_cancelled: u64,
    #[serde(default)]
    pub request_overloaded: u64,
    pub request_classes: RequestClassHealth,
    pub writer_queue_depth: u64,
    pub active_writer_commands: u64,
    pub active_read_commands: u64,
    pub command_latency: HealthDurationMetric,
    pub writer_queue_wait: HealthDurationMetric,
    pub writer_execution: HealthDurationMetric,
    /// Time reads waited for a SQLite connection, and time they kept one.
    #[serde(default)]
    pub reader_wait: HealthDurationMetric,
    #[serde(default)]
    pub reader_hold: HealthDurationMetric,
    pub transaction_duration: HealthDurationMetric,
    pub document_cache_entries: u64,
    pub document_cache_state_bytes: u64,
    pub document_cache_hits: u64,
    pub document_cache_misses: u64,
    pub document_cache_hit_rate_ppm: u32,
    pub document_reconstruction_duration: HealthDurationMetric,
    pub block_transfer_prepare_duration: HealthDurationMetric,
    pub block_transfer_reconstruct_duration: HealthDurationMetric,
    pub block_transfer_decode_duration: HealthDurationMetric,
    pub block_transfer_transform_duration: HealthDurationMetric,
    pub block_transfer_encode_duration: HealthDurationMetric,
    pub block_transfer_apply_duration: HealthDurationMetric,
    pub local_commit_publication_duration: HealthDurationMetric,
    pub commit_head: i64,
    pub event_replay_lag: u64,
    pub event_replay_lag_max: u64,
    pub wal_size_bytes: u64,
    pub backup_duration: HealthDurationMetric,
    #[serde(default)]
    pub canvas_sync_initial_snapshots: u64,
    #[serde(default)]
    pub canvas_sync_repair_snapshots: u64,
    #[serde(default)]
    pub canvas_sync_up_to_date: u64,
    #[serde(default)]
    pub canvas_sync_snapshot_bytes: u64,
    pub active_clients: u64,
    pub active_event_subscriptions: u64,
    pub active_document_subscriptions: u64,
    pub active_awareness_clients: u64,
    pub active_prepared_agent_operations: u64,
    #[serde(default)]
    pub dropped_log_records: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CoreReadiness {
    Starting,
    Ready,
    Maintenance,
    Draining,
    Failed,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RuntimeGenerationIdentity {
    pub manifest_digest: String,
    pub artifact_sha256: String,
    pub pid: u32,
    pub start_nonce: String,
    pub profile_id: String,
    pub store_epoch: String,
    pub readiness_generation: u64,
}

impl From<&RuntimeDescriptor> for RuntimeGenerationIdentity {
    fn from(descriptor: &RuntimeDescriptor) -> Self {
        Self {
            manifest_digest: descriptor.manifest_digest.clone(),
            artifact_sha256: descriptor.artifact.sha256.clone(),
            pid: descriptor.pid,
            start_nonce: descriptor.start_nonce.clone(),
            profile_id: descriptor.profile_id.clone(),
            store_epoch: descriptor.store_epoch.clone(),
            readiness_generation: descriptor.readiness_generation,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CoreReplacementRequest {
    pub candidate_manifest: CoreCompatibilityManifest,
    pub candidate_manifest_digest: String,
    pub candidate_artifact: CoreArtifactIdentity,
    pub policy: CoreSelectionPolicy,
    pub launcher: LauncherKind,
    pub expected: RuntimeGenerationIdentity,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(
    tag = "kind",
    content = "request",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum ShutdownRequest {
    #[default]
    Shutdown,
    Replacement(Box<CoreReplacementRequest>),
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ShutdownResponse {
    pub status: ShutdownStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime: Option<RuntimeGenerationIdentity>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after_ms: Option<u64>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ShutdownStatus {
    Draining,
    Busy,
    Incompatible,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CoreSelectionDisposition {
    Started,
    Reused,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CoreSelectionReason {
    StartedNoIncumbent,
    ReusedCompatible,
    ReplacedContract,
    ReplacedArtifact,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum CoreStartupEvent {
    CandidateChecked {
        artifact_hash_ms: u64,
    },
    MigrationStarted {
        from_version: i64,
        to_version: i64,
    },
    MigrationProgress {
        completed: u64,
        total: u64,
    },
    MigrationHeartbeat,
    StoreReady {
        created_fresh: bool,
        migrated_from_version: Option<i64>,
        store_open_ms: u64,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CoreStartupEventFrame {
    pub startup_event_version: u32,
    pub event: CoreStartupEvent,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CoreSelectionResult {
    pub selection_version: u32,
    pub disposition: CoreSelectionDisposition,
    pub reason: CoreSelectionReason,
    pub descriptor: RuntimeDescriptor,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(tag = "status", content = "payload", rename_all = "snake_case")]
pub enum ResponseEnvelope<T> {
    Ok(T),
    Error(CoreError),
}

/// HTTP failures carry the same error payload and wire shape as Module failures.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(tag = "status", content = "payload", rename_all = "snake_case")]
pub enum HttpErrorResponse {
    Error(CoreError),
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EventEnvelope {
    pub transport_version: u32,
    pub packet: AuthorizedDeliveryPacket,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct EventReplayRequired {
    pub requested_after: i64,
    pub oldest_available: i64,
    pub commit_head: i64,
    pub generation: String,
    pub resync_token: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LocalMutationResolveRequest {
    pub module: ModuleName,
    pub operation_id: String,
    pub store_epoch: StoreEpoch,
    pub intent_hash: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum LocalMutationResolveResponse {
    Committed {
        module: ModuleName,
        operation_id: String,
        request_hash: String,
        result: Value,
        #[serde(skip_serializing_if = "Option::is_none")]
        delivery: Option<Box<AuthorizedDeliveryPacket>>,
    },
    NotCommitted {
        module: ModuleName,
        operation_id: String,
    },
    IntentConflict {
        module: ModuleName,
        operation_id: String,
        expected_hash: String,
        observed_hash: String,
    },
    EpochMismatch {
        requested_store_epoch: StoreEpoch,
        current_store_epoch: StoreEpoch,
    },
}

macro_rules! define_module_transport {
    (
        $read_request:ident,
        $read_response:ident,
        $apply_request:ident,
        $apply_response:ident,
        $read:ty,
        $read_value:ty,
        $intent:ty,
        $commit_value:ty,
        $receipt:ty
    ) => {
        #[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
        #[serde(transparent)]
        pub struct $read_request(pub ModuleReadRequest<$read>);

        #[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
        #[serde(transparent)]
        pub struct $read_response(pub ResponseEnvelope<ModuleReadSnapshot<$read_value>>);

        #[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
        #[serde(transparent)]
        pub struct $apply_request(pub ModuleApplyRequest<$intent>);

        #[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
        #[serde(transparent)]
        pub struct $apply_response(pub ResponseEnvelope<ApplyResponse<$commit_value, $receipt>>);
    };
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(transparent)]
pub struct QueryReadRequest(pub ModuleReadRequest<nodex_core_contracts::query::QueryRead>);
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(transparent)]
pub struct QueryReadResponse(
    pub ResponseEnvelope<ModuleReadSnapshot<nodex_core_contracts::query::QueryReadValue>>,
);

define_module_transport!(
    LibraryReadRequest,
    LibraryReadResponse,
    LibraryApplyRequest,
    LibraryApplyResponse,
    LibraryRead,
    LibraryReadValue,
    LibraryIntent,
    LibraryCommitValue,
    LibraryReceipt
);
define_module_transport!(
    DatabaseReadRequest,
    DatabaseReadResponse,
    DatabaseApplyRequest,
    DatabaseApplyResponse,
    DatabaseRead,
    DatabaseReadValue,
    Vec<DatabaseIntent>,
    DatabaseCommitValue,
    DatabaseReceipt
);
define_module_transport!(
    OwnedDocumentReadRequest,
    OwnedDocumentReadResponse,
    OwnedDocumentApplyRequest,
    OwnedDocumentApplyResponse,
    OwnedDocumentRead,
    OwnedDocumentReadValue,
    OwnedDocumentIntent,
    OwnedDocumentCommitValue,
    OwnedDocumentReceipt
);
define_module_transport!(
    ProjectWorkspaceReadRequest,
    ProjectWorkspaceReadResponse,
    ProjectWorkspaceApplyRequest,
    ProjectWorkspaceApplyResponse,
    ProjectWorkspaceRead,
    ProjectWorkspaceReadValue,
    ProjectWorkspaceIntent,
    ProjectWorkspaceCommitValue,
    ProjectWorkspaceReceipt
);
define_module_transport!(
    AutomationReadRequest,
    AutomationReadResponse,
    AutomationApplyRequest,
    AutomationApplyResponse,
    AutomationRead,
    AutomationReadValue,
    AutomationIntent,
    AutomationCommitValue,
    AutomationReceipt
);
define_module_transport!(
    StoreAdministrationReadRequest,
    StoreAdministrationReadResponse,
    StoreAdministrationApplyRequest,
    StoreAdministrationApplyResponse,
    StoreAdministrationRead,
    StoreAdministrationReadValue,
    StoreAdministrationIntent,
    StoreAdministrationCommitValue,
    StoreAdministrationReceipt
);

#[allow(dead_code)]
mod api {
    use super::*;

    #[utoipa::path(
        get,
        path = "/core/v1/health",
        responses((status = 200, description = "Core health", body = HealthResponse))
    )]
    pub(super) fn health() {}

    #[utoipa::path(
        post,
        path = "/core/v1/handshake",
        request_body = HandshakeRequest,
        responses((status = 200, description = "Authenticated Core connection", body = HandshakeResponse))
    )]
    pub(super) fn handshake() {}

    #[utoipa::path(
        post,
        path = "/core/v1/agent-attributions",
        request_body = AgentAttributionRequest,
        responses((status = 200, description = "Agent attribution credential for one product Session", body = AgentAttributionResponse))
    )]
    pub(super) fn issue_agent_attribution() {}

    #[utoipa::path(
        post,
        path = "/core/v1/agent-runs/record",
        request_body = RecordAgentRunRequest,
        responses((status = 200, description = "Recorded Agent Run", body = bool))
    )]
    pub(super) fn record_agent_run() {}

    #[utoipa::path(
        get,
        path = "/core/v1/events",
        params(("after" = Option<i64>, Query, description = "Last committed event sequence observed")),
        responses((status = 200, description = "Server-sent committed Module events", body = EventEnvelope, content_type = "text/event-stream"))
    )]
    pub(super) fn events() {}

    #[utoipa::path(
        post,
        path = "/core/v1/local-mutations/resolve",
        params(
            ("x-nodex-request-id" = Option<String>, Header),
            ("x-nodex-request-class" = Option<CoreRequestClass>, Header),
            ("x-nodex-request-deadline-ms" = Option<u64>, Header)
        ),
        request_body = LocalMutationResolveRequest,
        responses((status = 200, description = "Local mutation outcome", body = LocalMutationResolveResponse))
    )]
    pub(super) fn resolve_local_mutation() {}

    #[utoipa::path(
        post,
        path = "/core/v1/modules/workspace/tool-operations/admit",
        params(
            ("x-nodex-request-id" = Option<String>, Header),
            ("x-nodex-request-class" = Option<CoreRequestClass>, Header),
            ("x-nodex-request-deadline-ms" = Option<u64>, Header)
        ),
        request_body = AppToolOperationRequest,
        responses((status = 200, description = "Host-issued retry identity", body = AppToolOperationIdentity))
    )]
    pub(super) fn admit_app_tool_operation() {}

    #[utoipa::path(
        post,
        path = "/core/v1/requests/cancel",
        request_body = CoreRequestCancelRequest,
        responses((status = 200, description = "Request cancellation acknowledged", body = CoreRequestCancelResponse))
    )]
    pub(super) fn cancel_request() {}

    #[utoipa::path(
        post,
        path = "/core/v1/admin/shutdown",
        request_body = ShutdownRequest,
        responses((status = 200, description = "Core shutdown acknowledged", body = ShutdownResponse))
    )]
    pub(super) fn shutdown() {}

    #[utoipa::path(
        post,
        path = "/core/v1/blobs/prepare",
        params(PrepareFileBlobQuery),
        request_body(content = Vec<u8>, content_type = "application/octet-stream"),
        responses((status = 200, description = "Prepared File blob", body = PreparedBlobReceipt))
    )]
    pub(super) fn prepare_blob() {}

    #[utoipa::path(
        get,
        path = "/core/v1/threads/{thread_id}/blobs/{content_hash}",
        params(("thread_id" = String, Path), ("content_hash" = String, Path)),
        responses((status = 200, description = "Blob content", body = Vec<u8>, content_type = "application/octet-stream"))
    )]
    pub(super) fn read_thread_asset_blob() {}

    #[utoipa::path(
        get,
        path = "/core/v1/files/blobs/{file_id}",
        params(
            ("file_id" = String, Path),
            ("kind" = String, Query, description = "An explicit live, history, recovery, Canvas, or structural_clipboard File source"),
            ("page_id" = Option<String>, Query),
            ("document_id" = Option<String>, Query),
            ("revision_id" = Option<String>, Query),
            ("canvas_id" = Option<String>, Query),
            ("scene_file_id" = Option<String>, Query),
            ("draft_id" = Option<String>, Query),
            ("bundle_id" = Option<String>, Query),
            ("capability" = Option<String>, Query),
            ("manifest_hash" = Option<String>, Query),
            ("store_epoch" = Option<String>, Query),
            ("version" = Option<i64>, Query),
            ("x-nodex-request-id" = Option<String>, Header),
            ("x-nodex-request-class" = Option<CoreRequestClass>, Header),
            ("x-nodex-request-deadline-ms" = Option<u64>, Header)
        ),
        responses((status = 200, description = "Blob content", body = Vec<u8>, content_type = "application/octet-stream"))
    )]
    pub(super) fn read_file_blob() {}

    #[utoipa::path(
        post,
        path = "/core/v1/files/blobs/prepare",
        params(PrepareFileBlobQuery),
        request_body(content = Vec<u8>, content_type = "application/octet-stream"),
        responses((status = 200, description = "Prepared File blob", body = PreparedBlobReceipt))
    )]
    pub(super) fn prepare_file_blob() {}

    #[utoipa::path(
        post, path = "/core/v1/modules/document/recovery/capture",
        params(
            ("x-nodex-operation-id" = String, Header), ("x-nodex-store-epoch" = String, Header),
            ("x-nodex-contract-version" = u32, Header), ("x-nodex-payload-hash" = String, Header),
            ("x-nodex-request-id" = Option<String>, Header), ("x-nodex-request-class" = Option<CoreRequestClass>, Header),
            ("x-nodex-request-deadline-ms" = Option<u64>, Header)
        ),
        request_body(content = Vec<u8>, content_type = "application/vnd.nodex.recovery-bundle.v1+octet-stream"),
        responses((status = 200, description = "Captured document recovery", body = OwnedDocumentApplyResponse))
    )]
    pub(super) fn recovery_capture() {}

    #[utoipa::path(
        post, path = "/core/v1/modules/document/recovery/export",
        params(
            ("x-nodex-request-id" = Option<String>, Header),
            ("x-nodex-request-class" = Option<CoreRequestClass>, Header),
            ("x-nodex-request-deadline-ms" = Option<u64>, Header)
        ),
        request_body = nodex_core_contracts::document::RecoveryExportRequest,
        responses((status = 200, description = "Document recovery export", body = Vec<u8>, content_type = "application/vnd.nodex.recovery-export.v1+octet-stream"))
    )]
    pub(super) fn recovery_export() {}

    macro_rules! module_paths {
        ($read_fn:ident, $apply_fn:ident, $path:literal, $read:ty, $read_response:ty, $apply:ty, $apply_response:ty) => {
            #[utoipa::path(
                                        post,
                                        path = concat!($path, "/read"),
                                        params(
                                            ("x-nodex-request-id" = Option<String>, Header),
                                            ("x-nodex-request-class" = Option<CoreRequestClass>, Header),
                                            ("x-nodex-request-deadline-ms" = Option<u64>, Header)
                                        ),
                                        request_body = $read,
                                        responses((status = 200, description = "Module read snapshot", body = $read_response))
                                    )]
            pub(super) fn $read_fn() {}

            #[utoipa::path(
                                        post,
                                        path = concat!($path, "/apply"),
                                        params(
                                            ("x-nodex-request-id" = Option<String>, Header),
                                            ("x-nodex-request-class" = Option<CoreRequestClass>, Header),
                                            ("x-nodex-request-deadline-ms" = Option<u64>, Header)
                                        ),
                                        request_body = $apply,
                                        responses((status = 200, description = "Committed module mutation", body = $apply_response))
                                    )]
            pub(super) fn $apply_fn() {}
        };
    }

    #[utoipa::path(
        post, path = "/core/v1/modules/query/read",
        params(
            ("x-nodex-request-id" = Option<String>, Header),
            ("x-nodex-request-class" = Option<CoreRequestClass>, Header),
            ("x-nodex-request-deadline-ms" = Option<u64>, Header)
        ),
        request_body = QueryReadRequest,
        responses((status = 200, description = "Query read snapshot", body = QueryReadResponse))
    )]
    pub(super) fn query_read() {}

    module_paths!(
        library_read,
        library_apply,
        "/core/v1/modules/library",
        LibraryReadRequest,
        LibraryReadResponse,
        LibraryApplyRequest,
        LibraryApplyResponse
    );
    module_paths!(
        database_read,
        database_apply,
        "/core/v1/modules/database",
        DatabaseReadRequest,
        DatabaseReadResponse,
        DatabaseApplyRequest,
        DatabaseApplyResponse
    );
    module_paths!(
        document_read,
        document_apply,
        "/core/v1/modules/document",
        OwnedDocumentReadRequest,
        OwnedDocumentReadResponse,
        OwnedDocumentApplyRequest,
        OwnedDocumentApplyResponse
    );
    module_paths!(
        workspace_read,
        workspace_apply,
        "/core/v1/modules/workspace",
        ProjectWorkspaceReadRequest,
        ProjectWorkspaceReadResponse,
        ProjectWorkspaceApplyRequest,
        ProjectWorkspaceApplyResponse
    );
    module_paths!(
        automation_read,
        automation_apply,
        "/core/v1/modules/automation",
        AutomationReadRequest,
        AutomationReadResponse,
        AutomationApplyRequest,
        AutomationApplyResponse
    );
    module_paths!(
        administration_read,
        administration_apply,
        "/core/v1/modules/administration",
        StoreAdministrationReadRequest,
        StoreAdministrationReadResponse,
        StoreAdministrationApplyRequest,
        StoreAdministrationApplyResponse
    );
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
pub struct RemoteCoreInfo {
    pub manifest: CoreCompatibilityManifest,
    pub actual_store_format: StoreFormatIdentity,
    pub generation: RuntimeGenerationIdentity,
    pub library_id: String,
    pub space_name: String,
}

#[allow(dead_code)]
mod team_api {
    use super::RemoteCoreInfo;
    use nodex_core_contracts::library::Member;
    use nodex_core_contracts::team::*;
    #[utoipa::path(post,path="/enroll",request_body=EnrollmentRequest,responses((status=200,description="One-time device credential",body=EnrollmentResponse)))]
    pub(super) fn enroll() {}
    #[utoipa::path(post,path="/session",request_body=SessionRequest,responses((status=200,description="Renewable device-bound session",body=SessionResponse)))]
    pub(super) fn session() {}
    #[utoipa::path(get,path="/core/v1/remote-info",responses((status=200,description="Authenticated compatibility discovery",body=RemoteCoreInfo)))]
    pub(super) fn info() {}
    #[utoipa::path(post,path="/core/v1/admin/space/listen",request_body=ListenRequest,responses((status=200,description="Local Owner enables HTTPS",body=ListenerInfo)))]
    pub(super) fn listen() {}
    #[utoipa::path(get,path="/core/v1/admin/space/remote-access",responses((status=200,description="Listener state",body=RemoteAccessState)))]
    pub(super) fn remote_access() {}
    #[utoipa::path(post,path="/core/v1/admin/space/stop-listener",responses((status=200,description="Local Owner stops remote access",body=RemoteAccessState)))]
    pub(super) fn stop_listener() {}
    #[utoipa::path(post,path="/core/v1/admin/space/link-device",responses((status=200,description="Member links their own Device",body=DeviceLinkOffer)))]
    pub(super) fn link_device() {}
    #[utoipa::path(get,path="/core/v1/admin/space/members",responses((status=200,description="Owner lists Members",body=Vec<Member>)))]
    pub(super) fn members() {}

    #[utoipa::path(post,path="/core/v1/admin/space/prepare",request_body=ListenRequest,responses((status=200,description="Local Owner prepares a team Space without listening",body=SpaceIdentity)))]
    pub(super) fn prepare() {}
    #[utoipa::path(post,path="/core/v1/admin/space/name",request_body=RenameSpaceRequest,responses((status=200,description="Owner names the Space",body=SpaceName)))]
    pub(super) fn rename() {}
    #[utoipa::path(post,path="/core/v1/admin/space/member-name",request_body=RenameMemberRequest,responses((status=200,description="A Member chooses the name others see",body=Member)))]
    pub(super) fn rename_member() {}
    #[utoipa::path(post,path="/core/v1/admin/host/register",request_body=HostRegistration,responses((status=200,description="Register the local execution owner",body=HostLease)))]
    pub(super) fn host_register() {}
    #[utoipa::path(post,path="/core/v1/admin/host/poll",request_body=HostLease,responses((status=200,description="Bounded execution-owner work",body=Option<HostInvocation>)))]
    pub(super) fn host_poll() {}
    #[utoipa::path(post,path="/core/v1/host/phone/poll",request_body=HostLease,responses((status=200,description="Local Host polls admitted phone events",body=Option<PhoneHostEvent>)))]
    pub(super) fn phone_poll() {}
    #[utoipa::path(post,path="/core/v1/host/phone/publish",request_body=PhoneHostPublish,responses((status=200,description="Local Host publishes a bounded phone envelope",body=bool)))]
    pub(super) fn phone_publish() {}
    #[utoipa::path(post,path="/core/v1/host/phone/response-entitlements",request_body=PhoneResponseEntitlementRequest,responses((status=200,description="Requesting Member answer entitlement",body=Vec<String>)))]
    pub(super) fn phone_response_entitlements() {}
    #[utoipa::path(post,path="/core/v1/host/phone/push",request_body=PhonePushCommit,responses((status=200,description="Commit a phone's own notification registration to its Device",body=bool)))]
    pub(super) fn phone_push() {}
    #[utoipa::path(post,path="/core/v1/host/phone/push-recipients",request_body=PhonePushRecipientsRequest,responses((status=200,description="Registered Devices of the Member a chat event concerns",body=Vec<PhonePushRecipient>)))]
    pub(super) fn phone_push_recipients() {}
    #[utoipa::path(post,path="/core/v1/host/phone/push-forget",request_body=PhonePushForget,responses((status=200,description="Forget a notification handle the relay no longer reaches",body=bool)))]
    pub(super) fn phone_push_forget() {}
    #[utoipa::path(post,path="/core/v1/admin/host/complete",request_body=HostCompletion,responses((status=200,description="Complete an admitted Host call",body=bool)))]
    pub(super) fn host_complete() {}
    #[utoipa::path(post,path="/core/v1/host/presence",request_body=MemberPresenceReport,responses((status=200,description="A Member's Device reports whether its person is at it",body=bool)))]
    pub(super) fn member_presence_report() {}
    #[utoipa::path(post,path="/core/v1/admin/host/member-presence",request_body=MemberPresenceRequest,responses((status=200,description="Whether one of a Member's computers vouches for them",body=MemberPresence)))]
    pub(super) fn member_presence() {}
    #[utoipa::path(get,path="/core/v1/host/availability",responses((status=200,description="Execution owner availability",body=HostAvailability)))]
    pub(super) fn host_availability() {}
    #[utoipa::path(post,path="/core/v1/host/call",request_body=HostCall,responses((status=200,description="Authenticated bounded execution-owner response",body=HostCallResult)))]
    pub(super) fn host_call() {}
    #[utoipa::path(post,path="/core/v1/admin/space/invite",request_body=InviteRequest,responses((status=200,description="Owner issues one-time invite",body=InviteResponse)))]
    pub(super) fn invite() {}
    #[utoipa::path(get,path="/core/v1/admin/space/devices",responses((status=200,description="Member lists own Devices; Owner lists all",body=Vec<MemberDevice>)))]
    pub(super) fn devices() {}
    #[utoipa::path(get,path="/core/v1/admin/space/transport-stats",responses((status=200,description="Local Owner remote budget diagnostics",body=RemoteTransportStats)))]
    pub(super) fn transport_stats() {}
    #[utoipa::path(post,path="/core/v1/admin/space/revoke",request_body=RevokeDeviceRequest,responses((status=200,description="Member revokes own Device; Owner revokes any",body=bool)))]
    pub(super) fn revoke() {}
    #[utoipa::path(post,path="/core/v1/admin/space/remove-member",request_body=RemoveMemberRequest,responses((status=200,description="Owner removes a Member and revokes devices",body=bool)))]
    pub(super) fn remove() {}
}

#[derive(OpenApi)]
#[openapi(
    info(title = "Nodex Core private protocol", version = "1.0.0"),
    paths(
        team_api::enroll,
        team_api::session,
        team_api::info,
        team_api::listen,
        team_api::remote_access,
        team_api::stop_listener,
        team_api::link_device,
        team_api::members,
        team_api::prepare,
        team_api::rename,
        team_api::rename_member,
        team_api::host_register,
        team_api::host_poll,
        team_api::phone_poll,
        team_api::phone_publish,
        team_api::phone_response_entitlements,
        team_api::phone_push,
        team_api::phone_push_recipients,
        team_api::phone_push_forget,
        team_api::host_complete,
        team_api::member_presence_report,
        team_api::member_presence,
        team_api::host_availability,
        team_api::host_call,
        team_api::invite,
        team_api::devices,
        team_api::transport_stats,
        team_api::revoke,
        team_api::remove,
        api::health,
        api::handshake,
        api::issue_agent_attribution,
        api::record_agent_run,
        api::events,
        api::resolve_local_mutation,
        api::admit_app_tool_operation,
        api::cancel_request,
        api::shutdown,
        api::prepare_blob,
        api::read_thread_asset_blob,
        api::read_file_blob,
        api::prepare_file_blob,
        api::library_read,
        api::library_apply,
        api::database_read,
        api::query_read,
        api::database_apply,
        api::recovery_capture,
        api::recovery_export,
        api::document_read,
        api::document_apply,
        api::workspace_read,
        api::workspace_apply,
        api::automation_read,
        api::automation_apply,
        api::administration_read,
        api::administration_apply,
    ),
    components(schemas(
        nodex_core_contracts::team::EnrollmentRequest,
        nodex_core_contracts::team::EnrollmentResponse,
        nodex_core_contracts::team::SessionRequest,
        nodex_core_contracts::team::SessionResponse,
        nodex_core_contracts::team::ListenRequest,
        nodex_core_contracts::team::ListenerInfo,
        nodex_core_contracts::team::ListenerPeerPolicy,
        nodex_core_contracts::team::DeviceFormFactor,
        nodex_core_contracts::team::DeviceLinkOffer,
        nodex_core_contracts::team::RemoteAccessState,
        nodex_core_contracts::team::RemoteAccessIntent,
        nodex_core_contracts::team::SpaceIdentity,
        nodex_core_contracts::team::SpaceName,
        nodex_core_contracts::team::RenameSpaceRequest,
        nodex_core_contracts::team::RenameMemberRequest,
        nodex_core_contracts::team::HostCall,
        nodex_core_contracts::team::HostCallResult,
        nodex_core_contracts::team::HostLease,
        nodex_core_contracts::team::HostRegistration,
        nodex_core_contracts::team::HostInvocation,
        nodex_core_contracts::team::PhoneHostEvent,
        nodex_core_contracts::team::PhoneHostPublish,
        nodex_core_contracts::team::PhoneResponseEntitlementRequest,
        nodex_core_contracts::team::PhoneResponseRequest,
        nodex_core_contracts::team::PhonePushCommit,
        nodex_core_contracts::team::PhonePushAudience,
        nodex_core_contracts::team::PhonePushRecipientsRequest,
        nodex_core_contracts::team::PhonePushRecipient,
        nodex_core_contracts::team::PhonePushForget,
        nodex_core_contracts::team::MemberPresenceReport,
        nodex_core_contracts::team::MemberPresenceRequest,
        nodex_core_contracts::team::MemberPresence,
        nodex_core_contracts::team::PushRegistration,
        nodex_core_contracts::team::PushPreferences,
        nodex_core_contracts::team::HostCompletion,
        nodex_core_contracts::team::HostAvailability,
        nodex_core_contracts::team::InviteRequest,
        nodex_core_contracts::team::InviteResponse,
        nodex_core_contracts::team::MemberDevice,
        document_module_wire::DocumentModuleFrameMetadata,
        nodex_core_contracts::document::RecoveryBundleManifest,
        nodex_core_contracts::document::RecoveryExportRequest,
        nodex_core_contracts::document::RecoveryExportManifest,
        ProjectWorkspaceIntent,
        AutomationIntent,
        nodex_core_contracts::automation::AutomationOccurrence,
        RuntimeDescriptor,
        CoreCompatibilityManifest,
        CoreClientRequirements,
        CoreTransportBudgets,
        CoreArtifactIdentity,
        CoreStartupEvent,
        CoreStartupEventFrame,
        CoreSelectionResult,
        CoreReplacementRequest,
        StoreFormatIdentity,
        StoreFormatSupport,
        ModuleContractSupport,
        VersionRange,
        CompatibilityMismatch,
        HandshakeRequest,
        HandshakeResponse,
        AgentAttributionRequest,
        RecordAgentRunRequest,
        AgentAttributionResponse,
        HealthResponse,
        HttpErrorResponse,
        CoreHealthMetrics,
        HealthDurationMetric,
        RequestClassHealth,
        RequestClassHealthCounts,
        CoreRequestClass,
        CoreRequestCancelRequest,
        CoreRequestCancelResponse,
        PrepareFileBlobQuery,
        ReadFileBlobQuery,
        PreparedBlobReceipt,
        ShutdownRequest,
        ShutdownResponse,
        RuntimeGenerationIdentity,
        EventEnvelope,
        EventReplayRequired,
        StreamCheckpoint,
        OwnedDocumentEvent,
        AppToolOperationRequest,
        AppToolOperationIdentity,
        LocalMutationResolveRequest,
        LocalMutationResolveResponse,
        LibraryReadRequest,
        LibraryReadResponse,
        LibraryApplyRequest,
        LibraryApplyResponse,
        QueryReadRequest,
        QueryReadResponse,
        DatabaseReadRequest,
        DatabaseReadResponse,
        DatabaseApplyRequest,
        DatabaseApplyResponse,
        OwnedDocumentReadRequest,
        OwnedDocumentReadResponse,
        OwnedDocumentApplyRequest,
        OwnedDocumentApplyResponse,
        ProjectWorkspaceReadRequest,
        ProjectWorkspaceReadResponse,
        ProjectWorkspaceApplyRequest,
        ProjectWorkspaceApplyResponse,
        AutomationReadRequest,
        AutomationReadResponse,
        AutomationApplyRequest,
        AutomationApplyResponse,
        StoreAdministrationReadRequest,
        StoreAdministrationReadResponse,
        StoreAdministrationApplyRequest,
        StoreAdministrationApplyResponse,
        DeliveryAddress,
        AuthorizedRecipientLease,
        AddressResetReason,
        AddressReset,
    ))
)]
pub struct CoreProtocolApi;

/// The generated visitor exceeds ordinary worker-thread stacks in debug builds.
/// Keep its stack budget local to schema generation, independent of the caller.
pub fn openapi() -> utoipa::openapi::OpenApi {
    std::thread::Builder::new()
        .name("core-openapi".to_owned())
        .stack_size(8 * 1024 * 1024)
        .spawn(build_openapi)
        .expect("OpenAPI generator thread starts")
        .join()
        .unwrap_or_else(|error| std::panic::resume_unwind(error))
}

fn build_openapi() -> utoipa::openapi::OpenApi {
    use utoipa::openapi::header::HeaderBuilder;
    use utoipa::openapi::{ContentBuilder, Ref, ResponseBuilder};

    let mut api = CoreProtocolApi::openapi();
    let error = ResponseBuilder::new()
        .description("Core HTTP rejection; invalid_input identifies request validation failures")
        .content(
            "application/json",
            ContentBuilder::new()
                .schema(Some(Ref::from_schema_name(HttpErrorResponse::name())))
                .build(),
        )
        .build();
    let admission_refusal = ResponseBuilder::from(error.clone())
        .description("Core refused admission before executing the operation; retry_admission identifies a replay-safe refusal")
        .header("Retry-After", HeaderBuilder::new().description(Some("Delay in whole seconds")).build())
        .build();
    for (route, path) in &mut api.paths.paths {
        let admits_requests = route.starts_with("/core/v1/modules/")
            || matches!(
                route.as_str(),
                "/core/v1/agent-runs/record"
                    | "/core/v1/local-mutations/resolve"
                    | "/core/v1/blobs/prepare"
                    | "/core/v1/files/blobs/prepare"
                    | "/core/v1/files/blobs/{file_id}"
                    | "/core/v1/threads/{thread_id}/blobs/{content_hash}"
            );
        for operation in [
            &mut path.get,
            &mut path.put,
            &mut path.post,
            &mut path.delete,
            &mut path.options,
            &mut path.head,
            &mut path.patch,
            &mut path.trace,
            &mut path.query,
        ]
        .into_iter()
        .flatten()
        .chain(path.additional_operations.values_mut())
        {
            operation
                .responses
                .responses
                .insert("default".to_owned(), error.clone().into());
            if admits_requests {
                operation
                    .responses
                    .responses
                    .insert("429".to_owned(), admission_refusal.clone().into());
            }
        }
    }
    api
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::*;

    #[test]
    fn openapi_surface_is_limited_to_infrastructure_and_module_pairs() {
        let actual = openapi()
            .paths
            .paths
            .keys()
            .cloned()
            .collect::<BTreeSet<_>>();
        let expected = [
            "/enroll",
            "/session",
            "/core/v1/remote-info",
            "/core/v1/admin/space/listen",
            "/core/v1/admin/space/prepare",
            "/core/v1/admin/space/remote-access",
            "/core/v1/admin/space/stop-listener",
            "/core/v1/admin/space/link-device",
            "/core/v1/admin/space/members",
            "/core/v1/admin/space/name",
            "/core/v1/admin/space/member-name",
            "/core/v1/admin/host/register",
            "/core/v1/admin/host/member-presence",
            "/core/v1/admin/host/poll",
            "/core/v1/admin/host/complete",
            "/core/v1/host/availability",
            "/core/v1/host/call",
            "/core/v1/host/phone/poll",
            "/core/v1/host/phone/publish",
            "/core/v1/host/phone/push",
            "/core/v1/host/phone/push-forget",
            "/core/v1/host/phone/push-recipients",
            "/core/v1/host/presence",
            "/core/v1/host/phone/response-entitlements",
            "/core/v1/admin/space/invite",
            "/core/v1/admin/space/devices",
            "/core/v1/admin/space/transport-stats",
            "/core/v1/admin/space/revoke",
            "/core/v1/admin/space/remove-member",
            "/core/v1/admin/shutdown",
            "/core/v1/agent-attributions",
            "/core/v1/agent-runs/record",
            "/core/v1/events",
            "/core/v1/handshake",
            "/core/v1/health",
            "/core/v1/local-mutations/resolve",
            "/core/v1/modules/workspace/tool-operations/admit",
            "/core/v1/requests/cancel",
            "/core/v1/modules/administration/apply",
            "/core/v1/modules/administration/read",
            "/core/v1/modules/automation/apply",
            "/core/v1/modules/automation/read",
            "/core/v1/modules/database/apply",
            "/core/v1/modules/database/read",
            "/core/v1/modules/document/apply",
            "/core/v1/modules/document/read",
            "/core/v1/modules/document/recovery/capture",
            "/core/v1/modules/document/recovery/export",
            "/core/v1/modules/library/apply",
            "/core/v1/modules/library/read",
            "/core/v1/modules/query/read",
            "/core/v1/modules/workspace/apply",
            "/core/v1/modules/workspace/read",
            "/core/v1/files/blobs/prepare",
            "/core/v1/files/blobs/{file_id}",
            "/core/v1/blobs/prepare",
            "/core/v1/threads/{thread_id}/blobs/{content_hash}",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect();

        assert_eq!(actual, expected);
    }

    #[test]
    fn serialized_openapi_preserves_version_3_1_response_requirements() {
        let json = serde_json::to_value(openapi()).expect("OpenAPI serializes");
        assert_eq!(json["openapi"], "3.1.0");
        let responses = json["paths"]
            .as_object()
            .expect("OpenAPI paths")
            .values()
            .flat_map(|path| path.as_object().expect("path operations").values())
            .flat_map(|operation| {
                operation["responses"]
                    .as_object()
                    .expect("operation responses")
                    .values()
            });
        for response in responses {
            assert!(
                response["description"].is_string(),
                "OpenAPI 3.1 requires a serialized response description"
            );
        }
    }

    #[test]
    fn every_http_operation_declares_the_shared_error_envelope() {
        let json = serde_json::to_value(openapi()).expect("OpenAPI serializes");
        let reference = format!("#/components/schemas/{}", HttpErrorResponse::name());
        assert!(
            json.pointer(&format!(
                "/components/schemas/{}",
                HttpErrorResponse::name()
            ))
            .is_some()
        );
        for path in json["paths"].as_object().unwrap().values() {
            for operation in path.as_object().unwrap().values() {
                assert_eq!(
                    operation["responses"]["default"]["content"]["application/json"]["schema"]["$ref"],
                    reference
                );
            }
        }
    }

    #[test]
    fn module_execution_headers_are_optional_in_openapi() {
        let json = serde_json::to_value(openapi()).expect("OpenAPI serializes");
        for path in json["paths"]
            .as_object()
            .expect("OpenAPI paths")
            .keys()
            .filter(|path| path.starts_with("/core/v1/modules/"))
        {
            let parameters = json["paths"][path]["post"]["parameters"]
                .as_array()
                .expect("module execution headers");
            let execution = parameters
                .iter()
                .filter(|parameter| {
                    parameter["name"]
                        .as_str()
                        .is_some_and(|name| name.starts_with("x-nodex-request-"))
                })
                .collect::<Vec<_>>();
            assert_eq!(execution.len(), 3);
            assert!(execution.iter().all(|parameter| {
                parameter["in"] == "header" && parameter["required"] == false
            }));
        }
    }

    #[test]
    fn current_client_and_core_are_compatible_on_every_axis() {
        assert_eq!(
            evaluate_compatibility(
                &core_client_requirements(),
                &core_compatibility_manifest(),
                &store_format(CURRENT_STORE_VERSION).expect("current Store"),
            ),
            Ok(()),
        );
    }

    #[test]
    fn migration_advertisement_does_not_infer_support_for_unpublished_revisions() {
        let manifest = core_compatibility_manifest();
        let advertised = manifest
            .store
            .migratable
            .iter()
            .map(|format| format.version)
            .collect::<Vec<_>>();
        let published_migrations = nodex_store_format::PUBLISHED_STORE_FORMATS
            .iter()
            .filter(|format| format.revision != CURRENT_STORE_VERSION)
            .map(|format| format.revision)
            .collect::<Vec<_>>();
        assert_eq!(advertised, published_migrations);
        assert_eq!(manifest.store.readable, vec![manifest.store.current]);
        for revision in 153..159 {
            assert_eq!(store_format(revision), None);
        }
    }

    #[test]
    fn module_contract_drift_is_not_hidden_by_transport_overlap() {
        let mut manifest = core_compatibility_manifest();
        let workspace = manifest
            .modules
            .iter_mut()
            .find(|entry| entry.module == ModuleName::ProjectWorkspace)
            .expect("Workspace contract");
        workspace.versions = VersionRange::exact(1);

        let mismatches = evaluate_compatibility(
            &core_client_requirements(),
            &manifest,
            &store_format(CURRENT_STORE_VERSION).expect("current Store"),
        )
        .expect_err("Workspace 1 cannot satisfy the current Workspace contract");
        assert_eq!(mismatches.len(), 1);
        assert_eq!(mismatches[0].axis, CompatibilityAxis::Module);
        assert!(mismatches[0].required.contains(&format!(
            "ProjectWorkspace={}",
            nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION,
        )));
    }

    #[test]
    fn store_identity_requires_the_exact_published_schema_fingerprint() {
        let mut impostor = store_format(CURRENT_STORE_VERSION).expect("current Store");
        impostor.schema_fingerprint = "0".repeat(64);

        let mismatches = evaluate_compatibility(
            &core_client_requirements(),
            &core_compatibility_manifest(),
            &impostor,
        )
        .expect_err("version alone cannot identify a Store format");
        assert!(
            mismatches
                .iter()
                .any(|mismatch| mismatch.axis == CompatibilityAxis::Store)
        );
    }

    #[test]
    fn replacement_refuses_contract_downgrade_and_unknown_store_format() {
        let incumbent = core_compatibility_manifest();
        let mut downgraded = incumbent.clone();
        downgraded
            .modules
            .iter_mut()
            .find(|entry| entry.module == ModuleName::ProjectWorkspace)
            .expect("Workspace contract")
            .versions = VersionRange::exact(1);
        let unknown_store = StoreFormatIdentity {
            lineage: STORE_LINEAGE.to_owned(),
            version: 89,
            schema_fingerprint: "f".repeat(64),
        };

        let mismatches = replacement_is_forward_safe(&incumbent, &downgraded, &unknown_store)
            .expect_err("replacement cannot downgrade or open an unknown Store");
        assert!(
            mismatches
                .iter()
                .any(|mismatch| mismatch.axis == CompatibilityAxis::Module)
        );
        assert!(
            mismatches
                .iter()
                .any(|mismatch| mismatch.axis == CompatibilityAxis::Store)
        );
    }

    #[test]
    fn manifest_digest_is_canonical_and_reordered_modules_are_rejected() {
        let manifest = core_compatibility_manifest();
        assert_eq!(
            canonical_manifest_digest(&manifest),
            canonical_manifest_digest(&manifest.clone()),
        );
        let mut reordered = manifest;
        reordered.modules.swap(0, 1);
        assert_eq!(
            canonical_manifest_digest(&reordered)
                .expect_err("non-canonical Module order must fail")
                .axis,
            CompatibilityAxis::Manifest,
        );
    }

    #[test]
    fn transport_four_shutdown_does_not_accept_legacy_handoff_or_extra_fields() {
        assert!(
            serde_json::from_value::<ShutdownRequest>(serde_json::json!({
                "version_handoff": null
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<ShutdownRequest>(serde_json::json!({
                "kind": "shutdown",
                "version_handoff": null
            }))
            .is_err()
        );
        assert_eq!(
            serde_json::from_value::<ShutdownRequest>(serde_json::json!({
                "kind": "shutdown"
            }))
            .expect("strict shutdown"),
            ShutdownRequest::Shutdown,
        );
    }
}
