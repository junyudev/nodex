//! Inbox capture, dispatch proposals, and dispatch outbox contracts.
//!
//! An Inbox is a Workspace-owned triage surface over ordinary Library Pages. The
//! Library has one Inbox and every Project has its own. A Page enters exactly one of
//! them as an Inbox entry with immutable provenance. A dispatch proposal is a
//! versioned, typed suggestion for one or more entries of the same Inbox; only an
//! explicit confirmation turns it into executable dispatch work.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::collection::CollectionWindow;
use crate::library::AgentWorkSelection;
use crate::workspace::{ProjectWorkspaceSessionExecutionRef, ProjectWorkspaceThreadStatus};

/// A message the Session's Agent sent to the Inbox, as its Page stands now.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionFollowUp {
    pub page_id: String,
    pub page_key: Option<String>,
    /// The current Page title, bounded to 512 characters for this list.
    pub title: String,
    /// The sending Run, when the Agent's provider proved it.
    pub run_id: Option<String>,
    pub submitted_at: String,
    pub status: Option<ProjectWorkspaceInboxPageStatus>,
    pub state: SessionFollowUpState,
    /// The current message content fence for a direct dispatch.
    pub basis: ProjectWorkspaceInboxPageBasis,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SessionFollowUpState {
    Waiting,
    Snoozed {
        /// Null while it waits for someone to wake it.
        #[schema(required = true)]
        until: Option<String>,
    },
    Delivering {
        #[serde(rename = "sessionId")]
        session_id: String,
    },
    InChat {
        #[serde(rename = "sessionId")]
        session_id: String,
    },
    Held,
    Notes,
    Done,
    Failed {
        message: String,
    },
}

/// Which Inbox owns an entry's decision. It is fixed at capture and does not follow
/// the Page: a message filed into another Project stays in its own Inbox's History.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspaceInboxScope {
    /// The Library Inbox, for thoughts whose Project is not known yet.
    Library,
    /// All Projects, including messages without a Project.
    All,
    /// A Project's own Inbox. Its messages are Pages in the Project's Database.
    Project { project_id: String },
}

