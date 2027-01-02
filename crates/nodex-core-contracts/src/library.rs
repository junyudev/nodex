use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use serde_json::Value;

pub use crate::library_import::*;

use crate::agent::{
    AgentExecutionAuthorization, AgentOperationPreparation, AgentPreparedExecution,
};
use crate::database::{
    DatabaseGroupScope, DatabaseIntent, DatabaseListMoveTarget, DatabaseListProjectionExpectation,
    DatabasePageLayout, DatabasePropertyDescriptor, DatabaseViewLayout,
    DatabaseViewPreferencesOverrideInput,
};
use crate::document::{ContentRoutingContext, DocumentHeadRevision};
use crate::{ApplyResponse, ModuleMutationReceipt, ModuleName, VersionedModuleContract};

pub const LIBRARY_CONTRACT_VERSION: u32 = 64;

/// A person in the Library. Removing a Member retains references and identity.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Member {
    pub id: String,
    pub library_id: String,
    pub display_name: String,
    pub lifecycle: MemberLifecycle,
    pub role: MemberRole,
    pub revision: i64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum MemberRole {
    Owner,
    Member,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum MemberLifecycle {
    Active,
    Removed,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Ord, PartialOrd, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum PageAssignee {
    Member {
        member_id: String,
    },
    Agent {
        instance_id: String,
        model: String,
        effort: Option<String>,
    },
}

impl PageAssignee {
    pub fn agent_selection(&self) -> Option<AgentWorkSelection> {
        let Self::Agent {
            instance_id,
            model,
            effort,
        } = self
        else {
            return None;
        };
        Some(AgentWorkSelection {
            instance_id: instance_id.clone(),
            model: model.clone(),
            effort: effort.clone(),
        })
    }
}

/// One revision fences assignment and consent together, including consent revocation.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PageWork {
    pub owner: String,
    #[serde(deserialize_with = "required_nullable_assignee")]
    #[schema(required = true)]
    pub assignee: Option<PageAssignee>,
    pub auto_start: bool,
}

fn required_nullable_assignee<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<PageAssignee>, D::Error> {
    Option::<PageAssignee>::deserialize(deserializer)
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentWorkSelection {
    pub instance_id: String,
    pub model: String,
    #[serde(deserialize_with = "required_nullable_effort")]
    #[schema(required = true)]
    pub effort: Option<String>,
}

fn required_nullable_effort<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    Option::<String>::deserialize(deserializer)
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryRouteTarget {
    Page { page_id: String },
    Database { database_id: String },
    Canvas { canvas_id: String },
    View { view_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryResourceTarget {
    Page { page_id: String },
    Database { database_id: String },
    Canvas { canvas_id: String },
    File { file_id: String },
}

/// Resources with a Block placement in Library navigation. Files have independent
/// identity and authorization; Page entries never give them a Block placement.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryPlacedResourceTarget {
    Page { page_id: String },
    Database { database_id: String },
    Canvas { canvas_id: String },
}

impl From<LibraryPlacedResourceTarget> for LibraryResourceTarget {
    fn from(target: LibraryPlacedResourceTarget) -> Self {
        match target {
            LibraryPlacedResourceTarget::Page { page_id } => Self::Page { page_id },
            LibraryPlacedResourceTarget::Database { database_id } => Self::Database { database_id },
            LibraryPlacedResourceTarget::Canvas { canvas_id } => Self::Canvas { canvas_id },
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryNavigationParent {
    Library,
    Page { page_id: String },
    Database { database_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPlacementAnchor {
    pub block_id: String,
    pub expected_location_revision: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryWriteParent {
    Library {
        before: Option<LibraryPlacementAnchor>,
    },
    Page {
        page_id: String,
        expected_document_generation: i64,
        expected_document_head_seq: i64,
        before: Option<LibraryPlacementAnchor>,
        insertion: Option<LibraryPageInsertion>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryPageInsertion {
    Append {
        parent_block_id: Option<String>,
    },
    Before {
        parent_block_id: Option<String>,
        anchor_block_id: String,
    },
    ReplaceEmptyParagraph {
        block_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LibraryPageMentionHost {
    pub page_id: String,
    pub document_id: String,
    pub expected_document_generation: i64,
    pub expected_document_head_seq: i64,
    pub block_id: String,
    pub expected_content: Vec<Value>,
    pub replacement_content: Vec<Value>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LibraryPageMentionDestination {
    pub page_id: String,
    pub document_id: String,
    pub expected_document_generation: i64,
    pub expected_document_head_seq: i64,
    pub insertion: LibraryPageInsertion,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageMentionDestinationHead {
    pub page_id: String,
    pub document_id: String,
    pub document_generation: i64,
    pub document_head_seq: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryCanvasDestination {
    Library {
        before: Option<LibraryPlacementAnchor>,
    },
    Page {
        page_id: String,
        expected_document_generation: i64,
        expected_document_head_seq: i64,
        insertion: LibraryPageInsertion,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryPageCopyDestination {
    Library {
        before: Option<LibraryPlacementAnchor>,
    },
    Page {
        page_id: String,
        expected_document_generation: i64,
        expected_document_head_seq: i64,
        before: Option<LibraryPlacementAnchor>,
    },
    DataSource {
        data_source_id: String,
        expected_data_source_revision: i64,
        values: Vec<LibraryPageCopyValue>,
        view: Option<LibraryPageCopyViewPlacement>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LibraryPageCopyValue {
    pub property_id: String,
    pub value: Value,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageCopyViewPlacement {
    pub view_id: String,
    pub expected_view_revision: i64,
    #[serde(
        default,
        deserialize_with = "deserialize_group_choice",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type = Option<String>)]
    pub group_key: Option<Option<String>>,
    pub before: Option<LibraryPageCopyPositionAnchor>,
}

fn deserialize_group_choice<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(deserializer).map(Some)
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageCopyPositionAnchor {
    pub page_id: String,
    pub expected_position_revision: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryAgentSiblingAnchor {
    Start,
    End,
    Before { block_id: String },
    After { block_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryPageWriteDestination {
    Library {
        at: Option<LibraryAgentSiblingAnchor>,
    },
    Page {
        page_id: String,
        at: Option<LibraryAgentSiblingAnchor>,
    },
    DataSource {
        data_source_id: String,
        view_id: Option<String>,
        group: Option<DatabaseGroupScope>,
        at: Option<LibraryAgentSiblingAnchor>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum LibraryAgentPageDestination {
    Library {
        at: Option<LibraryAgentSiblingAnchor>,
    },
    Page {
        page_id: String,
        at: Option<LibraryAgentSiblingAnchor>,
    },
    DataSource {
        data_source_id: String,
        #[serde(default)]
        values: Vec<LibraryPageCopyValue>,
        view_id: Option<String>,
        #[serde(
            default,
            deserialize_with = "deserialize_group_choice",
            skip_serializing_if = "Option::is_none"
        )]
        #[schema(value_type = Option<String>)]
        group_key: Option<Option<String>>,
        at: Option<LibraryAgentSiblingAnchor>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentPageCopyRequest {
    pub source_page_id: String,
    pub destination: LibraryAgentPageDestination,
    pub include_block_map: bool,
    pub include_etags: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentCreatePageDraft {
    pub title_markdown: String,
    pub markdown: String,
    pub values: Vec<LibraryPageCopyValue>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentCreatePagesRequest {
    pub destination: LibraryAgentPageDestination,
    pub pages: Vec<LibraryAgentCreatePageDraft>,
    pub include_block_ids: bool,
    pub include_etags: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentMovePagesRequest {
    pub page_ids: Vec<String>,
    pub destination: LibraryAgentPageDestination,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentDocumentHead {
    pub document_id: String,
    pub generation: i64,
    pub expected_head_seq: i64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentPageCopyPreparation {
    pub preparation: AgentOperationPreparation,
    pub page_id: String,
    pub body_block_count: u32,
    pub document_heads: Vec<LibraryAgentDocumentHead>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination: Option<LibraryPageCopyDestination>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination_document: Option<LibraryAgentDocumentHead>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination_database_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub committed: Option<Box<ApplyResponse<LibraryCommitValue, LibraryReceipt>>>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentPageEtags {
    pub title: String,
    pub body: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentPageCopyResult {
    pub source_page_id: String,
    pub page_id: String,
    pub page_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<LibraryPageWorkflowStatusValue>,
    pub location: LibraryAgentPageLocation,
    pub body_blocks_created: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block_map: Option<std::collections::BTreeMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub etags: Option<LibraryAgentPageEtags>,
    pub document_commits: Vec<LibraryBlockTransferDocumentCommit>,
    pub affected_database_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentCreatePagePreparation {
    pub page_id: String,
    pub body_block_ids: Vec<String>,
    pub primary_membership_id: String,
    pub target_membership_id: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentCreatePagesPreparation {
    pub preparation: AgentOperationPreparation,
    pub pages: Vec<LibraryAgentCreatePagePreparation>,
    pub document_heads: Vec<LibraryAgentDocumentHead>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination: Option<LibraryPageCopyDestination>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination_document: Option<LibraryAgentDocumentHead>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination_database_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub committed: Option<Box<ApplyResponse<LibraryCommitValue, LibraryReceipt>>>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentCreatedPage {
    pub page_id: String,
    pub page_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<LibraryPageWorkflowStatusValue>,
    pub location: LibraryAgentPageLocation,
    pub body_blocks_created: u32,
    pub block_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub etags: Option<LibraryAgentPageEtags>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentCreatePagesResult {
    pub pages: Vec<LibraryAgentCreatedPage>,
    pub document_commits: Vec<LibraryBlockTransferDocumentCommit>,
    pub affected_database_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentMovePagePreparation {
    pub page_id: String,
    pub source: LibraryBlockTransferSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_document_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_database_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentMovePagesPreparation {
    pub preparation: AgentOperationPreparation,
    pub pages: Vec<LibraryAgentMovePagePreparation>,
    pub document_heads: Vec<LibraryAgentDocumentHead>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination: Option<LibraryPageCopyDestination>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination_document: Option<LibraryAgentDocumentHead>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination_database_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub committed: Option<Box<ApplyResponse<LibraryCommitValue, LibraryReceipt>>>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentMovedPage {
    pub page_id: String,
    pub page_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<LibraryPageWorkflowStatusValue>,
    pub location: LibraryAgentPageLocation,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentMovePagesResult {
    pub pages: Vec<LibraryAgentMovedPage>,
    pub document_commits: Vec<LibraryBlockTransferDocumentCommit>,
    pub affected_database_ids: Vec<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryBlockTransferMode {
    Move,
    Copy,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryPagePromotionPolicy {
    Literal,
    TaskShorthandV1,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryBlockTransferSource {
    Library { library_id: String },
    Page { page_id: String },
    Document { document_id: String },
    DataSource { data_source_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryBlockTransferTarget {
    Library {
        library_id: String,
        before_block_id: Option<String>,
    },
    Page {
        page_id: String,
        parent_block_id: Option<String>,
        before_block_id: Option<String>,
    },
    Document {
        document_id: String,
        parent_block_id: Option<String>,
        before_block_id: Option<String>,
    },
    DataSource {
        data_source_id: String,
        placement: Box<LibraryBlockTransferDataSourcePlacement>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryBlockTransferDataSourcePlacement {
    Direct {
        view_id: String,
        preferences_override: DatabaseViewPreferencesOverrideInput,
        #[serde(
            default,
            deserialize_with = "deserialize_group_choice",
            skip_serializing_if = "Option::is_none"
        )]
        #[schema(value_type = Option<String>)]
        group_key: Option<Option<String>>,
        before_page_id: Option<String>,
        #[serde(default)]
        sorted_property_values: Vec<LibraryPageCopyValue>,
    },
    ListOccurrence {
        view_id: String,
        preferences_override: DatabaseViewPreferencesOverrideInput,
        expected_projection: DatabaseListProjectionExpectation,
        target: DatabaseListMoveTarget,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryBlockTransferLogicalIntent {
    #[serde(default, skip)]
    #[schema(ignore)]
    pub actor: Value,
    pub mode: LibraryBlockTransferMode,
    pub root_block_ids: Vec<String>,
    pub causal_dependencies: Vec<LibraryBlockTransferDocumentHead>,
    pub source: LibraryBlockTransferSource,
    pub target: LibraryBlockTransferTarget,
    pub promotion_policy: LibraryPagePromotionPolicy,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryBlockTransferPresentationRoot {
    pub source_block_id: String,
    pub result_page_id: String,
    pub transformation_kind: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryBlockTransferPresentationPlan {
    pub operation_id: String,
    pub mode: LibraryBlockTransferMode,
    pub roots: Vec<LibraryBlockTransferPresentationRoot>,
}

/// Exact durable coordinates for a Document mutation fence.
///
/// Structural owner mutations use the same coordinate shape as BlockTransfer:
/// the renderer must flush the live surface first, and Core then rejects a
/// mutation if the durable head has advanced in the meantime.
pub type LibraryDocumentHead = DocumentHeadRevision;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryBlockTransferDocumentHead {
    pub document_id: String,
    pub generation: i64,
    pub expected_head_seq: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryBlockLocation {
    Library {
        library_id: String,
        rank_key: String,
    },
    Document {
        document_id: String,
    },
    DataSource {
        database_id: String,
        data_source_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryBlockTransferDocumentCommit {
    pub document_id: String,
    pub generation: i64,
    pub base_head_seq: i64,
    pub head_seq: i64,
    pub update_id: String,
    pub update: Vec<u8>,
    pub state_vector: Vec<u8>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryBlockTransferUndoToken {
    pub transfer_operation_id: String,
    pub recipe_hash: String,
    pub store_epoch: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageViewPlacementResult {
    pub view_id: String,
    pub group_key: Option<String>,
    pub position_revision: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryTaskShorthandPreservedReason {
    MalformedShorthand,
    NonemptyTitleRequired,
    RichTextBoundary,
    TargetPropertyConflict,
    TargetSchemaIncompatible,
    TagOptionLimit,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryBlockTransferPromotionEvidence {
    NotRequested,
    NotApplicable,
    NoMatch,
    Applied {
        grammar_version: u32,
        priority_option_id: String,
        estimate_option_id: Option<String>,
        tag_option_ids: Vec<String>,
        tag_names: Vec<String>,
        created_tag_option_ids: Vec<String>,
    },
    Preserved {
        grammar_version: u32,
        reason: LibraryTaskShorthandPreservedReason,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LibraryBlockTransferTransformationEvidence {
    pub source_block_id: String,
    pub result_page_id: String,
    pub kind: String,
    pub source_block_type: String,
    pub semantic_title_hash: String,
    pub consumed_property_keys: Vec<String>,
    pub wrapper_reason: Option<String>,
    pub body_root_block_ids: Vec<String>,
    pub source_to_result_block_ids: std::collections::BTreeMap<String, String>,
    pub promotion: LibraryBlockTransferPromotionEvidence,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryBlockTransferResult {
    pub mode: LibraryBlockTransferMode,
    pub source_root_block_ids: Vec<String>,
    pub result_root_block_ids: Vec<String>,
    pub copied_block_ids: std::collections::BTreeMap<String, String>,
    pub transformation_evidence: Vec<LibraryBlockTransferTransformationEvidence>,
    pub final_locations: std::collections::BTreeMap<String, LibraryBlockLocation>,
    pub final_location_revisions: std::collections::BTreeMap<String, i64>,
    pub document_commits: Vec<LibraryBlockTransferDocumentCommit>,
    pub affected_database_ids: Vec<String>,
    /// Current human-readable Page keys for result roots. A present `None`
    /// value means the root is a Page that is not currently in a keyed
    /// Database namespace.
    pub page_keys: std::collections::BTreeMap<String, Option<String>>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub page_statuses: std::collections::BTreeMap<String, LibraryPageWorkflowStatusValue>,
    pub page_etags: std::collections::BTreeMap<String, String>,
    pub move_etags: std::collections::BTreeMap<String, String>,
    pub page_view_placements: std::collections::BTreeMap<String, LibraryPageViewPlacementResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undo_token: Option<LibraryBlockTransferUndoToken>,
    /// A complete symmetric inverse for a surface timeline. Missing means the
    /// entire gesture is a barrier, even if an explicit one-way Undo is available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history: Option<LibraryStructuralHistoryToken>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryBlockTransferUndoResult {
    pub transfer_operation_id: String,
    pub restored_source_root_ids: Vec<String>,
    pub removed_page_ids: Vec<String>,
    pub document_commits: Vec<LibraryBlockTransferDocumentCommit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history: Option<LibraryStructuralHistoryToken>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageRelocationUndoResult {
    pub transfer_operation_id: String,
    pub page_id: String,
    pub final_location: LibraryBlockLocation,
    pub final_location_revision: i64,
    pub document_commits: Vec<LibraryBlockTransferDocumentCommit>,
    pub affected_database_ids: Vec<String>,
    pub page_key: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryStructuralSelection {
    pub source_document_id: String,
    pub root_block_ids: Vec<String>,
    pub source_head: LibraryDocumentHead,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryStructuralTarget {
    pub target_document_id: String,
    pub parent_block_id: Option<String>,
    pub before_block_id: Option<String>,
    pub target_head: LibraryDocumentHead,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryStructuralClipboardToken {
    pub bundle_id: String,
    pub capability: String,
    pub manifest_hash: String,
    pub store_epoch: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryStructuralHistoryToken {
    pub recipe_operation_id: String,
    pub recipe_hash: String,
    pub store_epoch: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum StructuralHistoryState {
    Available,
    Consumed,
    Superseded,
    Unavailable,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryStructuralHistoryState {
    pub token: LibraryStructuralHistoryToken,
    pub state: StructuralHistoryState,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryStructuralDeleteReason {
    Delete,
    Cut {
        bundle: LibraryStructuralClipboardToken,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryStructuralDeleteDirection {
    Backward,
    Forward,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryHeadingLevel {
    One,
    Two,
    Three,
}

/// The lossless ordinary Block shapes supported by the structural Turn into
/// operation. This is intentionally closed: typed owners and atom Blocks need
/// dedicated domain transitions rather than arbitrary type/props patches.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryStructuralTurnIntoTarget {
    Paragraph,
    Heading {
        level: LibraryHeadingLevel,
        toggleable: bool,
    },
    BulletedList,
    NumberedList,
    TodoList,
    ToggleList,
    Quote,
    Callout,
    Prompt,
    Code,
    Equation,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryStructuralReplacementBlock {
    pub block_type: String,
    pub props: std::collections::BTreeMap<String, serde_json::Value>,
    pub content: Option<serde_json::Value>,
    #[schema(no_recursion)]
    pub children: Vec<LibraryStructuralReplacementBlock>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryStructuralReplacement {
    Clipboard {
        bundle: LibraryStructuralClipboardToken,
    },
    Blocks {
        blocks: Vec<LibraryStructuralReplacementBlock>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LibraryLocalHistoryRetention {
    pub surface_id: String,
    pub document_id: String,
    pub generation: i64,
    pub revision: i64,
    pub block_ids: Vec<String>,
    pub retain_document: bool,
    pub closed: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryStructuralEditCommand {
    SetLocalHistoryRetention {
        retention: LibraryLocalHistoryRetention,
    },
    RestoreEditorHistory {
        document_id: String,
        generation: i64,
        patch: crate::document::EditorHistoryPatch,
    },
    CaptureClipboard {
        selection: LibraryStructuralSelection,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        file_export_candidates: Option<Vec<String>>,
    },
    DeleteSelection {
        selection: LibraryStructuralSelection,
        reason: LibraryStructuralDeleteReason,
        direction: LibraryStructuralDeleteDirection,
    },
    PasteClipboard {
        bundle: LibraryStructuralClipboardToken,
        target: LibraryStructuralTarget,
    },
    DuplicateSelection {
        selection: LibraryStructuralSelection,
        target: LibraryStructuralTarget,
    },
    MoveSelection {
        selection: LibraryStructuralSelection,
        target: LibraryStructuralTarget,
    },
    ReplaceSelection {
        selection: LibraryStructuralSelection,
        replacement: LibraryStructuralReplacement,
    },
    TurnSelectionInto {
        selection: LibraryStructuralSelection,
        target: LibraryStructuralTurnIntoTarget,
    },
    MergeBlockBackward {
        selection: LibraryStructuralSelection,
        target_block_id: String,
    },
    ReleaseHistory {
        tokens: Vec<LibraryStructuralHistoryToken>,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryEditorResumeEdge {
    Start,
    End,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryEditorResumeTarget {
    pub block_id: String,
    pub edge: LibraryEditorResumeEdge,
    pub fallback_before_block_id: Option<String>,
    pub fallback_after_block_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryStructuralEditResult {
    pub operation_kind: String,
    pub source_root_block_ids: Vec<String>,
    pub result_root_block_ids: Vec<String>,
    pub copied_block_ids: std::collections::BTreeMap<String, String>,
    pub copied_document_ids: std::collections::BTreeMap<String, String>,
    pub document_commits: Vec<LibraryBlockTransferDocumentCommit>,
    pub affected_page_ids: Vec<String>,
    pub affected_database_ids: Vec<String>,
    pub clipboard: Option<LibraryStructuralClipboardToken>,
    pub history: Option<LibraryStructuralHistoryToken>,
    pub superseded_history_recipe_operation_ids: Vec<String>,
    pub resume: Option<LibraryEditorResumeTarget>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryRead {
    ImportPreview {
        source_path: String,
    },
    Imports {
        limit: Option<u32>,
    },
    Import {
        import_id: String,
    },
    Metadata,
    Members,
    LocalMember,
    Files {
        query: Option<String>,
        lifecycle: LibraryFileLifecycle,
        usage: LibraryFileUsageFilter,
        cursor: Option<String>,
        limit: Option<u32>,
    },
    File {
        file_id: String,
    },
    FilePresentation {
        file_id: String,
        source: LibraryFileReadSource,
        version: Option<i64>,
    },
    FileUsages {
        file_id: String,
        cursor: Option<String>,
        limit: Option<u32>,
    },
    FileVersions {
        file_id: String,
        cursor: Option<String>,
        limit: Option<u32>,
    },
    PageFileInventory {
        page_id: String,
        query: Option<String>,
        cursor: Option<String>,
        limit: Option<u32>,
    },
    ResolvePageFile {
        page_id: String,
        selector: LibraryPageFileSelector,
    },
    StructuralHistoryStates {
        tokens: Vec<LibraryStructuralHistoryToken>,
    },
    BlockTransferPresentationPlan {
        operation_id: String,
        store_epoch: String,
        intent: LibraryBlockTransferLogicalIntent,
    },
    Children {
        parent: LibraryNavigationParent,
        cursor: Option<String>,
        limit: Option<u32>,
        force_include_target: Option<LibraryRouteTarget>,
    },
    StandaloneRoots {
        cursor: Option<String>,
        limit: Option<u32>,
        force_include_target: Option<LibraryPlacedResourceTarget>,
    },
    Path {
        target: LibraryRouteTarget,
    },
    Catalog {
        query: Option<String>,
        kinds: Option<Vec<LibraryCatalogKind>>,
        lifecycle: Option<LibraryLifecycle>,
        cursor: Option<String>,
        limit: Option<u32>,
    },
    MoveDestinations {
        target: LibraryPlacedResourceTarget,
        scope: LibraryMoveDestinationScope,
        cursor: Option<String>,
        limit: Option<u32>,
    },
    PageRelocationDestinations {
        page_id: String,
        scope: LibraryPageRelocationDestinationScope,
        cursor: Option<String>,
        limit: Option<u32>,
    },
    PageMentionDestination {
        page_id: String,
    },
    PageDetail {
        page_id: String,
    },
    PageContent {
        page_id: String,
    },
    PreparePageOperation {
        page_id: String,
        operation: LibraryPageOperation,
    },
    PageProjectionFile {
        page_id: String,
        file_kind: LibraryPageProjectionFileKind,
        prepare: Option<LibraryPagePrepareKind>,
    },
    PageDraftProjection {
        page_id: String,
    },
    AcquireSearchSnapshot {
        scope: LibrarySearchSnapshotScope,
        strict_materialization: bool,
    },
    ReleaseSearchSnapshot {
        lease_id: String,
    },
    AgentBlockTarget {
        block_id: String,
        authorization: Box<AgentExecutionAuthorization>,
    },
    AgentSurfaceDescription {
        authorization: Box<AgentExecutionAuthorization>,
        displayed_routing_context: ContentRoutingContext,
        target: LibraryAgentSurfaceTarget,
    },
    AuthorizeAgentSearch {
        authorization: Box<AgentExecutionAuthorization>,
    },
    AgentSearch {
        authorization: Box<AgentExecutionAuthorization>,
        query: String,
        target: LibraryAgentSearchTarget,
        scope: LibraryAgentSearchScope,
        block_types: Option<Vec<String>>,
        include_archived: bool,
        cursor: Option<String>,
        limit: Option<u32>,
    },
    PageTarget {
        page_id: String,
    },
    PageKeyTarget {
        page_key: String,
    },
    ResourceLocation {
        target: LibraryRouteTarget,
    },
    PageLocation {
        page_id: String,
    },
    CanvasTarget {
        canvas_id: String,
    },
    ViewLocation {
        view_id: String,
    },
    PageLifecyclePreflight {
        page_id: String,
    },
    ProjectPageSearch {
        /// Optional Project placement filter; omitted searches the current Library.
        project_filter_ids: Option<Vec<String>>,
        query: String,
        #[serde(default)]
        instant: bool,
        #[serde(default)]
        exclude_page_ids: Vec<String>,
        data_source_ids: Option<Vec<String>>,
        preferred_project_id: Option<String>,
        recent_page_ids: Vec<String>,
        limit: Option<u32>,
    },
    ProjectBlockSearch {
        query: String,
        project_id: Option<String>,
        preferred_project_id: Option<String>,
        limit: Option<u32>,
    },
    ProjectPageSearchMetadata {
        project_filter_ids: Option<Vec<String>>,
        page_ids: Option<Vec<String>>,
    },
    PageReferenceCandidates {
        query: String,
        limit: Option<u32>,
        source_page_id: Option<String>,
    },
    PageBacklinks {
        target_page_id: String,
        cursor: Option<String>,
        limit: Option<u32>,
    },
    PageHistory {
        page_id: String,
        before: Option<LibraryPageHistoryCursor>,
        limit: Option<u32>,
    },
    PrepareAgentPageCopy {
        operation_id: String,
        store_epoch: String,
        authorization: Box<AgentExecutionAuthorization>,
        request: Box<LibraryAgentPageCopyRequest>,
    },
    PrepareAgentCreatePages {
        operation_id: String,
        store_epoch: String,
        authorization: Box<AgentExecutionAuthorization>,
        request: Box<LibraryAgentCreatePagesRequest>,
    },
    PrepareAgentMovePages {
        operation_id: String,
        store_epoch: String,
        authorization: Box<AgentExecutionAuthorization>,
        request: Box<LibraryAgentMovePagesRequest>,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryCatalogKind {
    Page,
    Database,
    Canvas,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryLifecycle {
    Active,
    Archived,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryNavigationNode {
    Page {
        page_id: String,
        title: String,
        has_children: bool,
        parent_revision: i64,
        metadata_revision: i64,
        document_generation: i64,
        document_head_seq: i64,
        updated_at: String,
    },
    Database {
        database_id: String,
        title: String,
        default_view_id: String,
        has_multiple_views: bool,
        /// The home of an active Project or of the Library Inbox, which cannot be archived.
        is_primary: bool,
        metadata_revision: i64,
        location_revision: i64,
        updated_at: String,
    },
    Canvas {
        canvas_id: String,
        title: String,
        is_primary: bool,
        metadata_revision: i64,
        location_revision: i64,
        document_generation: i64,
        document_head_seq: i64,
        updated_at: String,
    },
    View {
        view_id: String,
        database_id: String,
        data_source_id: String,
        title: String,
        layout: String,
        is_default: bool,
        revision: i64,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryCatalogEntry {
    pub target: LibraryPlacedResourceTarget,
    pub title: String,
    pub kind: LibraryCatalogKind,
    pub lifecycle: LibraryLifecycle,
    pub location_label: String,
    pub location_is_library_root: bool,
    pub updated_at: String,
    pub location_revision: i64,
    pub metadata_revision: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryMoveDestinationScope {
    Suggested,
    Children { parent: LibraryNavigationParent },
    Search { query: String },
    Candidates { page_ids: Vec<String> },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryMoveDestinationEntry {
    pub page_id: String,
    pub title: String,
    pub path: Vec<String>,
    pub has_children: bool,
    pub is_current: bool,
    pub document_generation: i64,
    pub document_head_seq: i64,
    pub updated_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryPageRelocationDestinationScope {
    Databases { query: Option<String> },
    PageSuggested,
    PageChildren { parent: LibraryNavigationParent },
    PageSearch { query: String },
    PageCandidates { page_ids: Vec<String> },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryPageRelocationDestinationKind {
    Library,
    Page,
    Database,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageRelocationDestinationEntry {
    pub key: String,
    pub kind: LibraryPageRelocationDestinationKind,
    pub title: String,
    pub path: Vec<String>,
    pub has_children: bool,
    pub is_current: bool,
    pub updated_at: String,
    pub destination: LibraryPageWriteDestination,
    pub expected_move_etag: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryCanvasLocation {
    Library,
    Page {
        page_id: String,
        document_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryCanvasSummary {
    pub canvas_id: String,
    pub title: String,
    pub lifecycle: String,
    pub is_primary: bool,
    pub location: LibraryCanvasLocation,
    pub metadata_revision: i64,
    pub location_revision: i64,
    pub document_generation: i64,
    pub document_head_seq: i64,
    pub updated_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum LibraryCanvasTarget {
    Missing {
        canvas_id: String,
    },
    Deleted {
        canvas_id: String,
        library_id: String,
    },
    Available {
        summary: LibraryCanvasSummary,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageDocumentDescriptor {
    pub readiness: String,
    pub schema_key: String,
    pub schema_version: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum LibraryPageTarget {
    Missing {
        target_page_id: String,
    },
    InvalidTarget {
        target_page_id: String,
        actual_block_type: String,
    },
    Deleted {
        target_page_id: String,
        library_id: String,
    },
    Available {
        target_page_id: String,
        page: Value,
        document: LibraryPageDocumentDescriptor,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum LibraryPageKeyTarget {
    NotFound,
    Ambiguous,
    Resolved {
        page_id: String,
        current_page_key: Option<String>,
        matched_page_key: String,
        is_current: bool,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryLocationSegment {
    Page {
        page_id: String,
        title: String,
        lifecycle: LibraryLifecycle,
    },
    Database {
        database_id: String,
        title: String,
        default_view_id: String,
        primary_project_id: Option<String>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum LibraryResourceLocation {
    Missing {
        target: LibraryRouteTarget,
    },
    Available {
        target: LibraryRouteTarget,
        segments: Vec<LibraryLocationSegment>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageLocation {
    pub page_id: String,
    pub project_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryViewLocation {
    pub view_id: String,
    pub data_source_id: String,
    pub database_id: String,
    pub project_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryPageLifecycleParent {
    Library { library_id: String },
    Page { page_id: String },
    DataSource { data_source_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageLifecycleDocument {
    pub document_id: String,
    pub generation: i64,
    pub head_seq: i64,
    pub readiness: String,
    pub authority: String,
    pub schema_key: String,
    pub schema_version: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageLifecyclePosition {
    pub rank_key: String,
    pub revision: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageLifecycleMembership {
    pub membership_id: String,
    pub database_id: String,
    pub data_source_id: String,
    pub membership_revision: i64,
    pub view_id: String,
    pub view_revision: i64,
    pub status_property_id: Option<String>,
    pub status_value_revision: Option<i64>,
    pub status: Option<LibraryPageWorkflowStatus>,
    pub position: Option<LibraryPageLifecyclePosition>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageLifecycleRestoreMembership {
    pub membership_id: String,
    pub database_id: String,
    pub data_source_id: String,
    pub status: Option<LibraryPageWorkflowStatus>,
    pub view_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageLifecycleRestoreEvidence {
    pub delete_operation_id: String,
    pub previous_lifecycle: LibraryLifecycle,
    pub membership: Option<LibraryPageLifecycleRestoreMembership>,
    pub nested_parent: Option<LibraryPageLifecycleNestedParent>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageLifecycleAuthority {
    pub page_id: String,
    pub lifecycle: String,
    pub parent: LibraryPageLifecycleParent,
    pub library_rank_key: Option<String>,
    pub metadata_revision: i64,
    pub parent_revision: i64,
    pub document: LibraryPageLifecycleDocument,
    pub membership: Option<LibraryPageLifecycleMembership>,
    pub restore_evidence: Option<LibraryPageLifecycleRestoreEvidence>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageLifecyclePreflight {
    pub default_view: Value,
    pub tags_property: Value,
    pub reserved_block_type: Option<String>,
    pub page: Option<LibraryPageLifecycleAuthority>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageLifecycleTagOption {
    pub option_id: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageLifecycleRestorePosition {
    pub view_id: String,
    pub before_view_page_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageLifecycleMutationMembership {
    pub membership_id: String,
    pub database_id: String,
    pub data_source_id: String,
    pub status: Option<LibraryPageWorkflowStatus>,
    pub position: Option<LibraryPageLifecycleRestorePosition>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryPageLifecycleViewPlacement {
    Start,
    End,
    Before { page_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
// This pre-release tagged union changes through coordinated Core protocol
// generation. The large create payload is boxed by
// `LibraryIntent::ApplyPageLifecycle`; boxing individual fields would not
// reduce the request retained by the transport.
#[allow(clippy::large_enum_variant)]
pub enum LibraryPageLifecycleMutation {
    CreatePage {
        page_id: String,
        title: String,
        rich_title: Option<Value>,
        markdown: String,
        status: Option<LibraryPageWorkflowStatus>,
        priority: Option<String>,
        estimate: Option<String>,
        due_date: Option<String>,
        scheduled_start: Option<String>,
        scheduled_end: Option<String>,
        is_all_day: bool,
        recurrence: Option<Value>,
        reminders: Vec<Value>,
        schedule_timezone: Option<String>,
        assignee: Option<PageAssignee>,
        run_in_target: String,
        run_in_local_path: Option<String>,
        run_in_base_branch: Option<String>,
        run_in_worktree_path: Option<String>,
        run_in_environment_path: Option<String>,
        before_block_id: Option<String>,
        view_placement: LibraryPageLifecycleViewPlacement,
        data_source_id: String,
        tag_option_ids: Vec<String>,
        new_tag_options: Vec<LibraryPageLifecycleTagOption>,
        expected_tags_property_revision: i64,
    },
    ArchivePage {
        page_id: String,
        expected_metadata_revision: i64,
    },
    UnarchivePage {
        page_id: String,
        expected_metadata_revision: i64,
    },
    DeletePage {
        page_id: String,
        expected_metadata_revision: i64,
        expected_parent_revision: i64,
        parent_document_head: Option<LibraryDocumentHead>,
    },
    RestorePage {
        page_id: String,
        delete_operation_id: String,
        expected_metadata_revision: i64,
        expected_parent_revision: i64,
        membership: Option<LibraryPageLifecycleMutationMembership>,
        before_block_id: Option<String>,
        parent_document_head: Option<LibraryDocumentHead>,
    },
    MovePageInLibrary {
        page_id: String,
        expected_parent_revision: i64,
        before_block_id: Option<String>,
    },
}

impl LibraryPageLifecycleMutation {
    pub fn page_id(&self) -> &str {
        match self {
            Self::CreatePage { page_id, .. }
            | Self::ArchivePage { page_id, .. }
            | Self::UnarchivePage { page_id, .. }
            | Self::DeletePage { page_id, .. }
            | Self::RestorePage { page_id, .. }
            | Self::MovePageInLibrary { page_id, .. } => page_id,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryPageLifecycleState {
    Active,
    Archived,
    Deleted,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageLifecycleDeletedBlock {
    pub block_id: String,
    pub metadata_revision: i64,
    /// Post-delete metadata revision for an independent typed-owner
    /// authority, when this indexed Block has one.
    pub resource_metadata_revision: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageLifecycleDeleteEvidence {
    pub previous_lifecycle: LibraryLifecycle,
    pub membership: Option<LibraryPageLifecycleMutationMembership>,
    pub tombstoned_blocks: Vec<LibraryPageLifecycleDeletedBlock>,
    pub indexed_document_ids: Vec<String>,
    pub nested_parent: Option<LibraryPageLifecycleNestedParent>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageLifecycleNestedParent {
    pub document_id: String,
    pub parent_block_id: Option<String>,
    pub before_block_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageLifecycleMutationReceipt {
    pub operation_kind: String,
    pub page_id: String,
    pub metadata_revision: i64,
    pub parent_revision: i64,
    pub lifecycle: LibraryPageLifecycleState,
    pub document_id: String,
    pub document_generation: i64,
    pub document_head_seq: i64,
    pub database_id: Option<String>,
    pub data_source_id: Option<String>,
    pub membership_id: Option<String>,
    pub view_id: Option<String>,
    pub library_rank_key: Option<String>,
    pub view_rank_key: Option<String>,
    pub created_block_ids: Vec<String>,
    pub created_tag_option_ids: Vec<String>,
    pub delete_evidence: Option<LibraryPageLifecycleDeleteEvidence>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryBlockPropertyFieldMutation {
    IntrinsicSet {
        block_id: String,
        property_key: String,
        expected_revision: i64,
        value: Value,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryBlockPropertyMutation {
    #[serde(default, skip)]
    #[schema(ignore)]
    pub actor: Value,
    pub client_session_id: Option<String>,
    pub fields: Vec<LibraryBlockPropertyFieldMutation>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryBlockPropertyMutationErrorCode {
    InvalidPropertyMutationRequest,
    MutationIdCollision,
    ProjectNotFound,
    BlockNotFound,
    BlockNotActive,
    BlockTypeMismatch,
    PropertyNotFound,
    PropertyTypeMismatch,
    PropertyValueInvalid,
    PropertyValueCorrupt,
    PropertyConflict,
    Unknown,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryBlockPropertyMutationError {
    pub code: LibraryBlockPropertyMutationErrorCode,
    pub message: String,
    pub retryable: bool,
    pub field_path: Option<String>,
    pub expected_revision: Option<i64>,
    pub actual_revision: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "scope", rename_all = "snake_case")]
pub enum LibraryBlockPropertyFieldResult {
    Intrinsic {
        path: String,
        block_id: String,
        property_key: String,
        operation: String,
        revision: i64,
        value: Value,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum LibraryBlockPropertyMutationOutcome {
    Committed {
        fields: Vec<LibraryBlockPropertyFieldResult>,
        block_metadata_revisions: std::collections::BTreeMap<String, i64>,
    },
    Rejected {
        error: LibraryBlockPropertyMutationError,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryBlockPropertyMutationReceipt {
    pub outcome: LibraryBlockPropertyMutationOutcome,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageIntrinsicProperty {
    pub key: String,
    pub value_type: String,
    pub value: Value,
    pub revision: i64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageMembership {
    pub membership_id: String,
    pub data_source_id: String,
    pub revision: i64,
    pub created_at: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryPageDataSourceContext {
    Standalone,
    Member {
        page_key: Option<String>,
        membership: Box<LibraryPageMembership>,
        database: Value,
        data_source: Value,
        properties: Vec<DatabasePropertyDescriptor>,
        page_layout: DatabasePageLayout,
        values: std::collections::BTreeMap<String, Value>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageDetail {
    pub library_id: String,
    pub store_epoch: String,
    pub commit_seq: i64,
    pub page: Value,
    pub document: LibraryPageDocumentDescriptor,
    pub intrinsic_properties: Vec<LibraryPageIntrinsicProperty>,
    pub data_source_context: LibraryPageDataSourceContext,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageContent {
    pub library_id: String,
    pub store_epoch: String,
    pub commit_seq: i64,
    pub page_id: String,
    pub metadata_revision: i64,
    pub document_id: String,
    pub document_generation: i64,
    pub document_head_seq: i64,
    pub schema_key: String,
    pub schema_version: i64,
    pub title: String,
    pub rich_title: Value,
    pub body_markdown: String,
    pub plain_text: String,
    pub preview: String,
    pub references: Vec<LibraryContentReference>,
    pub asset_refs: Vec<LibraryContentAssetReference>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryFileLifecycle {
    Live,
    Trashed,
}

/// One authorized content target. Historical names and bytes are independent
/// of the shared File's current metadata and head.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryFilePresentation {
    pub file_id: String,
    pub version: i64,
    pub default_name: String,
    pub mime_type: String,
    pub byte_length: u64,
    pub blob_etag: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryFile {
    pub file_id: String,
    pub library_id: String,
    pub default_name: String,
    pub head_version: i64,
    pub revision: i64,
    pub lifecycle: LibraryFileLifecycle,
    pub mime_type: String,
    pub byte_length: u64,
    pub blob_etag: String,
    pub created_by: crate::Actor,
    pub created_by_turn_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryFileVersion {
    pub file_id: String,
    pub version: i64,
    pub mime_type: String,
    pub byte_length: u64,
    pub blob_etag: String,
    pub actor: crate::Actor,
    pub turn_id: Option<String>,
    pub operation_id: String,
    pub occurred_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryFilePage {
    pub items: Vec<LibraryFile>,
    /// For each item whose picture says every word of the query, the words around them.
    #[serde(default)]
    pub picture_matches: Vec<LibraryFilePictureMatch>,
    #[serde(default)]
    pub picture_coverage: LibraryPictureCoverage,
    pub next_cursor: Option<String>,
    pub has_more: bool,
    pub total: u64,
}

/// Words recognized in a picture. Nobody wrote them, and the recognition can be wrong.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryFilePictureMatch {
    pub file_id: String,
    pub parts: Vec<LibraryPageSearchTextPart>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryFileUsageFilter {
    All,
    Unused,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryFileVersionPage {
    pub items: Vec<LibraryFileVersion>,
    pub next_cursor: Option<String>,
    pub has_more: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryFileChange {
    Create {
        file_id: String,
        default_name: String,
        mime_type: String,
        prepared_blob_receipt_id: String,
    },
    ReplaceContent {
        file_id: String,
        expected_revision: i64,
        expected_head_version: i64,
        mime_type: String,
        prepared_blob_receipt_id: String,
    },
    Rename {
        file_id: String,
        expected_revision: i64,
        default_name: String,
    },
    Trash {
        file_id: String,
        expected_revision: i64,
    },
    Restore {
        file_id: String,
        expected_revision: i64,
    },
    Purge {
        file_id: String,
        expected_revision: i64,
    },
    Fork {
        source_file_id: String,
        source_version: i64,
        source: LibraryFileReadSource,
        file_id: String,
        default_name: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryFileUsage {
    pub title: String,
    pub lifecycle: LibraryPageLifecycleState,
    pub target: LibraryPlacedResourceTarget,
    pub logical_path: Option<String>,
    pub occurrence_count: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryFileUsagePage {
    pub items: Vec<LibraryFileUsage>,
    pub next_cursor: Option<String>,
    pub has_more: bool,
    pub can_trash: bool,
    pub can_restore: bool,
    pub can_purge: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryFileMutationResult {
    pub file_id: String,
    pub revision: i64,
    pub file: Option<LibraryFile>,
}

/// The same Core-authored actor accompanies File creation, versions and attachments.
pub type LibraryPageFileAttachmentActor = crate::Actor;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LibraryPageFileAttachment {
    pub attached_by: LibraryPageFileAttachmentActor,
    /// Core-authored RFC3339 time; unknown historical origins have no time.
    #[schema(required = true)]
    pub attached_at: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageFileEntry {
    pub page_id: String,
    pub file_id: String,
    pub logical_path: String,
    pub attachment: LibraryPageFileAttachment,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageFileItem {
    pub file: LibraryFile,
    pub logical_path: Option<String>,
    /// Null only for a body-only File with no explicit entry.
    #[schema(required = true)]
    pub attachment: Option<LibraryPageFileAttachment>,
    pub body_count: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageFileInventory {
    pub page_id: String,
    pub revision: i64,
    pub body_usage_revision: i64,
    pub files: Vec<LibraryPageFileItem>,
    pub next_cursor: Option<String>,
    pub has_more: bool,
    pub total: u64,
    pub unplaced_total: u64,
    pub placed_total: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryPageFileEntryChange {
    Import {
        file_id: String,
        logical_path: String,
        mime_type: String,
        prepared_blob_receipt_id: String,
        collision_policy: LibraryPageFileCollisionPolicy,
    },
    Attach {
        file_id: String,
        logical_path: String,
        source: LibraryFileReadSource,
        collision_policy: LibraryPageFileCollisionPolicy,
    },
    Rename {
        file_id: String,
        logical_path: String,
    },
    Remove {
        file_id: String,
    },
    Retarget {
        file_id: String,
        replacement_file_id: String,
        source: LibraryFileReadSource,
    },
    Replace {
        file_id: String,
        replacement_file_id: String,
        mime_type: String,
        prepared_blob_receipt_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageFileEntryReceipt {
    pub page_id: String,
    pub manifest_revision: i64,
    pub changed_file_ids: Vec<String>,
    pub created_file_ids: Vec<String>,
    pub replacements: std::collections::BTreeMap<String, String>,
    pub consumed_blob_receipt_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryFileReadSource {
    Direct,
    StructuralClipboard {
        #[serde(flatten)]
        bundle: LibraryStructuralClipboardToken,
    },
    Page {
        page_id: String,
    },
    DocumentRevision {
        document_id: String,
        revision_id: String,
    },
    RecoveryDraft {
        document_id: String,
        draft_id: String,
    },
    Canvas {
        canvas_id: String,
        scene_file_id: String,
    },
    CanvasRevision {
        document_id: String,
        revision_id: String,
        scene_file_id: String,
    },
    CanvasRecovery {
        document_id: String,
        draft_id: String,
        scene_file_id: String,
    },
}

/// An exact read selected by an owning preview. It conveys no authority beyond its source.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryFileReadBinding {
    pub file_id: String,
    pub version: i64,
    pub source: LibraryFileReadSource,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryPageFileSelector {
    FileId { file_id: String },
    Path { logical_path: String },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryPageFileCollisionPolicy {
    Reject,
    Suffix,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PreparedBlobReceipt {
    pub receipt_id: String,
    pub blob_etag: String,
    pub byte_length: u64,
    pub expires_at_unix_ms: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryPageProjectionFileKind {
    BodyMarkdown,
    MetaYaml,
}

/// Page lifecycle preparation is independent of document content.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum LibraryPageOperation {
    Move {
        view_id: Option<String>,
    },
    MoveTo {
        destination: LibraryPageWriteDestination,
    },
    Delete,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(untagged, deny_unknown_fields)]
pub enum LibraryPageOperationValidators {
    Move { move_etag: String },
    Delete { page_etag: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageOperationPreparation {
    pub page_id: String,
    pub page_key: Option<String>,
    pub validators: LibraryPageOperationValidators,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryPagePrepareKind {
    TitleSet,
    DocumentReplace,
    PageDelete,
    PageMove { view_id: Option<String> },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectedPropertyTypeV1 {
    Assignment,
    Text,
    Number,
    Checkbox,
    Select,
    MultiSelect,
    Date,
    Datetime,
    Relation,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectedIdentityV1 {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectedRelationSummaryV1 {
    pub targets: Vec<ProjectedIdentityV1>,
    pub total_count: i64,
    pub unavailable_count: i64,
    pub has_more: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum ProjectedPropertyValueV1 {
    Assignment(PageAssignee),
    Null,
    Text(String),
    Number(f64),
    Checkbox(bool),
    Identity(ProjectedIdentityV1),
    Identities(Vec<ProjectedIdentityV1>),
    Relation(ProjectedRelationSummaryV1),
    Date(String),
    Datetime(String),
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct ProjectedPropertyV1 {
    pub property_id: String,
    pub name: String,
    pub value_type: ProjectedPropertyTypeV1,
    pub value: ProjectedPropertyValueV1,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectedScheduleV1 {
    pub start: String,
    pub end: String,
    pub timezone: Option<String>,
    pub all_day: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct PageMetaProjectionV2 {
    pub id: String,
    pub page_key: Option<String>,
    pub title_markdown: String,
    pub properties: Vec<ProjectedPropertyV1>,
    pub schedule: Option<ProjectedScheduleV1>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageProjectionFileValidators {
    pub title_etag: Option<String>,
    pub body_etag: Option<String>,
    pub page_etag: Option<String>,
    pub move_etag: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageProjectionFile {
    pub version: u32,
    pub library_id: String,
    pub store_epoch: String,
    pub commit_head: i64,
    pub page_id: String,
    pub metadata_revision: i64,
    pub document_id: String,
    pub document_generation: i64,
    pub document_head_seq: i64,
    pub kind: LibraryPageProjectionFileKind,
    pub content: String,
    pub page_key: Option<String>,
    pub metadata: Option<PageMetaProjectionV2>,
    pub validators: LibraryPageProjectionFileValidators,
}

/// UTF-8 byte interval in the draft's exact Nodex Markdown body.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageDraftSpan {
    pub start: usize,
    pub end: usize,
}

/// Authoritative Block correspondence for a draft; descendants own separate spans.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageDraftBlock {
    pub block_id: String,
    pub parent_block_id: Option<String>,
    pub spans: Vec<LibraryPageDraftSpan>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageDraftProjection {
    pub version: u32,
    pub metadata_projection_version: u32,
    pub library_id: String,
    pub store_epoch: String,
    pub commit_head: i64,
    pub page_id: String,
    pub metadata_revision: i64,
    pub document_id: String,
    pub document_generation: i64,
    pub document_head_seq: i64,
    pub meta_yaml: String,
    pub body_markdown: String,
    pub body_blocks: Vec<LibraryPageDraftBlock>,
    pub page_files: LibraryPageFileInventory,
    pub title_etag: String,
    pub body_etag: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibrarySearchSnapshotScope {
    Database { database_id: String },
    DataSource { data_source_id: String },
    Page { page_id: String },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibrarySearchSnapshotOwnerKind {
    Library,
    Database,
    DataSource,
    Page,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibrarySearchSnapshotOwner {
    pub kind: LibrarySearchSnapshotOwnerKind,
    pub id: String,
    pub title: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibrarySearchSnapshotFile {
    pub kind: LibraryPageProjectionFileKind,
    pub sha256: String,
    pub byte_length: u64,
    pub physical_relative_path: String,
    pub logical_path: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibrarySearchSnapshotPage {
    pub page_id: String,
    pub title_markdown: String,
    pub database_id: Option<String>,
    pub data_source_id: Option<String>,
    pub ownership_path: Vec<LibrarySearchSnapshotOwner>,
    pub metadata_revision: i64,
    pub document_generation: i64,
    pub document_head_seq: i64,
    pub data_source_schema_revision: Option<i64>,
    pub property_revisions: std::collections::BTreeMap<String, i64>,
    pub value_revisions: std::collections::BTreeMap<String, i64>,
    pub schedule_revision: Option<i64>,
    pub title_sha256: String,
    pub meta: LibrarySearchSnapshotFile,
    pub body: LibrarySearchSnapshotFile,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibrarySearchSnapshotWarning {
    MaterializationStale { page_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibrarySearchSnapshotManifest {
    pub version: u32,
    pub projection_version: u32,
    pub library_id: String,
    pub project_id: Option<String>,
    pub store_epoch: String,
    pub commit_head: i64,
    pub scope: LibrarySearchSnapshotScope,
    pub pages: Vec<LibrarySearchSnapshotPage>,
    pub warnings: Vec<LibrarySearchSnapshotWarning>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibrarySearchSnapshotLease {
    pub lease_id: String,
    pub expires_at_unix_ms: i64,
    pub physical_root: String,
    pub manifest: LibrarySearchSnapshotManifest,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibrarySearchSnapshotRelease {
    pub lease_id: String,
    pub released: bool,
}

/// A semantic content target, independent of the renderer's current routing context.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum LibraryAgentSurfaceTarget {
    Page {
        page_id: String,
    },
    DatabaseView {
        target: LibraryAgentSurfaceViewTarget,
    },
    Canvas {
        canvas_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum LibraryAgentSurfaceViewTarget {
    ProjectDefault,
    DatabaseDefault { database_id: String },
    View { view_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentSurfaceMetadata {
    pub title: String,
    pub library_id: String,
    /// Presentation context for resolving the selected surface.
    pub displayed_routing_context: ContentRoutingContext,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryAgentSurface {
    Page {
        page_id: String,
        #[serde(flatten)]
        metadata: LibraryAgentSurfaceMetadata,
    },
    DatabaseView {
        database_id: String,
        data_source_id: String,
        view_id: String,
        layout: DatabaseViewLayout,
        #[serde(flatten)]
        metadata: LibraryAgentSurfaceMetadata,
    },
    Canvas {
        canvas_id: String,
        #[serde(flatten)]
        metadata: LibraryAgentSurfaceMetadata,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum LibraryAgentSurfaceDescription {
    Available {
        #[serde(flatten)]
        surface: LibraryAgentSurface,
    },
    Unavailable,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct LibraryAgentBlockTarget {
    pub block_id: String,
    pub block_type: String,
    pub lifecycle: String,
    pub owner_page_id: String,
    pub document_id: String,
    pub document_generation: i64,
    pub document_head_seq: i64,
    pub owner_page: Box<LibraryPageDetail>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryContentReference {
    Page {
        #[serde(rename = "sourceBlockId")]
        source_block_id: String,
        #[serde(rename = "targetPageId")]
        target_page_id: String,
        presentation: LibraryPageReferencePresentation,
        #[serde(rename = "occurrenceCount")]
        occurrence_count: u32,
    },
    Block {
        #[serde(rename = "sourceBlockId")]
        source_block_id: String,
        #[serde(rename = "targetBlockId")]
        target_block_id: String,
        #[serde(rename = "displayHint", skip_serializing_if = "Option::is_none")]
        display_hint: Option<String>,
    },
    DatabaseView {
        #[serde(rename = "sourceBlockId")]
        source_block_id: String,
        #[serde(rename = "databaseViewId")]
        database_view_id: String,
        #[serde(rename = "displayHint", skip_serializing_if = "Option::is_none")]
        display_hint: Option<String>,
    },
    Session {
        #[serde(rename = "sourceBlockId")]
        source_block_id: String,
        #[serde(rename = "targetSessionId")]
        target_session_id: String,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum LibraryContentAssetKind {
    Image,
    Attachment,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LibraryContentAssetReference {
    pub source_block_id: String,
    pub kind: LibraryContentAssetKind,
    pub source: String,
    pub managed_file_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_id: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibrarySearchSourceKind {
    DocumentTitle,
    DocumentBlock,
    /// At least one word was recognized in the Block's picture.
    Picture,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryAgentSearchTarget {
    Pages,
    Blocks,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryAgentSearchScope {
    Library,
    Database { database_id: String },
    DataSource { data_source_id: String },
    Page { page_id: String },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryAgentSearchMatchQuality {
    Exact,
    Prefix,
    Joined,
    Stem,
    Typo,
    Infix,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryAgentPageLocation {
    Library { library_id: String },
    Page { page_id: String },
    DataSource { data_source_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "source", rename_all = "snake_case")]
pub enum LibraryAgentPageSearchMatch {
    PageKey {
        quality: LibraryAgentSearchMatchQuality,
        page_key: String,
        is_current: bool,
    },
    Identity {
        quality: LibraryAgentSearchMatchQuality,
        excerpt: String,
    },
    Title {
        quality: LibraryAgentSearchMatchQuality,
        excerpt: String,
    },
    Property {
        quality: LibraryAgentSearchMatchQuality,
        property_id: String,
        property_name: String,
        excerpt: String,
    },
    Context {
        quality: LibraryAgentSearchMatchQuality,
        excerpt: String,
    },
    Body {
        quality: LibraryAgentSearchMatchQuality,
        block_id: String,
        block_type: String,
        excerpt: String,
    },
    /// Words recognized in a picture. They are not text anyone wrote in the Page, and the
    /// recognition can be wrong.
    Picture {
        quality: LibraryAgentSearchMatchQuality,
        file_id: String,
        /// The Block that shows the picture; absent for a picture that is only in the Page's Files.
        block_id: Option<String>,
        excerpt: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryAgentSearchResult {
    Page {
        id: String,
        page_key: Option<String>,
        title: String,
        location: LibraryAgentPageLocation,
        matches: Vec<LibraryAgentPageSearchMatch>,
    },
    Block {
        id: String,
        block_type: String,
        owner_page_id: String,
        source: LibrarySearchSourceKind,
        quality: LibraryAgentSearchMatchQuality,
        excerpt: String,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryPageWorkflowStatus {
    Triage,
    Plan,
    Doing,
    Review,
    Done,
    Canceled,
}

/// A Page's stage identity and current Source-owned display name.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageWorkflowStatusValue {
    pub option_id: LibraryPageWorkflowStatus,
    pub label: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryProjectPageSearchHit {
    /// Optional Project association for presentation, independent of caller routing.
    pub project_id: Option<String>,
    pub page_id: String,
    pub archived: bool,
    /// Weakest required word, in the kernel's common field order.
    pub text_rank: Option<u32>,
    pub ordered: bool,
    pub page_key: Option<String>,
    pub title: String,
    pub status: Option<LibraryPageWorkflowStatusValue>,
    pub priority: Option<String>,
    pub tags: Vec<LibraryPageSearchOption>,
    pub assignee: Option<PageAssignee>,
    pub owner: Option<String>,
    pub location_label: String,
    pub title_parts: Vec<LibraryPageSearchTextPart>,
    pub excerpt: Option<String>,
    pub excerpt_parts: Vec<LibraryPageSearchTextPart>,
    pub matches: Vec<LibraryPageSearchMatch>,
    pub updated_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryProjectBlockSearchHit {
    pub block_id: String,
    pub page_id: String,
    pub title: String,
    pub project_id: Option<String>,
    pub location_label: String,
    pub archived: bool,
    pub text_rank: u32,
    pub ordered: bool,
    pub source: LibrarySearchSourceKind,
    pub parts: Vec<LibraryPageSearchTextPart>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum LibraryPageSearchPriority {
    P0Critical,
    P1High,
    P2Medium,
    P3Low,
}

/// Core-authored, authorization-filtered metadata used by the renderer's
/// synchronous Page-search preview. It is always carried by a commit-fenced
/// Library read snapshot and is not a second durable authority.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageSearchMetadataDocument {
    pub page_id: String,
    #[schema(required = true)]
    pub page_key: Option<String>,
    pub title: String,
    pub preview: String,
    #[schema(required = true)]
    pub status: Option<LibraryPageWorkflowStatusValue>,
    #[schema(required = true, value_type = Option<LibraryPageSearchPriority>)]
    pub priority: Option<String>,
    pub tags: Vec<LibraryPageSearchOption>,
    #[schema(required = true)]
    pub assignee: Option<PageAssignee>,
    pub owner: Option<String>,
    pub location_label: String,
    pub updated_at: String,
    pub properties: Vec<LibraryPageSearchMetadataProperty>,
    pub project_ids: Vec<String>,
    pub data_source_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageSearchMetadataProperty {
    pub property_id: String,
    pub property_name: String,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageSearchTextPart {
    pub text: String,
    pub highlighted: bool,
    /// The text was recognized in a picture.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub picture: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageSearchOption {
    pub data_source_id: String,
    pub property_id: String,
    pub option_id: String,
    pub label: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryPageSearchMatchQuality {
    Exact,
    Prefix,
    Joined,
    Stem,
    Typo,
    Infix,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "source", rename_all = "snake_case")]
pub enum LibraryPageSearchMatch {
    PageKey {
        quality: LibraryPageSearchMatchQuality,
        page_key: String,
        is_current: bool,
        parts: Vec<LibraryPageSearchTextPart>,
    },
    Identity {
        quality: LibraryPageSearchMatchQuality,
        parts: Vec<LibraryPageSearchTextPart>,
    },
    Title {
        quality: LibraryPageSearchMatchQuality,
        parts: Vec<LibraryPageSearchTextPart>,
    },
    Property {
        quality: LibraryPageSearchMatchQuality,
        property_id: String,
        property_name: String,
        parts: Vec<LibraryPageSearchTextPart>,
    },
    Context {
        quality: LibraryPageSearchMatchQuality,
        parts: Vec<LibraryPageSearchTextPart>,
    },
    Body {
        quality: LibraryPageSearchMatchQuality,
        block_id: String,
        block_type: String,
        parts: Vec<LibraryPageSearchTextPart>,
    },
    /// Words recognized in a picture. They are not text anyone wrote in the Page, and the
    /// recognition can be wrong.
    Picture {
        quality: LibraryPageSearchMatchQuality,
        file_id: String,
        /// The Block that shows the picture; absent for a picture that is only in the Page's Files.
        block_id: Option<String>,
        parts: Vec<LibraryPageSearchTextPart>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageReferenceCandidate {
    pub page_id: String,
    pub title: String,
    pub page_key: Option<String>,
    pub status: Option<LibraryPageWorkflowStatusValue>,
    pub location_label: String,
    pub match_excerpt: Option<String>,
    pub match_source: LibraryPageReferenceMatchSource,
    pub title_parts: Vec<LibraryPageSearchTextPart>,
    pub match_excerpt_parts: Vec<LibraryPageSearchTextPart>,
    pub matches: Vec<LibraryPageSearchMatch>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryPageReferenceMatchSource {
    Recent,
    PageKey,
    Title,
    Content,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryPageReferencePresentation {
    Mention,
    ReferenceBlock,
    Link,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageBacklink {
    pub source_page_id: String,
    pub source_block_id: String,
    pub source_title: String,
    pub location_label: String,
    pub presentations: Vec<LibraryPageReferencePresentation>,
    pub occurrence_count: u32,
    pub updated_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "source", rename_all = "snake_case")]
pub enum LibraryPageHistoryCursor {
    DocumentVersion {
        occurred_at: String,
        version_id: String,
    },
    ChangeLog {
        occurred_at: String,
        change_seq: i64,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryPageHistoryCategory {
    Checkpoint,
    Content,
    Property,
    Database,
    Lifecycle,
    Location,
    Unknown,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageHistoryDisplay {
    pub category: LibraryPageHistoryCategory,
    pub title: String,
    pub detail: Option<String>,
    pub actor_label: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryPageHistoryEvidenceReason {
    MissingLedger,
    MalformedEvidence,
    UnsupportedEvidence,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum LibraryPageHistoryEvidence {
    Verified,
    Unavailable {
        reason: LibraryPageHistoryEvidenceReason,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryPageHistoryRecoveryReason {
    DocumentGenerationChanged,
    InsufficientEvidence,
    NoInverseContract,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryPageHistoryRecovery {
    RestoreDocumentVersion {
        document_id: String,
        version_id: String,
    },
    Unavailable {
        reason: LibraryPageHistoryRecoveryReason,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageHistoryEntryBase {
    pub id: String,
    pub library_id: String,
    pub page_id: String,
    pub document_id: String,
    pub occurred_at: String,
    pub display: LibraryPageHistoryDisplay,
    pub evidence: LibraryPageHistoryEvidence,
    pub recovery: LibraryPageHistoryRecovery,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryDocumentRevisionKind {
    Automatic,
    Manual,
    Operation,
    Restore,
    Safety,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryDocumentVersionMetadata {
    pub version_id: String,
    pub generation: i64,
    pub base_head_seq: i64,
    pub schema_key: String,
    pub schema_version: i64,
    pub cause: String,
    pub label: Option<String>,
    pub revision_kind: LibraryDocumentRevisionKind,
    pub source_mutation_id: Option<String>,
    pub source_change_seq: Option<i64>,
    pub pinned: bool,
    pub checkpoint_hash: String,
    pub byte_length: i64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryBlockRelocationDirection {
    IntoPage,
    OutOfPage,
    WithinPage,
    Unknown,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryPageHistoryEntry {
    DocumentVersion {
        #[serde(flatten)]
        entry: LibraryPageHistoryEntryBase,
        version_metadata: LibraryDocumentVersionMetadata,
    },
    BlockMutation {
        #[serde(flatten)]
        entry: LibraryPageHistoryEntryBase,
        change_seq: i64,
        mutation_id: Option<String>,
        mutation_kind: Option<String>,
        affected_block_count: Option<u32>,
        field_intent_count: Option<u32>,
    },
    BlockRelocation {
        #[serde(flatten)]
        entry: LibraryPageHistoryEntryBase,
        change_seq: i64,
        relocation_id: Option<String>,
        direction: LibraryBlockRelocationDirection,
        moved_block_count: Option<u32>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageHistoryPage {
    pub library_id: String,
    pub page_id: String,
    pub document_id: String,
    pub entries: Vec<LibraryPageHistoryEntry>,
    pub next_cursor: Option<LibraryPageHistoryCursor>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibrarySearchCoverage {
    #[default]
    Complete,
    Indexing,
}

impl LibrarySearchCoverage {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Complete => "complete",
            Self::Indexing => "indexing",
        }
    }
}

/// Whether the words in the Library's pictures can be found yet.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryPictureCoverageState {
    #[default]
    Complete,
    /// The remaining pictures are read in the background.
    Indexing,
    /// The remaining pictures could not be read. They are tried again when Core starts.
    Partial,
    /// This computer cannot read pictures.
    Unavailable,
}

impl LibraryPictureCoverageState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Complete => "complete",
            Self::Indexing => "indexing",
            Self::Partial => "partial",
            Self::Unavailable => "unavailable",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPictureCoverage {
    pub state: LibraryPictureCoverageState,
    /// Pictures in the whole Library whose words cannot be found yet.
    pub waiting: u32,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryReadValue {
    ImportPreview {
        value: ImportPreviewResult,
    },
    Imports {
        items: Vec<ImportSummary>,
    },
    Import {
        value: ImportReport,
    },
    Members {
        items: Vec<Member>,
    },
    LocalMember {
        value: Member,
    },
    PageFileInventory {
        value: LibraryPageFileInventory,
    },
    ResolvedPageFile {
        value: LibraryPageFileItem,
    },
    Files {
        value: LibraryFilePage,
    },
    File {
        value: LibraryFile,
    },
    FilePresentation {
        value: LibraryFilePresentation,
    },
    FileUsages {
        value: LibraryFileUsagePage,
    },
    FileVersions {
        value: LibraryFileVersionPage,
    },
    StructuralHistoryStates {
        items: Vec<LibraryStructuralHistoryState>,
    },
    BlockTransferPresentationPlan {
        value: Box<LibraryBlockTransferPresentationPlan>,
    },
    Metadata {
        profile_id: String,
        library_id: String,
        commit_seq: i64,
    },
    Children {
        parent: LibraryNavigationParent,
        items: Vec<LibraryNavigationNode>,
        next_cursor: Option<String>,
        has_more: bool,
        total: u64,
    },
    StandaloneRoots {
        items: Vec<LibraryNavigationNode>,
        next_cursor: Option<String>,
        has_more: bool,
        total: u64,
    },
    Path {
        target: LibraryRouteTarget,
        nodes: Vec<LibraryNavigationNode>,
    },
    Catalog {
        items: Vec<LibraryCatalogEntry>,
        next_cursor: Option<String>,
        has_more: bool,
        total: u64,
    },
    MoveDestinations {
        target: LibraryPlacedResourceTarget,
        scope: LibraryMoveDestinationScope,
        items: Vec<LibraryMoveDestinationEntry>,
        current_destination: Option<LibraryMoveDestinationEntry>,
        next_cursor: Option<String>,
        has_more: bool,
        total: u64,
        root_is_current: bool,
    },
    PageRelocationDestinations {
        page_id: String,
        scope: LibraryPageRelocationDestinationScope,
        items: Vec<LibraryPageRelocationDestinationEntry>,
        next_cursor: Option<String>,
        has_more: bool,
        total: u64,
    },
    PageMentionDestination {
        value: LibraryPageMentionDestinationHead,
    },
    PageDetail {
        value: Box<LibraryPageDetail>,
    },
    PageContent {
        value: Box<LibraryPageContent>,
    },
    PageOperationPreparation {
        value: Box<LibraryPageOperationPreparation>,
    },
    PageProjectionFile {
        value: Box<LibraryPageProjectionFile>,
    },
    PageDraftProjection {
        value: Box<LibraryPageDraftProjection>,
    },
    SearchSnapshotLease {
        value: Box<LibrarySearchSnapshotLease>,
    },
    SearchSnapshotRelease {
        value: LibrarySearchSnapshotRelease,
    },
    AgentBlockTarget {
        value: Option<LibraryAgentBlockTarget>,
    },
    AgentSurfaceDescription {
        value: LibraryAgentSurfaceDescription,
    },
    AuthorizeAgentSearch {},
    AgentSearch {
        items: Vec<LibraryAgentSearchResult>,
        /// Candidate collection was capped before complete results could be returned.
        #[serde(default)]
        truncated: bool,
        #[serde(default)]
        coverage: LibrarySearchCoverage,
        #[serde(default)]
        picture_coverage: LibraryPictureCoverage,
        next_cursor: Option<String>,
        has_more: bool,
    },
    PageTarget {
        value: Option<Box<LibraryPageTarget>>,
    },
    PageKeyTarget {
        value: LibraryPageKeyTarget,
    },
    ResourceLocation {
        value: Option<Box<LibraryResourceLocation>>,
    },
    PageLocation {
        value: Option<LibraryPageLocation>,
    },
    CanvasTarget {
        value: Box<LibraryCanvasTarget>,
    },
    ViewLocation {
        value: Option<LibraryViewLocation>,
    },
    PageLifecyclePreflight {
        value: Box<LibraryPageLifecyclePreflight>,
    },
    ProjectPageSearch {
        items: Vec<LibraryProjectPageSearchHit>,
        /// Candidate collection was capped before complete results could be returned.
        #[serde(default)]
        truncated: bool,
        #[serde(default)]
        coverage: LibrarySearchCoverage,
        #[serde(default)]
        picture_coverage: LibraryPictureCoverage,
    },
    ProjectBlockSearch {
        items: Vec<LibraryProjectBlockSearchHit>,
        truncated: bool,
        coverage: LibrarySearchCoverage,
        #[serde(default)]
        picture_coverage: LibraryPictureCoverage,
    },
    ProjectPageSearchMetadata {
        items: Vec<LibraryPageSearchMetadataDocument>,
    },
    PageReferenceCandidates {
        items: Vec<LibraryPageReferenceCandidate>,
    },
    PageBacklinks {
        target_page_id: String,
        items: Vec<LibraryPageBacklink>,
        next_cursor: Option<String>,
        has_more: bool,
        total: u64,
        source_page_count: u64,
    },
    PageHistory {
        value: Box<LibraryPageHistoryPage>,
    },
    AgentPageCopyPreparation {
        value: Box<LibraryAgentPageCopyPreparation>,
    },
    AgentCreatePagesPreparation {
        value: Box<LibraryAgentCreatePagesPreparation>,
    },
    AgentMovePagesPreparation {
        value: Box<LibraryAgentMovePagesPreparation>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryIntent {
    StartImport {
        source_path: String,
        source_kind: ImportSourceKind,
        destination: ImportDestination,
        options: ImportOptions,
    },
    CancelImport {
        import_id: String,
    },
    RetryImport {
        import_id: String,
    },
    /// Resolve and replace a Page path inside the same idempotent transaction.
    PutPageFileEntry {
        page_id: String,
        expected_manifest_revision: i64,
        file_id: String,
        logical_path: String,
        mime_type: String,
        prepared_blob_receipt_id: String,
        replace_entry: bool,
        turn_id: Option<String>,
    },
    ApplyPageFileEntries {
        page_id: String,
        expected_manifest_revision: i64,
        changes: Vec<LibraryPageFileEntryChange>,
        turn_id: Option<String>,
    },
    TransferPageFileEntry {
        file_id: String,
        source_page_id: String,
        source_manifest_revision: i64,
        target_page_id: String,
        target_manifest_revision: i64,
        target_logical_path: String,
        copy: bool,
    },
    ApplyFileChange {
        change: LibraryFileChange,
        turn_id: Option<String>,
    },
    /// Ends an ephemeral editor lifetime authenticated by the desktop Host.
    CloseEditorHistoryOwner,
    CreatePage {
        page_id: String,
        document_id: String,
        title: String,
        parent: LibraryWriteParent,
    },
    CreatePageMention {
        page_id: String,
        document_id: String,
        title: String,
        mention_host: LibraryPageMentionHost,
        destination: LibraryPageMentionDestination,
    },
    CreatePagesFromText {
        request: LibraryAgentCreatePagesRequest,
    },
    CreatePageFromText {
        title_markdown: String,
        markdown: String,
        destination: LibraryPageWriteDestination,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        values: Vec<LibraryPageCopyValue>,
    },
    CreateDatabase {
        database_id: String,
        data_source_id: String,
        view_id: String,
        name: String,
        parent: LibraryWriteParent,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        include_status: Option<bool>,
    },
    CreateCanvas {
        canvas_id: String,
        document_id: String,
        display_name: String,
        destination: LibraryCanvasDestination,
    },
    RenameCanvas {
        canvas_id: String,
        display_name: String,
        expected_metadata_revision: i64,
    },
    MoveCanvas {
        canvas_id: String,
        expected_location_revision: i64,
        destination: LibraryCanvasDestination,
    },
    DuplicateCanvas {
        source_canvas_id: String,
        canvas_id: String,
        document_id: String,
        display_name: Option<String>,
        expected_document_generation: i64,
        expected_document_head_seq: i64,
        destination: LibraryCanvasDestination,
    },
    DeleteCanvas {
        canvas_id: String,
        expected_location_revision: i64,
        expected_metadata_revision: i64,
        containing_document_head: Option<LibraryDocumentHead>,
    },
    CopyPage {
        source_page_id: String,
        expected_location_revision: i64,
        expected_parent_revision: i64,
        expected_active_membership_revision: i64,
        expected_document_generation: i64,
        expected_document_head_seq: i64,
        destination: LibraryPageCopyDestination,
    },
    DuplicatePage {
        source_page_id: String,
        /// Where the copy goes; without one it lands right after the original.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        destination: Option<LibraryPageWriteDestination>,
    },
    MovePage {
        page_id: String,
        destination: LibraryPageWriteDestination,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expected_etag: Option<String>,
    },
    MovePages {
        page_ids: Vec<String>,
        destination: LibraryPageWriteDestination,
    },
    DeletePage {
        page_id: String,
        expected_etag: String,
    },
    MoveBlock {
        target: LibraryPlacedResourceTarget,
        expected_location_revision: i64,
        parent: LibraryWriteParent,
    },
    ArchiveResource {
        target: LibraryPlacedResourceTarget,
        expected_metadata_revision: i64,
    },
    RestoreResource {
        target: LibraryPlacedResourceTarget,
        expected_metadata_revision: i64,
    },
    ApplyPageLifecycle {
        mutation: Box<LibraryPageLifecycleMutation>,
    },
    ApplyBlockPropertyMutation {
        mutation: Box<LibraryBlockPropertyMutation>,
    },
    ApplyPageMetadataProperties {
        database_intents: Vec<DatabaseIntent>,
        intrinsic_mutation: Box<LibraryBlockPropertyMutation>,
    },
    ExecutePreparedAgentPageCopy {
        authorization: Box<AgentPreparedExecution>,
        request: Box<LibraryAgentPageCopyRequest>,
    },
    ExecutePreparedAgentCreatePages {
        authorization: Box<AgentPreparedExecution>,
        request: Box<LibraryAgentCreatePagesRequest>,
    },
    ExecutePreparedAgentMovePages {
        authorization: Box<AgentPreparedExecution>,
        request: Box<LibraryAgentMovePagesRequest>,
    },
    ApplyStructuralEdit {
        command: Box<LibraryStructuralEditCommand>,
    },
    ReverseStructuralEdit {
        token: LibraryStructuralHistoryToken,
    },
    TransferBlocks {
        intent: LibraryBlockTransferLogicalIntent,
    },
    UndoBlockTransfer {
        token: LibraryBlockTransferUndoToken,
    },
    UndoPageRelocation {
        token: LibraryBlockTransferUndoToken,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryReceipt {
    #[serde(flatten)]
    pub mutation: ModuleMutationReceipt,
    pub operation_kind: String,
    pub did_mutate: bool,
    pub created_target: Option<LibraryResourceTarget>,
    pub affected_parent_keys: Vec<String>,
    pub affected_page_ids: Vec<String>,
    pub affected_database_ids: Vec<String>,
    pub affected_view_ids: Vec<String>,
    pub committed_revisions: std::collections::BTreeMap<String, i64>,
    pub commit_seq: i64,
    pub committed_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryCommitValue {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub import: Option<ImportSummary>,
    pub page_file_entries: Vec<LibraryPageFileEntryReceipt>,
    pub file_mutation: Option<LibraryFileMutationResult>,
    pub affected_resource_ids: Vec<String>,
    pub page_create: Option<LibraryPageCreateResult>,
    pub page_copy: Option<LibraryPageCopyResult>,
    pub canvas_mutation: Option<LibraryCanvasMutationResult>,
    pub block_transfer: Option<LibraryBlockTransferResult>,
    pub block_transfer_undo: Option<LibraryBlockTransferUndoResult>,
    pub page_relocation_undo: Option<LibraryPageRelocationUndoResult>,
    pub structural_edit: Option<LibraryStructuralEditResult>,
    pub page_lifecycle: Option<LibraryPageLifecycleMutationReceipt>,
    pub block_property_mutation: Option<LibraryBlockPropertyMutationReceipt>,
    pub agent_page_copy: Option<LibraryAgentPageCopyResult>,
    pub agent_create_pages: Option<LibraryAgentCreatePagesResult>,
    pub agent_move_pages: Option<LibraryAgentMovePagesResult>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryCanvasMutationResult {
    pub operation_kind: String,
    pub canvas_id: String,
    pub document_id: String,
    pub source_canvas_id: Option<String>,
    pub location_revision: i64,
    pub metadata_revision: i64,
    pub document_commits: Vec<LibraryBlockTransferDocumentCommit>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageCreateResult {
    pub page_id: String,
    pub page_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<LibraryPageWorkflowStatusValue>,
    pub document_id: String,
    pub document_generation: i64,
    pub document_head_seq: i64,
    pub block_ids: Vec<String>,
    pub title_etag: String,
    pub body_etag: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryPageCopyResult {
    pub source_page_id: String,
    pub page_id: String,
    pub page_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<LibraryPageWorkflowStatusValue>,
    pub document_id: String,
    pub block_ids: std::collections::BTreeMap<String, String>,
    pub document_ids: std::collections::BTreeMap<String, String>,
    pub document_generation: i64,
    pub document_head_seq: i64,
    pub title_etag: String,
    pub body_etag: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LibraryPageFileInvalidation {
    Exact {
        revision: i64,
        file_ids: Vec<String>,
    },
    Reset {
        revision: i64,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct LibraryEvent {
    pub file_revisions: std::collections::BTreeMap<String, i64>,
    pub kind: LibraryEventKind,
    pub page_ids: Vec<String>,
    pub database_ids: Vec<String>,
    pub view_ids: Vec<String>,
    pub parent_keys: Vec<String>,
    pub page_file_manifest_invalidations:
        std::collections::BTreeMap<String, LibraryPageFileInvalidation>,
    pub page_file_body_usage_revisions: std::collections::BTreeMap<String, i64>,
    pub page_file_content_invalidations:
        std::collections::BTreeMap<String, LibraryPageFileInvalidation>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum LibraryEventKind {
    LibraryChanged,
}

pub struct LibraryContract;

impl VersionedModuleContract for LibraryContract {
    type Read = LibraryRead;
    type Snapshot = LibraryReadValue;
    type Intent = LibraryIntent;
    type Receipt = LibraryReceipt;
    type Event = LibraryEvent;

    const VERSION: u32 = LIBRARY_CONTRACT_VERSION;
    const MODULE: ModuleName = ModuleName::Library;
}
