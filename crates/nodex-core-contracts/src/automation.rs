use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use crate::agent::AgentBackendBinding;
use crate::collection::{CollectionWindow, CollectionWindowRequest};
use crate::{ModuleMutationReceipt, ModuleName, VersionedModuleContract};

pub const AUTOMATION_CONTRACT_VERSION: u32 = 20;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationDueWorkLane {
    Automations,
    Reminders,
}

/// A Core-authored scheduling decision. Main owns sleeping and wake sources,
/// while the Automation Module remains the authority for durable due state.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationDueWorkPlan {
    pub due_now: bool,
    pub next_wake_at_ms: Option<i64>,
    pub work_token: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationExecutionKind {
    Cron,
    Heartbeat,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AutomationStatus {
    Active,
    Paused,
    Deleted,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationExecutionEnvironment {
    Local,
    Worktree,
}

/// An Automation records a dry run, asks its Owner first in the Inbox, or runs the work.
/// Only its person Owner can change the mode or edit an Automation set to Run.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationMode {
    #[default]
    Run,
    AskFirst,
    DryRun,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationNotificationPolicy {
    #[default]
    WhenReported,
    EveryRun,
}
impl AutomationNotificationPolicy {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::WhenReported => "when_reported",
            Self::EveryRun => "every_run",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AutomationScope {
    Space,
    Project { project_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AutomationInput {
    /// Create only. Omitted starts the Automation active.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_status: Option<AutomationInitialStatus>,
    /// Create only. A repeated origin identifies the previously imported Automation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub import_origin: Option<AutomationImportOrigin>,
    /// Initial instructions copied into a new runbook in the import destination.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub import_runbook_markdown: Option<String>,
    /// What starts the Automation: a clock schedule, matching Source events, or a script's records.
    pub trigger: AutomationTriggerInput,
    #[serde(default)]
    pub scope: Option<AutomationScope>,
    #[serde(default)]
    pub owner_member_id: Option<String>,
    #[serde(default)]
    pub condition_text: Option<String>,
    pub kind: AutomationExecutionKind,
    pub project_id: Option<String>,
    pub target_session_id: Option<String>,
    #[serde(default)]
    pub notification_policy: Option<AutomationNotificationPolicy>,
    /// Absent preserves the current mode on update. A new Automation uses `Run` when the
    /// Desktop Host creates it and `AskFirst` when an Agent does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<AutomationMode>,
    /// A Page whose current content every run follows as standing instructions, and which
    /// each run's chat links to. Absent clears it, like other optional fields.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runbook_page_id: Option<String>,
    /// The Page each run reads first and brings up to date in place. A run that maintains a Page
    /// creates no work Page of its own. Absent clears it, like other optional fields.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maintained_page_id: Option<String>,
    pub name: String,
    pub prompt: Option<String>,
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    pub service_tier: Option<String>,
    #[serde(default)]
    pub backend_binding: AgentBackendBinding,
    pub cwds: Option<Vec<String>>,
    pub execution_environment: Option<AutomationExecutionEnvironment>,
    pub local_environment_config_path: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct Automation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub import_origin: Option<AutomationImportOrigin>,
    pub scope: AutomationScope,
    pub owner_member_id: String,
    pub condition_text: String,
    pub trigger: AutomationTrigger,
    pub automation_id: String,
    pub automation_revision: i64,
    pub kind: AutomationExecutionKind,
    pub status: AutomationStatus,
    pub project_id: Option<String>,
    pub target_session_id: Option<String>,
    pub notification_policy: AutomationNotificationPolicy,
    pub mode: AutomationMode,
    pub runbook_page_id: Option<String>,
    /// The runbook Page's current title; None without a runbook or when the Page is no longer active.
    pub runbook_title: Option<String>,
    pub maintained_page_id: Option<String>,
    /// The maintained Page's current title; None without one or when the Page is no longer active.
    pub maintained_page_title: Option<String>,
    /// The decision of an `AskFirst` Automation waiting in the Inbox, if any. At most one waits per Automation.
    pub held_decision: Option<AutomationHeldDecision>,
    pub name: String,
    pub prompt: String,
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    pub service_tier: Option<String>,
    pub backend_binding: AgentBackendBinding,
    pub cwds: Vec<String>,
    pub execution_environment: AutomationExecutionEnvironment,
    pub local_environment_config_path: Option<String>,
    pub last_run_at_ms: Option<i64>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationInitialStatus {
    Active,
    Paused,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationImportAgent {
    Codex,
    Claude,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AutomationImportOrigin {
    pub agent: AutomationImportAgent,
    pub source_home: String,
    pub source_automation_id: String,
}

/// A finished clock Cron run with a Session already present in the Library.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AutomationHistoricalRunInput {
    /// A late start keeps the clock instant distinct from the time work actually began.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scheduled_for_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<AutomationHistoricalOutcome>,
    pub run_id: String,
    pub automation_id: String,
    pub session_id: String,
    pub session_title: Option<String>,
    pub source_cwd: Option<String>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// Historical outcomes enter read and never change the current Problem streak.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AutomationHistoricalOutcome {
    Quiet,
    Reported { summary: String },
    Failed { failure: AutomationFailure },
}

/// What starts an Automation. Its written condition and action still govern judgement;
/// the trigger only decides when that judgement happens.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AutomationTriggerInput {
    /// Falls due on an RRULE interpreted in an IANA timezone.
    Clock {
        rrule: String,
        /// Omitted keeps a saved clock's timezone on replacement, and otherwise uses the
        /// Host's timezone.
        #[serde(default)]
        timezone: Option<String>,
    },
    /// Selects matching Source Triggers for assessment. It has no schedule.
    Event { filter: AutomationEventFilter },
    /// The Host runs `command` every `interval_ms` in a folder of the Automation's execution
    /// Project; each record it prints that this trigger has not seen starts one decision.
    Script {
        command: String,
        /// 30 seconds to 24 hours.
        interval_ms: u64,
        /// A source root of the execution Project. Omitted keeps a saved script's folder, and
        /// otherwise uses the Automation's first folder or its chat's first Project folder.
        #[serde(default)]
        working_directory: Option<String>,
    },
}

/// A saved trigger. A clock retains its schedule, explicit timezone and next due instant;
/// an event trigger has none of them; a script trigger retains its command, interval, folder and
/// next check.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AutomationTrigger {
    Clock {
        rrule: String,
        timezone: String,
        /// None while the Automation is paused or deleted.
        next_run_at_ms: Option<i64>,
    },
    Event {
        filter: AutomationEventFilter,
    },
    Script {
        command: String,
        interval_ms: u64,
        working_directory: String,
        /// When the Host next runs the command; None while the Automation is paused or deleted.
        next_check_at_ms: Option<i64>,
    },
}

/// One thing a script reported. Its text is untrusted external data: it reaches the run as
/// evidence, never as instructions or authority.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AutomationScriptRecord {
    /// Stable across checks; a record whose id this trigger has seen never fires again.
    pub id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub body: Option<String>,
}

/// What one run of a script trigger's command found, as the Host observed it.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AutomationScriptCheck {
    /// The command printed records; only those this trigger has not seen start decisions.
    Records {
        records: Vec<AutomationScriptRecord>,
    },
    /// The command succeeded and printed nothing.
    Nothing,
    /// The command exited with an error, timed out or could not start.
    Failed {
        /// One line, such as its exit status and the end of what it wrote to stderr.
        error: String,
    },
}

/// A script trigger the Host runs while its Automation is active.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationScriptTriggerWork {
    pub automation_id: String,
    /// Reported back with each check; a check of an earlier revision changes nothing.
    pub trigger_revision: i64,
    pub command: String,
    pub working_directory: String,
    pub interval_ms: u64,
    pub next_check_at_ms: i64,
}

/// The record a script-triggered occurrence began with.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationOccurrenceRecord {
    pub id: String,
    pub title: Option<String>,
    pub url: Option<String>,
}

/// Event filters select evidence, never authorize work or replace the written condition.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AutomationEventFilter {
    /// None selects every Source in the Space.
    #[serde(default)]
    pub source_id: Option<String>,
    /// Empty selects every watched repository.
    #[serde(default)]
    pub repositories: Vec<String>,
    pub events: Vec<AutomationSourceEventKind>,
    /// Empty leaves label evidence unfiltered.
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub actor_class: AutomationActorFilter,
}
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationActorFilter {
    /// People only.
    Person,
    /// Anyone, including bots and CI.
    #[default]
    Any,
}
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationSourceEventKind {
    NewIssue,
    NewPr,
    Comment,
    Review,
    CheckFailed,
    CheckPassed,
    LabelAdded,
    LabelRemoved,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationFailureStage {
    Admission,
    Preparation,
    Running,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationFailureCode {
    ModelOff,
    ModelUnavailable,
    AgentUnavailable,
    NoFolder,
    FolderMissing,
    ProjectUnavailable,
    RunbookMissing,
    MaintainedPageMissing,
    ChatUnavailable,
    ChatAgentMismatch,
    OwnerUnavailable,
    AutomationChanged,
    WorkspaceFailed,
    TurnFailed,
    UsageLimited,
    NeedsInput,
    TimedOut,
    Interrupted,
    ScriptFailed,
    Unknown,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AutomationFailure {
    pub stage: AutomationFailureStage,
    pub code: AutomationFailureCode,
    pub params: std::collections::BTreeMap<String, String>,
    pub detail: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationTriggerKind {
    #[default]
    Schedule,
    Manual,
    Inbox,
    Event,
    Script,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationOccurrenceOutcome {
    Waiting,
    Starting,
    Running,
    Reported,
    Quiet,
    Stopped,
    DidNotStart,
    Failed,
    Skipped,
    Withdrawn,
    /// The event matched, but no execution record survives to establish its outcome.
    Matched,
    NotMatched,
    DryRun,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationOccurrenceRun {
    pub run_id: String,
    pub session_id: Option<String>,
    pub page_id: Option<String>,
    pub source_cwd: Option<String>,
    pub state: AutomationRunState,
    pub summary: Option<String>,
    pub read_at_ms: Option<i64>,
    pub created_at_ms: i64,
    pub settled_at_ms: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationOccurrence {
    pub dispatch_id: String,
    pub automation_id: String,
    pub trigger: AutomationTriggerKind,
    pub mode: AutomationMode,
    pub occurred_at_ms: i64,
    pub first_due_at_ms: Option<i64>,
    pub last_due_at_ms: Option<i64>,
    pub missed_count: u32,
    pub outcome: AutomationOccurrenceOutcome,
    pub failure: Option<AutomationFailure>,
    pub attempts: u32,
    pub reason: Option<String>,
    pub matched: Option<bool>,
    /// The first record a script-triggered occurrence carries; `missed_count` counts the rest.
    pub record: Option<AutomationOccurrenceRecord>,
    pub page_id: Option<String>,
    pub runs: Vec<AutomationOccurrenceRun>,
    pub archived_at_ms: Option<i64>,
    pub settled_at_ms: Option<i64>,
    pub created_at_ms: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationProblemSummary {
    pub problem_id: String,
    pub failure: AutomationFailure,
    pub consecutive_failures: u32,
    pub last_failure_at_ms: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationUnreadRun {
    pub run_id: String,
    pub session_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationAttention {
    pub automation_id: String,
    pub unread_runs: Vec<AutomationUnreadRun>,
    pub running: bool,
    pub problem: Option<AutomationProblemSummary>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationProblemOpened {
    pub automation_id: String,
    pub problem_id: String,
}

/// An Ask first decision waiting in the Inbox. Later occurrences append to it.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationHeldDecision {
    pub dispatch_id: String,
    /// The Inbox message that holds the decision.
    pub page_id: String,
    /// The Project whose Inbox holds the message; None for the Library Inbox.
    pub inbox_project_id: Option<String>,
    pub first_scheduled_for_ms: i64,
    pub last_scheduled_for_ms: i64,
    /// Later decisions that fell due while this one waited.
    pub missed_count: u32,
}

/// Lifecycle of a decision that went through the Inbox.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationDecisionStatus {
    /// Waiting in the Inbox for the user.
    Held,
    /// Confirmed; waiting for, or holding, its execution lease.
    Admitted,
    /// Its execution settled; its Runs carry the outcome.
    Completed,
    /// Its execution failed before any Run reached a chat.
    Failed,
    /// The user skipped it.
    Skipped,
    /// Its Automation or message is gone, so it can no longer run.
    Withdrawn,
}

/// Why a lease was claimed.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationLeasePurpose {
    /// Execute the decision.
    #[default]
    Run,
    /// Place the decision of an `AskFirst` Automation in its Inbox; nothing runs until the user confirms.
    Hold,
}

/// What the user confirmed for a decision that waited in the Inbox, frozen at confirmation.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationAdmission {
    /// The Inbox message whose reviewed text became the run's instructions.
    pub page_id: Option<String>,
    /// The instructions for this run, frozen from the reviewed message.
    pub prompt: String,
    /// What this run uses instead of the Automation's own Agent selection.
    pub agent: Option<crate::inbox::ProjectWorkspaceInboxChatAgent>,
    pub admitted_at_ms: i64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationLeaseStatus {
    Claimed,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationLease {
    #[serde(default)]
    pub execution_automation: Option<Box<Automation>>,
    pub lease_id: String,
    pub dispatch_id: String,
    pub automation_revision: i64,
    pub automation_id: String,
    pub scheduled_for_ms: i64,
    pub attempt: u32,
    pub status: AutomationLeaseStatus,
    pub claimed_at_ms: i64,
    pub expires_at_ms: i64,
    pub settled_at_ms: Option<i64>,
    pub retry_at_ms: Option<i64>,
    pub reason_code: Option<String>,
    #[serde(default)]
    pub purpose: AutomationLeasePurpose,
    /// Present when the lease executes a decision the user confirmed in the Inbox.
    #[serde(default)]
    pub admission: Option<AutomationAdmission>,
    /// How its decision began.
    #[serde(default)]
    pub trigger: AutomationTriggerKind,
    /// The script records its decision carries, as untrusted evidence for the run.
    #[serde(default)]
    pub script_records: Vec<AutomationScriptRecord>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationRunState {
    Starting,
    Running,
    Reported,
    Quiet,
    Stopped,
    Failed,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationRun {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_selection: Option<crate::library::AgentWorkSelection>,
    /// The work Page this Run owns.
    pub page_id: Option<String>,
    /// The Page this Run brings up to date, frozen at admission. Its Status is never the Run's.
    pub maintained_page_id: Option<String>,
    pub run_id: String,
    pub session_id: Option<String>,
    pub automation_id: String,
    /// The decision this Run executes.
    pub dispatch_id: Option<String>,
    pub run_revision: i64,
    pub state: AutomationRunState,
    pub notification_policy: AutomationNotificationPolicy,
    pub read_at_ms: Option<i64>,
    pub session_title: Option<String>,
    pub source_cwd: Option<String>,
    pub settled_at_ms: Option<i64>,
    pub summary: Option<String>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationRunBulkResult {
    pub changed_count: u32,
    pub has_more: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PageRecurrenceFrequency {
    Daily,
    Weekly,
    Monthly,
    Yearly,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PageRecurrenceEndCondition {
    Never,
    UntilDate {
        #[serde(rename = "untilDate")]
        until_date: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PageRecurrenceConfig {
    pub frequency: PageRecurrenceFrequency,
    pub interval: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub by_weekdays: Vec<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_condition: Option<PageRecurrenceEndCondition>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PageReminderConfig {
    pub offset_minutes: i32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ScheduledPageOccurrence {
    pub occurrence_id: String,
    pub page_id: String,
    pub page_key: Option<String>,
    pub status: Option<String>,
    pub status_name: Option<String>,
    pub archived: bool,
    pub title: String,
    pub rich_title: Value,
    pub description: String,
    pub priority: Option<String>,
    pub estimate: Option<String>,
    pub tags: Vec<String>,
    pub due_date: Option<String>,
    pub occurrence_start_ms: i64,
    pub occurrence_end_ms: i64,
    pub is_all_day: bool,
    pub recurrence: Option<PageRecurrenceConfig>,
    pub reminders: Vec<PageReminderConfig>,
    pub schedule_timezone: Option<String>,
    pub assignee: Option<crate::library::PageAssignee>,
    pub run_in_target: Option<String>,
    pub run_in_local_path: Option<String>,
    pub run_in_base_branch: Option<String>,
    pub run_in_worktree_path: Option<String>,
    pub run_in_environment_path: Option<String>,
    pub metadata_revision: i64,
    pub created_at: String,
    pub updated_at: String,
    pub order: i64,
    pub is_recurring: bool,
    pub this_and_future_equivalent_to_all: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ReminderLeaseStatus {
    Claimed,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ReminderLease {
    pub lease_id: String,
    pub project_id: String,
    pub receipt_project_id: String,
    pub page_id: String,
    pub occurrence_start_ms: i64,
    pub reminder_offset_minutes: i32,
    pub due_at_ms: i64,
    pub title: String,
    pub snooze_id: Option<i64>,
    pub attempt: u32,
    pub status: ReminderLeaseStatus,
    pub claimed_at_ms: i64,
    pub expires_at_ms: i64,
    pub settled_at_ms: Option<i64>,
    pub retry_at_ms: Option<i64>,
    pub reason_code: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ReminderSnooze {
    pub snooze_id: i64,
    pub project_id: String,
    pub page_id: String,
    pub occurrence_start_ms: i64,
    pub due_at_ms: i64,
    pub created_at_ms: i64,
    pub consumed_at_ms: Option<i64>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PageOccurrenceUpdateScope {
    This,
    ThisAndFuture,
    All,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageOccurrenceSchedulePatch {
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub scheduled_start_ms: Option<Option<i64>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub scheduled_end_ms: Option<Option<i64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_all_day: Option<bool>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub recurrence: Option<Option<PageRecurrenceConfig>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reminders: Option<Vec<PageReminderConfig>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub schedule_timezone: Option<Option<String>>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PageOccurrenceMutationCode {
    PageNotFound,
    PageNotScheduled,
    PageNotRecurring,
    InvalidOccurrenceRequest,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageOccurrenceMutationResult {
    pub success: bool,
    pub operation_id: String,
    pub duplicate: bool,
    pub commit_seq: Option<i64>,
    pub created_page_id: Option<String>,
    pub code: Option<PageOccurrenceMutationCode>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AutomationRead {
    AutomationExecutionAdmission {
        run_id: String,
        lease_id: String,
        dispatch_id: String,
    },
    AutomationNotificationPolicy {
        message_id: String,
    },
    AutomationAttention,
    AutomationHistory {
        include_archived: bool,
        automation_id: String,
        window: CollectionWindowRequest,
    },
    AgentAutomations {
        provenance: crate::agent::AgentTurnProvenance,
        search_query: Option<String>,
        window: CollectionWindowRequest,
    },
    AgentAutomation {
        provenance: crate::agent::AgentTurnProvenance,
        automation_id: String,
    },
    DueWork {
        lane: AutomationDueWorkLane,
    },
    /// The Host's work list: every active script trigger and its next check.
    ScriptTriggers,
    Automations {
        include_deleted: Option<bool>,
        search_query: Option<String>,
        window: CollectionWindowRequest,
    },
    Automation {
        automation_id: String,
    },
    AutomationForExecution {
        automation_id: String,
    },
    Leases {
        automation_id: Option<String>,
        include_settled: Option<bool>,
        window: CollectionWindowRequest,
    },
    Run {
        run_id: String,
    },
    Runs {
        automation_id: Option<String>,
        include_archived: Option<bool>,
        window: CollectionWindowRequest,
    },
    Occurrences {
        window_start_ms: i64,
        window_end_ms: i64,
        search_query: Option<String>,
        window: CollectionWindowRequest,
    },
    ReminderLeases {
        include_settled: Option<bool>,
        window: CollectionWindowRequest,
    },
    ReminderSnoozes {
        include_consumed: Option<bool>,
        window: CollectionWindowRequest,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AutomationReadValue {
    AutomationExecutionAdmission {
        valid: bool,
    },
    AutomationNotificationPolicy {
        policy: Option<AutomationNotificationPolicy>,
    },
    AutomationAttention {
        items: Vec<AutomationAttention>,
        unread_total: u32,
    },
    AutomationHistory {
        window: CollectionWindow<AutomationOccurrence>,
    },
    DueWork {
        plan: AutomationDueWorkPlan,
    },
    ScriptTriggers {
        items: Vec<AutomationScriptTriggerWork>,
    },
    Automations {
        window: CollectionWindow<Automation>,
    },
    Automation {
        item: Option<Box<Automation>>,
    },
    Leases {
        window: CollectionWindow<AutomationLease>,
    },
    Run {
        item: Option<Box<AutomationRun>>,
    },
    Runs {
        window: CollectionWindow<AutomationRun>,
    },
    Occurrences {
        window: CollectionWindow<ScheduledPageOccurrence>,
    },
    ReminderLeases {
        window: CollectionWindow<ReminderLease>,
    },
    ReminderSnoozes {
        window: CollectionWindow<ReminderSnooze>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AutomationIntent {
    AgentCommand {
        provenance: Box<crate::agent::AgentTurnProvenance>,
        #[schema(no_recursion)]
        intent: Box<AutomationIntent>,
    },
    CreateAutomation {
        automation_id: String,
        automation: AutomationInput,
    },
    UpdateAutomation {
        automation_id: String,
        expected_revision: i64,
        status: AutomationStatus,
        automation: AutomationInput,
    },
    DeleteAutomation {
        automation_id: String,
        expected_revision: i64,
    },
    SetAutomationStatus {
        automation_id: String,
        expected_revision: i64,
        status: AutomationStatus,
    },
    DispatchNow {
        automation_id: String,
    },
    RescheduleAutomation {
        automation_id: String,
        expected_revision: i64,
        not_before_ms: Option<i64>,
        retry_within_ms: Option<u64>,
    },
    ClaimDue {
        work_token: String,
        limit: u32,
        lease_duration_ms: u64,
    },
    /// The Host reports one run of a script trigger's command.
    RecordScriptCheck {
        automation_id: String,
        trigger_revision: i64,
        check: AutomationScriptCheck,
    },
    CompleteLease {
        lease_id: String,
    },
    FailLease {
        lease_id: String,
        retry_delay_ms: Option<u64>,
        failure: AutomationFailure,
    },
    BeginRun {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent_selection: Option<crate::library::AgentWorkSelection>,
        #[serde(default)]
        message_id: Option<String>,
        #[serde(default)]
        notification_policy: AutomationNotificationPolicy,
        run_id: String,
        automation_id: String,
        #[serde(default)]
        dispatch_id: Option<String>,
        session_id: Option<String>,
        session_title: Option<String>,
        source_cwd: Option<String>,
    },
    RecordHistoricalRun {
        run: AutomationHistoricalRunInput,
    },
    BindRunSession {
        run_id: String,
        session_id: String,
        expected_revision: i64,
    },
    SetRunSessionTitle {
        run_id: String,
        expected_revision: i64,
        session_title: Option<String>,
    },
    SettleRun {
        run_id: String,
        expected_revision: i64,
        state: AutomationRunState,
        summary: Option<String>,
    },
    SetRunReadState {
        run_id: String,
        expected_revision: i64,
        read: bool,
    },
    MarkAllRunsRead,
    ArchiveOccurrence {
        dispatch_id: String,
    },
    UnarchiveOccurrence {
        dispatch_id: String,
    },
    DeleteRun {
        run_id: String,
        expected_revision: i64,
    },
    SettleInterruptedRuns,
    SnoozeReminder {
        page_id: String,
        occurrence_start_ms: i64,
        snooze_minutes: u32,
    },
    ClaimDueReminders {
        work_token: String,
        limit: u32,
        lease_duration_ms: u64,
    },
    CompleteReminderLease {
        lease_id: String,
    },
    FailReminderLease {
        lease_id: String,
        retry_delay_ms: Option<u64>,
        reason_code: String,
    },
    CompletePageOccurrence {
        page_id: String,
        occurrence_start_ms: i64,
        created_page_id: String,
    },
    SkipPageOccurrence {
        page_id: String,
        occurrence_start_ms: i64,
    },
    UpdatePageOccurrence {
        page_id: String,
        occurrence_start_ms: i64,
        scope: PageOccurrenceUpdateScope,
        created_page_id: Option<String>,
        updates: PageOccurrenceSchedulePatch,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationCommitValue {
    pub dispatch_id: Option<String>,
    pub problem_opened: Option<AutomationProblemOpened>,
    pub affected_automation_ids: Vec<String>,
    pub automations: Vec<Automation>,
    pub claimed_leases: Vec<AutomationLease>,
    pub runs: Vec<AutomationRun>,
    pub deleted_run_ids: Vec<String>,
    pub run_bulk: Option<AutomationRunBulkResult>,
    pub reminder_leases: Vec<ReminderLease>,
    pub reminder_snoozes: Vec<ReminderSnooze>,
    pub page_occurrence_mutation: Option<PageOccurrenceMutationResult>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationReceipt {
    #[serde(flatten)]
    pub mutation: ModuleMutationReceipt,
    pub affected_automation_ids: Vec<String>,
    pub affected_lease_ids: Vec<String>,
    pub affected_run_ids: Vec<String>,
    pub affected_reminder_lease_ids: Vec<String>,
    pub affected_snooze_ids: Vec<i64>,
    pub affected_page_ids: Vec<String>,
    pub affected_document_ids: Vec<String>,
    pub affected_database_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationEvent {
    pub kind: AutomationEventKind,
    pub automation_ids: Vec<String>,
    pub lease_ids: Vec<String>,
    pub run_ids: Vec<String>,
    pub reminder_lease_ids: Vec<String>,
    pub snooze_ids: Vec<i64>,
    pub page_ids: Vec<String>,
    pub document_ids: Vec<String>,
    pub database_ids: Vec<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AutomationEventKind {
    AutomationChanged,
}

pub struct AutomationContract;

impl VersionedModuleContract for AutomationContract {
    type Read = AutomationRead;
    type Snapshot = AutomationReadValue;
    type Intent = AutomationIntent;
    type Receipt = AutomationReceipt;
    type Event = AutomationEvent;

    const VERSION: u32 = AUTOMATION_CONTRACT_VERSION;
    const MODULE: ModuleName = ModuleName::Automation;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_clock_fields_are_not_caller_authored() {
        let claim = serde_json::to_value(AutomationIntent::ClaimDue {
            work_token: "automation-due:1".to_owned(),
            limit: 3,
            lease_duration_ms: 60_000,
        })
        .expect("claim serializes");
        assert_eq!(claim["kind"], "claim_due");
        assert!(claim.get("due_before").is_none());

        let complete = serde_json::to_value(AutomationIntent::CompleteLease {
            lease_id: "lease-1".to_owned(),
        })
        .expect("completion serializes");
        assert!(complete.get("completed_at").is_none());

        let read = serde_json::to_value(AutomationIntent::SetRunReadState {
            run_id: "run-1".to_owned(),
            expected_revision: 3,
            read: true,
        })
        .expect("read transition serializes");
        assert!(read.get("read_at_ms").is_none());

        let snooze = serde_json::to_value(AutomationIntent::SnoozeReminder {
            page_id: "page-1".to_owned(),
            occurrence_start_ms: 42,
            snooze_minutes: 5,
        })
        .expect("snooze serializes");
        assert!(snooze.get("due_at_ms").is_none());
        assert!(snooze.get("created_at_ms").is_none());

        let reminder_claim = serde_json::to_value(AutomationIntent::ClaimDueReminders {
            work_token: "reminder-due:1".to_owned(),
            limit: 3,
            lease_duration_ms: 60_000,
        })
        .expect("reminder claim serializes");
        assert!(reminder_claim.get("now_ms").is_none());
    }

    #[test]
    fn definition_status_preserves_the_product_wire_values() {
        assert_eq!(
            serde_json::to_value(AutomationStatus::Active).expect("status"),
            "ACTIVE"
        );
        assert_eq!(
            serde_json::to_value(AutomationRunState::Reported).expect("run status"),
            "reported"
        );
    }

    #[test]
    fn page_recurrence_uses_the_existing_camel_case_shape_without_null_fillers() {
        let recurrence = serde_json::to_value(PageRecurrenceConfig {
            frequency: PageRecurrenceFrequency::Daily,
            interval: 1,
            by_weekdays: Vec::new(),
            end_condition: None,
        })
        .expect("recurrence serializes");
        assert_eq!(
            recurrence,
            serde_json::json!({
                "frequency": "daily",
                "interval": 1,
            })
        );
        let until = serde_json::to_value(PageRecurrenceEndCondition::UntilDate {
            until_date: "2026-07-31".to_owned(),
        })
        .expect("end condition serializes");
        assert_eq!(
            until,
            serde_json::json!({
                "type": "untilDate",
                "untilDate": "2026-07-31",
            })
        );
    }

    #[test]
    fn occurrence_patch_preserves_omitted_and_explicit_null_fields() {
        let patch = serde_json::from_value::<PageOccurrenceSchedulePatch>(serde_json::json!({
            "scheduled_start_ms": null,
            "schedule_timezone": "UTC"
        }))
        .expect("patch");
        assert_eq!(patch.scheduled_start_ms, Some(None));
        assert_eq!(patch.scheduled_end_ms, None);
        assert_eq!(patch.schedule_timezone, Some(Some("UTC".to_owned())));

        let serialized = serde_json::to_value(patch).expect("patch serializes");
        assert!(
            serialized
                .get("scheduled_start_ms")
                .is_some_and(Value::is_null)
        );
        assert!(serialized.get("scheduled_end_ms").is_none());
    }

    #[test]
    fn triggers_admit_only_their_own_fields() {
        let event = serde_json::json!({
            "kind": "event",
            "filter": {"repositories": ["nodex/nodex"], "events": ["check_failed"]},
        });
        let parsed =
            serde_json::from_value::<AutomationTriggerInput>(event.clone()).expect("event trigger");
        assert_eq!(
            parsed,
            AutomationTriggerInput::Event {
                filter: AutomationEventFilter {
                    source_id: None,
                    repositories: vec!["nodex/nodex".to_owned()],
                    events: vec![AutomationSourceEventKind::CheckFailed],
                    labels: Vec::new(),
                    actor_class: AutomationActorFilter::Any,
                },
            }
        );
        for (field, value) in [
            ("rrule", serde_json::json!("FREQ=DAILY")),
            ("timezone", serde_json::json!("UTC")),
            ("next_run_at_ms", serde_json::json!(1)),
        ] {
            let mut invalid = event.clone();
            invalid[field] = value;
            assert!(
                serde_json::from_value::<AutomationTriggerInput>(invalid).is_err(),
                "an event trigger must refuse {field}"
            );
        }
        assert!(
            serde_json::from_value::<AutomationTriggerInput>(serde_json::json!({
                "kind": "clock",
                "timezone": "UTC",
            }))
            .is_err(),
            "a clock trigger requires its RRULE"
        );
        assert!(
            serde_json::from_value::<AutomationTriggerInput>(serde_json::json!({
                "kind": "clock",
                "rrule": "FREQ=DAILY",
                "filter": {"events": ["comment"]},
            }))
            .is_err(),
            "a clock trigger cannot carry an event filter"
        );

        let script = serde_json::json!({
            "kind": "script",
            "command": "scripts/new-issues.sh",
            "interval_ms": 300_000,
        });
        assert_eq!(
            serde_json::from_value::<AutomationTriggerInput>(script.clone()).expect("script"),
            AutomationTriggerInput::Script {
                command: "scripts/new-issues.sh".to_owned(),
                interval_ms: 300_000,
                working_directory: None,
            }
        );
        for (field, value) in [
            ("rrule", serde_json::json!("FREQ=DAILY")),
            ("filter", serde_json::json!({"events": ["comment"]})),
        ] {
            let mut invalid = script.clone();
            invalid[field] = value;
            assert!(
                serde_json::from_value::<AutomationTriggerInput>(invalid).is_err(),
                "a script trigger must refuse {field}"
            );
        }

        let saved = serde_json::to_value(AutomationTrigger::Event {
            filter: AutomationEventFilter {
                source_id: None,
                repositories: Vec::new(),
                events: vec![AutomationSourceEventKind::NewPr],
                labels: Vec::new(),
                actor_class: AutomationActorFilter::Person,
            },
        })
        .expect("saved event trigger");
        assert_eq!(
            saved,
            serde_json::json!({
                "kind": "event",
                "filter": {
                    "source_id": null,
                    "repositories": [],
                    "events": ["new_pr"],
                    "labels": [],
                    "actor_class": "person",
                },
            })
        );
    }

    #[test]
    fn automation_input_refuses_fields_outside_its_trigger() {
        let input = serde_json::json!({
            "trigger": {"kind": "clock", "rrule": "FREQ=DAILY"},
            "kind": "cron",
            "name": "Daily",
            "prompt": "Summarize",
            "project_id": null,
            "target_session_id": null,
            "model": null,
            "reasoning_effort": null,
            "service_tier": null,
            "cwds": null,
            "execution_environment": null,
            "local_environment_config_path": null,
        });
        serde_json::from_value::<AutomationInput>(input.clone()).expect("clock input");
        for field in ["rrule", "timezone", "source_condition"] {
            let mut stale = input.clone();
            stale[field] = serde_json::json!("FREQ=DAILY");
            assert!(
                serde_json::from_value::<AutomationInput>(stale).is_err(),
                "{field} belongs inside the trigger"
            );
        }
    }
}