impl ProjectWorkspaceInboxScope {
    pub fn project_id(&self) -> Option<&str> {
        match self {
            Self::Library | Self::All => None,
            Self::Project { project_id } => Some(project_id),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxNotesResult {
    pub notes_page_id: String,
}

/// User-editable classification of what an Inbox entry is. It never implies
/// that work is authorized.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceInboxEntryKind {
    Note,
    Todo,
    Question,
}

/// Triage state chosen by the user. Execution state lives on proposals.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceInboxSuggestionState {
    /// No suggestion is requested.
    None,
    /// A send or saved stream rewrite awaits automatic suggestion preparation.
    Waiting,
    /// A suggestion request is running for this entry.
    Pending,
    /// A suggestion exists.
    Settled,
    /// The latest suggestion attempt failed and can be retried.
    Failed,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceInboxProposalOrigin {
    Agent,
    User,
    /// Written by an Automation for its own decision, from the user's saved definition.
    Automation,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceInboxProposalState {
    Open,
    Superseded,
    Dismissed,
    Dispatching,
    Completed,
    Failed,
}

/// A skill the user can include when confirming a chat proposal.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxSuggestedSkill {
    pub name: String,
    pub reason: String,
}

/// A routing offer is scoped to one new-chat choice or one existing Session.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxSkillOffer {
    pub project_id: Option<String>,
    pub session_id: Option<String>,
    pub instance_id: Option<String>,
    pub skills: Vec<InboxOfferedSkill>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxOfferedSkill {
    pub name: String,
    pub description: String,
}

/// Host-resolved skill identity. Paths never enter the routing prompt.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct InboxSkillInvocation {
    pub name: String,
    pub path: String,
    pub instance_id: String,
    pub cwd: String,
}

/// The exact action a proposal asks the user to authorize.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ProjectWorkspaceInboxDispatchAction {
    /// Create reviewed cards and their automatic work grants as one decision.
    Plan {
        summary: String,
        steps: Vec<InboxPlanStep>,
    },
    /// Hold the work in Todo.
    Keep,
    /// Finish a message that needs nothing more, such as a report already read: its Pages move
    /// to Done.
    MarkDone,
    /// File a note under the Inbox's Notes page or one of its sections.
    SaveToNotes {
        parent_page_id: Option<String>,
    },
    Snooze {
        snoozed_until: String,
    },
    /// Start a new chat in one active Project, or a projectless chat.
    NewChat {
        project_id: Option<String>,
        prompt: String,
        /// Sent after the prompt unless the user drops them: how to run or what to consult, never what to deliver.
        #[serde(default)]
        additions: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        skills: Vec<InboxSuggestedSkill>,
        /// This decision's choice. None uses the messages' assigned Agent or the Inbox default.
        #[serde(default)]
        agent: Option<ProjectWorkspaceInboxChatAgent>,
    },
    /// Send a follow-up to one existing chat. Delivery waits until it is idle.
    SendToChat {
        session_id: String,
        prompt: String,
        /// Sent after the prompt unless the user drops them: how to run or what to consult, never what to deliver.
        #[serde(default)]
        additions: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        skills: Vec<InboxSuggestedSkill>,
    },
    /// Fork the source chat before sending a follow-up as the destination's first message.
    ForkChat {
        session_id: String,
        /// When absent, use a new managed worktree if the source directory has Git.
        new_worktree: Option<bool>,
        prompt: String,
        #[serde(default)]
        additions: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        skills: Vec<InboxSuggestedSkill>,
    },
    /// File the entries into one active Project: their Pages move into its primary
    /// Database and the entries are kept, without reopening there.
    MoveToProject {
        project_id: String,
    },
    /// Admit one waiting decision using its frozen action, target and authority.
    /// The message supplies the reviewed instructions for this execution.
    ExecuteDecision {
        decision_id: String,
        /// The Agent chosen while reviewing this decision.
        #[serde(default)]
        agent: Option<ProjectWorkspaceInboxChatAgent>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct InboxPlanAgent {
    pub instance_id: String,
    pub model: String,
    #[serde(deserialize_with = "required_plan_value")]
    #[schema(required = true)]
    pub effort: Option<String>,
}

fn required_plan_value<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    Option::<T>::deserialize(deserializer)
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct InboxPlanStep {
    pub key: String,
    pub project_id: String,
    pub title: String,
    pub body: String,
    #[serde(deserialize_with = "required_plan_value")]
    #[schema(required = true)]
    pub agent: Option<InboxPlanAgent>,
    pub blocked_by: Vec<String>,
}

/// An Agent instance and, when chosen, its model, effort and speed. Unset choices use the
/// Agent's catalog default model and that model's own options.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ProjectWorkspaceInboxChatAgent {
    pub instance_id: String,
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    pub service_tier: Option<String>,
}

/// Fingerprint of the exact Page-body Markdown and ordered Library image content hashes.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxPageBasis {
    pub page_id: String,
    pub content_hash: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspaceInboxSource {
    Github {
        external_thread_id: String,
        actor_login: String,
        repository: String,
        number: i64,
        title: String,
        url: String,
    },
    User,
    Nodex {
        purpose: NodexEntryPurpose,
        subject_session_id: Option<String>,
        subject_page_id: Option<String>,
    },
    Agent {
        session_id: Option<String>,
        thread_id: Option<String>,
        /// The captured causal Run; absent when the native protocol cannot identify one.
        run_id: Option<String>,
        project_id: Option<String>,
        label: String,
    },
    /// Sent through the `nodex` command line, optionally from inside a Project.
    CommandLine {
        project_id: Option<String>,
        label: String,
    },
    /// A due decision of an Automation that asks before it runs.
    Automation {
        automation_id: String,
        dispatch_id: String,
        project_id: Option<String>,
        /// The task's name when the decision arrived.
        label: String,
    },
}

/// Why Nodex is speaking; independent of a message's user-editable kind.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum NodexEntryPurpose {
    Answer,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum InboxConfirmedBy {
    #[default]
    User,
    Nodex,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxReplyContext {
    pub page_id: String,
    pub purpose: Option<NodexEntryPurpose>,
    pub body: String,
    pub subject_session_id: Option<String>,
    pub subject_page_id: Option<String>,
}

/// Host observation used only for the first capture decision. Core validates its post and chat.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum InboxReplyDispatch {
    Send,
    Answer { response: InboxQuestionResponse },
}

/// Frozen person answer delivered with the reply entry's stable handoff identity.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxQuestionResponse {
    pub request_id: String,
    pub run_id: Option<String>,
    pub question_id: String,
    pub answer: String,
}

/// Handover and the carrying Run start survive restarts.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxRoutingDelivery {
    #[serde(default)]
    pub skill_offers: Vec<InboxSkillOffer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paused_ms: Option<i64>,
    pub decision_session_id: String,
    pub handed_over_at_ms: i64,
    pub run_started_at_ms: Option<i64>,
    pub last_refusal: Option<String>,
}

/// The decision behind an Automation's message, as it stands now.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationInboxDecision {
    pub automation_id: String,
    pub dispatch_id: String,
    pub status: crate::automation::AutomationDecisionStatus,
    pub first_scheduled_for_ms: i64,
    pub last_scheduled_for_ms: i64,
    /// Snooze decisions that fell due while this one waited.
    pub missed_count: u32,
    /// Why its execution failed before reaching a chat.
    pub failure_message: Option<String>,
}

/// Where a message's Page lives, relative to the Inbox that received it.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspaceInboxLocation {
    /// Still in its Inbox's home Database: the Library Inbox Database, or the
    /// Project's own Database for a Project's Inbox.
    Inbox,
    /// Filed or moved into another Database.
    Database {
        database_id: String,
        database_name: String,
        project_id: Option<String>,
        project_name: Option<String>,
    },
    Other,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceInboxWindowFilter {
    /// Messages that still need the user: undecided, being suggested, or failed.
    Inbox,
    /// Messages the user has handled: dispatched, filed, kept, or done.
    Processed,
    /// Messages and follow-ups deferred by the requesting Member until a future time.
    Snoozed,
    /// What Agents and the command line left while other work ran, batch by batch.
    FollowUps,
}

/// Where an open message waits. A follow-up is something the person never asked for: an Agent or
/// the command line noticed it. Core derives the place from the verified source; only the
/// person's own move into the Inbox is stored.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum InboxPlace {
    #[default]
    Inbox,
    FollowUps,
}

/// Who gathered a batch first. The person may rearrange either kind.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum InboxBatchOrigin {
    Agent,
    User,
}

/// Follow-ups one change can finish together. Each stays its own Page with its own Status, so a
/// batch is an arrangement, not a container: a member that is decided on its own simply leaves.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxBatch {
    pub batch_id: String,
    pub name: String,
    pub origin: InboxBatchOrigin,
    /// The chat a start would use: what Nodex advised, or a new chat in the Project its messages
    /// share when a person made the batch.
    pub action: ProjectWorkspaceInboxDispatchAction,
    pub rationale: Option<String>,
    pub produced_by: Option<String>,
    /// Display context for the action's target Project.
    pub target_project_name: Option<String>,
    /// Current state of the chat named by the action.
    pub chat: Option<ProjectWorkspaceInboxChat>,
    /// Every follow-up waiting in the batch, from any Project, fenced by its current content.
    pub members: Vec<ProjectWorkspaceInboxPageBasis>,
    pub created_at: String,
}

/// Where the person puts follow-ups. Nodex adds to batches but never moves what a person placed.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum InboxFollowUpDestination {
    /// Out of Follow-ups: the person wants to decide these one by one.
    Inbox,
    /// Back from the Inbox, to where a follow-up waits by itself.
    FollowUps,
    Batch {
        batch_id: String,
    },
    NewBatch {
        /// Allocated by the caller, so a replay names the same batch.
        batch_id: String,
        name: String,
    },
    /// Still a follow-up, in no batch. Automatic grouping leaves it alone from now on.
    Ungrouped,
}

/// One batch a grouping run settles: new, or more members for a batch that is already there.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxSettledBatch {
    pub batch_id: String,
    pub page_ids: Vec<String>,
    /// Present for a new batch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub create: Option<InboxBatchDraft>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxBatchDraft {
    pub name: String,
    pub action: Option<ProjectWorkspaceInboxDispatchAction>,
    pub rationale: Option<String>,
}

/// A batch already waiting when a grouping run starts, which it may add to.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxContextBatch {
    pub batch_id: String,
    pub name: String,
    pub rationale: Option<String>,
    /// Member titles, bounded for the routing prompt.
    pub titles: Vec<String>,
    /// How many more members it can take.
    pub room: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxChat {
    pub session_id: String,
    pub project_id: Option<String>,
    pub project_name: Option<String>,
    pub display_title: String,
    pub thread_id: Option<String>,
    /// Present for Runtime-bound Sessions; their status comes from execution, not `status`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution_ref: Option<ProjectWorkspaceSessionExecutionRef>,
    pub status: Option<ProjectWorkspaceThreadStatus>,
    pub unread: bool,
    pub archived: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxProposal {
    #[serde(default)]
    pub unavailable_skill_names: Vec<String>,
    pub answered_question: bool,
    /// Created cards in plan-step order; empty until confirmation.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub created_page_ids: Vec<String>,
    pub failure_kind: Option<ProjectWorkspaceInboxFailureKind>,
    /// Current member fingerprints, fenced when the user confirms.
    pub basis: Vec<ProjectWorkspaceInboxPageBasis>,
    /// Any current member text differs from the text this advice was written from.
    pub outdated: bool,
    pub explicit_request: bool,
    pub confirmed_by: Option<InboxConfirmedBy>,
    pub proposal_id: String,
    pub revision: i64,
    pub origin: ProjectWorkspaceInboxProposalOrigin,
    pub state: ProjectWorkspaceInboxProposalState,
    pub page_ids: Vec<String>,
    /// The batch of follow-ups this start delivers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch_id: Option<String>,
    /// For a new chat with no Agent choice, the newest assigned member's Agent while open
    /// and the confirmed selection after dispatch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assigned_agent: Option<AgentWorkSelection>,
    pub action: ProjectWorkspaceInboxDispatchAction,
    pub kind: Option<ProjectWorkspaceInboxEntryKind>,
    pub summary: String,
    pub rationale: Option<String>,
    pub produced_by: Option<String>,
    /// Display context for the action's target Project.
    pub target_project_name: Option<String>,
    /// Current state of the chat named by `send_to_chat`, or the dispatched chat.
    pub chat: Option<ProjectWorkspaceInboxChat>,
    pub failure_message: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// The message Page's current workflow Status option and display name.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxPageStatus {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxSnooze {
    pub set_at: String,
    /// Null while it stays away until someone wakes it.
    #[schema(required = true)]
    pub until: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxSnoozeNotification {
    pub id: String,
    pub member_id: String,
    pub page_id: String,
    pub returned_at: String,
    pub title: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxItem {
    #[schema(required = true)]
    pub snooze: Option<InboxSnooze>,
    pub basis: ProjectWorkspaceInboxPageBasis,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handback: Option<InboxHandback>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<crate::sources::SourceProblem>,
    pub row_kind: InboxRowKind,
    /// The Page's Agent Assignee, if it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentWorkSelection>,
    pub turn: Option<InboxTurn>,
    pub page_id: String,
    pub page_key: Option<String>,
    pub page_status: Option<ProjectWorkspaceInboxPageStatus>,
    pub title: String,
    /// Whether the title still uses the provisional label Core took from the message's opening words.
    pub title_provisional: bool,
    /// The message as the stream shows it, in Nodex Markdown: the Page body when it fits the stream
    /// budget, otherwise its opening, which keeps the message's images and folds.
    pub body: String,
    pub body_truncated: bool,
    /// The body still has the message shape, its images together before or after its text, and is
    /// no longer than a message can be, so the user can rewrite it in place even when `body` is
    /// only its opening. Other bodies are edited as their Page.
    pub body_editable: bool,
    pub submitted_at: String,
    pub source: ProjectWorkspaceInboxSource,
    pub reply_to_page_id: Option<String>,
    pub kind: Option<ProjectWorkspaceInboxEntryKind>,
    /// The user marked the message important, so it stays in view while it waits.
    pub important: bool,
    pub waiting: bool,
    pub place: InboxPlace,
    /// The person moved this follow-up into their Inbox, and can move it back.
    pub moved_to_inbox: bool,
    /// The reading Member's batch, while the message waits in Follow-ups.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch: Option<InboxBatch>,
    /// Nodex reads this message for a suggestion only when a person asks for one.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub suggest_on_request: bool,
    pub suggestion_state: ProjectWorkspaceInboxSuggestionState,
    pub suggestion_error: Option<String>,
    pub scope: ProjectWorkspaceInboxScope,
    pub location: ProjectWorkspaceInboxLocation,
    pub proposal: Option<ProjectWorkspaceInboxProposal>,
    /// Present for an Automation's decision.
    pub automation_decision: Option<AutomationInboxDecision>,
    pub revision: i64,
}

/// The Page write that rewrites one message, prepared by Core's message rules so
/// an edit reads exactly like a message sent with the same text.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxMessageEdit {
    /// The Page state the write must still apply to.
    pub basis: ProjectWorkspaceInboxPageBasis,
    /// The new body, or None when the text did not change.
    pub body_markdown: Option<String>,
    /// The new provisional title, only while the title is still provisional.
    pub title_markdown: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxSummary {
    /// The Database new messages of this Inbox become Pages in, once it exists.
    pub database_id: Option<String>,
    pub notes_page_id: Option<String>,
    pub view_id: Option<String>,
    pub entry_count: u32,
    /// Messages still in the Inbox; the user's goal is to bring this to zero.
    pub inbox_count: u32,
    /// Follow-ups waiting beside the Inbox. They never count as Inbox messages.
    pub follow_ups_count: u32,
    pub snoozed_count: u32,
    pub needs_decision_count: u32,
    pub pending_suggestion_count: u32,
    pub dispatching_count: u32,
    /// Important messages still in the Inbox.
    pub important_count: u32,
    /// The longest-waiting important messages still in the Inbox, oldest first, so one
    /// out of view can be found without loading the stream back to it.
    pub important: Vec<ProjectWorkspaceInboxImportantMessage>,
}

/// An important message still waiting in its Inbox, as the stream points back to it.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxImportantMessage {
    pub page_id: String,
    /// The Page title: the sender's own, or the name the suggestion Agent gave it.
    pub title: String,
    pub submitted_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxProjectCount {
    pub project_id: String,
    pub inbox_count: u32,
}

/// Messages still waiting in each Inbox, for navigation badges.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxCounts {
    pub library_count: u32,
    /// Only active Projects whose Inbox holds at least one message.
    pub projects: Vec<ProjectWorkspaceInboxProjectCount>,
    pub waiting: ProjectWorkspaceInboxWaiting,
}

/// Scopes with an actionable, unsnoozed question or approval Turn.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxWaiting {
    pub library: bool,
    /// The same Projects as the counts.
    pub projects: std::collections::BTreeMap<String, bool>,
}

/// One Library image referenced by a message, in body reading order.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxMessageImage {
    pub source: String,
    pub file_id: String,
    /// Lowercase SHA-256 of the Library's stored bytes.
    pub content_hash: String,
}

/// One entry the suggestion Agent should consider, with bounded content.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxSuggestionInput {
    /// The Page's Agent Assignee when this routing input was read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentWorkSelection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handback: Option<InboxHandback>,
    pub page_id: String,
    #[serde(default)]
    pub reply_to: Option<InboxReplyContext>,
    pub page_key: Option<String>,
    /// Exact body Markdown with numbered Library image markers.
    pub body: String,
    pub images: Vec<ProjectWorkspaceInboxMessageImage>,
    pub source: ProjectWorkspaceInboxSource,
    pub kind: Option<ProjectWorkspaceInboxEntryKind>,
    pub submitted_at: String,
    pub scope: ProjectWorkspaceInboxScope,
    pub basis: ProjectWorkspaceInboxPageBasis,
    /// The Page still has Core's provisional title, so the suggestion Agent may name it.
    pub title_provisional: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxContextProject {
    pub project_id: String,
    pub name: String,
    pub description: String,
    /// The Project's source directories, primary first.
    pub sources: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxContextSession {
    pub session_id: String,
    pub project_id: Option<String>,
    pub title: String,
    pub preview: String,
    pub status: Option<ProjectWorkspaceThreadStatus>,
    pub recency_at: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxContextProposal {
    pub proposal_id: String,
    pub page_ids: Vec<String>,
    pub page_keys: Vec<String>,
    pub action: ProjectWorkspaceInboxDispatchAction,
    pub summary: String,
}

/// Bounded routing context for the suggestion Agent. It intentionally carries
/// no transcripts or Page bodies other than the entries being considered. For a
/// Project's Inbox, Projects and chats are narrowed to that Project.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxNotesOutlineItem {
    pub page_id: String,
    pub title: String,
    pub depth: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxDispatchContext {
    pub notes_outline: Vec<InboxNotesOutlineItem>,
    pub scope: ProjectWorkspaceInboxScope,
    pub entries: Vec<ProjectWorkspaceInboxSuggestionInput>,
    /// The Turns a tidy advises, as the reading Member's Inbox shows them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub turns: Vec<ProjectWorkspaceInboxTurnInput>,
    pub projects: Vec<ProjectWorkspaceInboxContextProject>,
    pub sessions: Vec<ProjectWorkspaceInboxContextSession>,
    pub open_proposals: Vec<ProjectWorkspaceInboxContextProposal>,
    /// The batches a grouping run may add to.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub batches: Vec<InboxContextBatch>,
}

/// A confirmed dispatch that the Desktop Host must deliver.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxDispatchWork {
    #[serde(default)]
    pub skill_invocations: Vec<InboxSkillInvocation>,
    pub question_response: Option<InboxQuestionResponse>,
    /// None only for pre-snapshot history that must be reconciled, never sent.
    pub final_text: Option<String>,
    /// Bindings to the reviewed Library image bytes, in marker order. Delivery must read
    /// bytes matching content_hash or mark the image unavailable; File heads may change.
    pub images: Vec<ProjectWorkspaceInboxMessageImage>,
    pub launch_id: String,
    pub message_id: String,
    pub execution_selection: Option<ProjectWorkspaceInboxExecutionSelection>,
    pub target_execution_ref: Option<crate::workspace::ProjectWorkspaceSessionExecutionRef>,
    pub failure_kind: Option<ProjectWorkspaceInboxFailureKind>,
    pub proposal_id: String,
    pub revision: i64,
    pub action: ProjectWorkspaceInboxDispatchAction,
    pub session_id: String,
    pub project_id: Option<String>,
    pub thread_id: Option<String>,
    pub page_ids: Vec<String>,
    pub page_keys: Vec<String>,
    pub attempt: i64,
    pub confirmed_at: String,
    /// Current status of the target chat's Thread, used to wait until it is idle.
    pub thread_status: Option<ProjectWorkspaceThreadStatus>,
    /// Runtime family of the target chat's Thread: codex, claude, opencode, antigravity, or acp.
    pub thread_backend_kind: Option<String>,
}

pub type ProjectWorkspaceInboxWindow = CollectionWindow<ProjectWorkspaceInboxItem>;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectWorkspaceInboxModelSelection {
    pub instance_id: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<ProjectWorkspaceInboxModelOption>>,
}
impl ProjectWorkspaceInboxModelSelection {
    pub fn agent_selection(&self) -> crate::library::AgentWorkSelection {
        crate::library::AgentWorkSelection {
            instance_id: self.instance_id.clone(),
            model: self.model.clone(),
            effort: self
                .options
                .as_deref()
                .unwrap_or_default()
                .iter()
                .find(|option| {
                    matches!(option.id.as_str(), "reasoningEffort" | "effort" | "variant")
                })
                .and_then(|option| option.value.as_str().map(str::to_owned)),
        }
    }
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ProjectWorkspaceInboxModelOption {
    pub id: String,
    pub value: serde_json::Value,
}
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceInboxInteractionMode {
    Default,
    Plan,
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ProjectWorkspaceInboxExecutionSelection {
    pub model_selection: ProjectWorkspaceInboxModelSelection,
    pub interaction_mode: ProjectWorkspaceInboxInteractionMode,
    /// Whether the chat runs in its Page's worktree, or in the Project's checkout. Selections
    /// frozen before this choice existed ran in worktrees, so they keep doing so.
    #[serde(default = "worktree_by_default")]
    pub worktree: bool,
}

fn worktree_by_default() -> bool {
    true
}
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceInboxFailureKind {
    Rejected,
    Unavailable,
    Unknown,
}
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceInboxSuggestionMode {
    Auto,
    Grouped,
    Refine,
    /// Advice for every row of one tidy: messages and Turns alike, each on its own, following the
    /// person's instruction for that tidy.
    Tidy,
    /// Which follow-ups one change can finish together, across every Project.
    Batch,
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxSuggestionRequest {
    pub delivery: Option<InboxRoutingDelivery>,
    pub request_id: String,
    pub generation: i64,
    pub mode: ProjectWorkspaceInboxSuggestionMode,
    pub page_ids: Vec<String>,
    pub basis: Vec<ProjectWorkspaceInboxPageBasis>,
    pub proposal_id: Option<String>,
    pub expected_revision: Option<i64>,
    pub correction: Option<String>,
    /// The person's words for a tidy. Standing routing preferences still apply beneath them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instruction: Option<String>,
    /// The Turns this request advises, each at the episode it was read at.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub turns: Vec<InboxTurnBasis>,
    pub context: ProjectWorkspaceInboxDispatchContext,
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxSuggestionTitle {
    pub page_id: String,
    pub title: String,
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxSuggestedDispatch {
    pub explicit_request: bool,
    pub proposal_id: String,
    pub page_ids: Vec<String>,
    pub action: ProjectWorkspaceInboxDispatchAction,
    pub entry_kind: Option<ProjectWorkspaceInboxEntryKind>,
    pub summary: String,
    pub rationale: Option<String>,
}

/// Membership comes from Core's current Turn, independently of its explanatory note.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum InboxRowKind {
    Problem,
    Intake,
    Turn,
    Answer,
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxTurn {
    pub turn: crate::workspace::PageTurn,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scoped_run_id: Option<String>,
    pub active_chat: Option<ProjectWorkspaceInboxChat>,
    /// Persisted execution state of this Turn's chat or borrowed Run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution_state: Option<crate::workspace::SessionExecutionState>,
    pub options: Vec<String>,
    pub pull_request_url: Option<String>,
    pub delivery_error: Option<String>,
    /// What Nodex advises for this episode, while it is still the current one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub advice: Option<InboxTurnAdvice>,
}

/// Nodex's advice for one Turn episode of the reading Member. It is advice only: confirming it
/// takes the Turn's own action with the episode's fence, and a new episode retires it.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxTurnAdvice {
    pub advice_id: String,
    /// The episode the advice was written for.
    pub episode: String,
    /// The move Nodex recommends. None when the move is the person's to make; `summary` then
    /// says what they need to decide.
    pub action: Option<InboxTurnAdviceAction>,
    /// One line: what the action does, or what the person must decide.
    pub summary: String,
    pub rationale: Option<String>,
    /// The Agent and model that wrote the advice.
    pub produced_by: Option<String>,
    /// The decision run that wrote it, which Activity links as how Nodex decided.
    pub decision_session_id: Option<String>,
    pub created_at: String,
}

/// One of the moves a Turn already offers the person.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum InboxTurnAdviceAction {
    /// Sends the text to the Page's active chat as the person's reply. A single pending question
    /// takes it as its answer when it names one of the question's options or a custom answer is
    /// allowed.
    Reply { body: String },
    /// Accepts the work: the Page moves to Done. Only for review and reply Turns.
    Accept,
    /// Starts work whose Prerequisites are done, in a new chat.
    Start,
    /// Settles the Page's Active chat for the Member, so a reply or failed Turn leaves their Inbox
    /// until the chat asks for them again. Only for those Turns, while the chat is active.
    Settle,
    /// Sets the Turn aside until a time.
    Snooze { snoozed_until: String },
}

/// A Turn a suggestion request advises: its Page and the episode it was read at.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxTurnBasis {
    pub page_id: String,
    pub episode: String,
}

/// One Turn the suggestion Agent should advise, as the reading Member's Inbox shows it.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceInboxTurnInput {
    pub page_id: String,
    pub page_key: Option<String>,
    pub title: String,
    pub page_status: Option<ProjectWorkspaceInboxPageStatus>,
    pub scope: ProjectWorkspaceInboxScope,
    pub turn: crate::workspace::PageTurn,
    /// What the Turn says, as the Inbox row shows it: the pending question, report, last reply
    /// or failure, in Markdown except a question's exact words.
    pub body: String,
    pub options: Vec<String>,
    pub active_chat: Option<ProjectWorkspaceInboxChat>,
    pub pull_request_url: Option<String>,
}

/// Advice a routing run settles for one Turn of its request.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxSettledTurnAdvice {
    pub advice_id: String,
    pub page_id: String,
    pub episode: String,
    pub action: Option<InboxTurnAdviceAction>,
    pub summary: String,
    pub rationale: Option<String>,
}

/// A kind of decision the Member lets Nodex make without asking. Accepting work and settling a
/// chat are never among them.
#[derive(
    Clone, Copy, Debug, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize, ToSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum InboxAutoHandle {
    /// The Member's own clear request for work now starts or continues a chat.
    StartMyRequests,
    /// An Agent's follow-up goes back to the chat that left it, or a fork of that chat.
    ReturnFollowUps,
    /// A message is added to Todo, saved to Notes, filed in a Project or marked done.
    FileMessages,
    /// A chat waiting on the Member gets the reply or answer Nodex advised.
    AnswerChats,
    /// A batch Nodex gathered starts its chat, one batch at a time.
    StartBatches,
}

/// Turn advice Nodex may take for its Member without asking, as the Member's consent allows.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxDueTurnAdvice {
    pub member_id: String,
    pub page_id: String,
    pub advice: InboxTurnAdvice,
}

/// The suggestion requests one tidy started, and the rows they advise.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxTidyResult {
    pub request_ids: Vec<String>,
    pub page_ids: Vec<String>,
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxTurnNotification {
    pub member_id: String,
    pub page_id: String,
    pub episode: String,
}

/// A Page Turn that notifies its Member now, as a phone shows it: what the Inbox calls it and
/// the chat it waits on, if any.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct CurrentTurnNotification {
    pub member_id: String,
    pub page_id: String,
    pub episode: String,
    pub reason: Option<crate::workspace::TurnReason>,
    pub title: String,
    /// The opening of the Turn's message, at most 512 characters.
    pub body: String,
    /// The chat the Turn waits on: its Session and its conversation.
    pub session_id: Option<String>,
    pub conversation_id: Option<String>,
}

/// Returned-message context never changes the original author or message body.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxHandback {
    pub receipt_id: String,
    pub chat: ProjectWorkspaceInboxChat,
    pub reason: String,
    pub returned_at: String,
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ChatMessageHandbackReceipt {
    pub receipt_id: String,
    pub page_ids: Vec<String>,
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ChatMessageInbound {
    pub delivery_id: String,
    pub session_id: String,
    pub run_id: String,
    pub original_page_ids: Vec<String>,
    pub attachment_count: u32,
    pub question_answered: bool,
    pub receipt: Option<ChatMessageHandbackReceipt>,
}
/// Host-supplied original text and prepared binary attachments, read from Runtime.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct HandbackMessage {
    pub text: String,
    pub files: Vec<crate::library::LibraryFileChange>,
}

/// The sender's start choice. Execution defaults are resolved by the Desktop Host.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspaceInboxStartRequest {
    NewChat {
        execution_selection: Option<ProjectWorkspaceInboxExecutionSelection>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        preparation_error: Option<String>,
    },
    Routed {
        /// The host's settings decide whether this explicit request skips routing.
        suggestions_off: bool,
        execution_selection: Option<ProjectWorkspaceInboxExecutionSelection>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        preparation_error: Option<String>,
    },
}

#[cfg(test)]
mod tests {
    use super::ProjectWorkspaceInboxExecutionSelection;

    #[test]
    fn a_selection_frozen_before_the_worktree_choice_still_runs_in_a_worktree() {
        let selection: ProjectWorkspaceInboxExecutionSelection =
            serde_json::from_value(serde_json::json!({
                "model_selection": { "instanceId": "codex", "model": "gpt" },
                "interaction_mode": "default"
            }))
            .expect("a selection frozen before the worktree choice still parses");
        assert!(selection.worktree);
    }
}
