//! Waits: one condition Nodex watches for a chat until it wakes that chat. Core owns the
//! Wait's lifecycle and its wake; the Desktop Host observes conditions and delivers wakes.
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// A pull request a Wait watches through a GitHub Source's account.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WaitPullRequest {
    pub source_id: String,
    pub host: String,
    /// `owner/name`.
    pub repository: String,
    pub repository_id: String,
    pub number: i64,
    pub url: String,
}

/// What a Wait waits for.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum WaitCondition {
    /// Every check suite with check runs is completed and every commit status is terminal on the
    /// pull request's current head, stable for 60 seconds.
    Checks { pull_request: WaitPullRequest },
    /// A review submitted after the Wait began.
    Review { pull_request: WaitPullRequest },
    /// The pull request is merged or closed.
    Merge { pull_request: WaitPullRequest },
    /// A moment arrives.
    Time { at_ms: i64 },
    /// A command the Host runs every interval prints something on stdout and exits 0.
    Script {
        command: String,
        interval_ms: i64,
        working_directory: String,
    },
}

#[derive(
    Clone, Copy, Debug, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize, ToSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum WaitConditionKind {
    Checks,
    Review,
    Merge,
    Time,
    Script,
}

impl WaitConditionKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Checks => "checks",
            Self::Review => "review",
            Self::Merge => "merge",
            Self::Time => "time",
            Self::Script => "script",
        }
    }
}

impl WaitCondition {
    pub fn kind(&self) -> WaitConditionKind {
        match self {
            Self::Checks { .. } => WaitConditionKind::Checks,
            Self::Review { .. } => WaitConditionKind::Review,
            Self::Merge { .. } => WaitConditionKind::Merge,
            Self::Time { .. } => WaitConditionKind::Time,
            Self::Script { .. } => WaitConditionKind::Script,
        }
    }

    pub fn pull_request(&self) -> Option<&WaitPullRequest> {
        match self {
            Self::Checks { pull_request }
            | Self::Review { pull_request }
            | Self::Merge { pull_request } => Some(pull_request),
            Self::Time { .. } | Self::Script { .. } => None,
        }
    }
}

/// `waiting` until the Wait ends: `met`, `overdue` once its deadline passes, `broken` when Nodex
/// can no longer observe it, or `canceled` without a wake.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WaitState {
    Waiting,
    Met,
    Overdue,
    Broken,
    Canceled,
}

/// The condition's state as the Host last saw it, such as "8 of 11 checks finished".
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct WaitObservation {
    pub observed_at_ms: i64,
    /// At most 500 characters.
    pub summary: String,
}

/// One observation's verdict. `settled.key` identifies what settled, such as a pull request head
/// and its finished checks; checks must report the same key twice, 60 seconds apart.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum WaitProbe {
    Pending,
    Settled { key: String, report: String },
    Failed { error: String },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WaitWakeState {
    Pending,
    Delivering,
    Accepted,
    Failed,
}

/// The one message that wakes a chat when its Wait ends. Core composes it; its identity and
/// body hash never change, so the Host can reconcile admission before sending again.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct WaitWake {
    pub message_id: String,
    pub body: String,
    pub body_hash: String,
    pub state: WaitWakeState,
    pub attempts: i64,
    /// The admission receipt once accepted.
    pub receipt: Option<String>,
    /// Why the last attempt failed.
    pub error: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ChatWait {
    pub id: String,
    pub session_id: String,
    pub condition: WaitCondition,
    /// The condition's subject — "PR #374", the Agent's words for a script, or a time — which
    /// interfaces phrase with the condition kind, such as "Waiting for CI on PR #374".
    pub label: String,
    pub created_at_ms: i64,
    pub deadline_at_ms: i64,
    pub state: WaitState,
    pub observation: Option<WaitObservation>,
    pub settled_key: Option<String>,
    pub settled_since_ms: Option<i64>,
    pub failures: i64,
    pub first_failed_at_ms: Option<i64>,
    pub last_error: Option<String>,
    pub ended_at_ms: Option<i64>,
    /// Why a Wait was canceled, went overdue or broke.
    pub end_reason: Option<String>,
    /// What the condition settled with, when it was met.
    pub report: Option<String>,
    pub wake: Option<WaitWake>,
    pub revision: i64,
    /// The chat's current execution binding, as its wake would be delivered now.
    pub execution_ref: Option<crate::workspace::ProjectWorkspaceSessionExecutionRef>,
    /// An effective execution hold applies to the chat; its wake waits for it to clear.
    pub held: bool,
}

/// A chat's earliest live Wait, as chat lists show it.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct SessionWait {
    pub wait_id: String,
    pub label: String,
    pub condition: WaitConditionKind,
    pub since_ms: i64,
    pub deadline_at_ms: i64,
    pub summary: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum WaitCommand {
    /// The chat's Agent registers a Wait through the Desktop Host's tool, after observing the
    /// condition once. An identical live condition in the same chat returns that Wait.
    Create {
        wait_id: String,
        condition: WaitCondition,
        label: String,
        deadline_at_ms: i64,
        observation: WaitObservation,
    },
    /// The chat's Agent, or a person who may manage the chat, ends a Wait without a wake.
    Cancel {
        wait_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    RecordObservation {
        wait_id: String,
        expected_revision: i64,
        observation: WaitObservation,
        probe: WaitProbe,
    },
    /// Ends a Wait whose deadline has passed: a time Wait is met, any other is overdue.
    Expire {
        wait_id: String,
    },
    BeginWake {
        wait_id: String,
    },
    SettleWake {
        wait_id: String,
        accepted: bool,
        receipt: String,
    },
    RecordWakeFailure {
        wait_id: String,
        reason: String,
    },
    /// A person who may manage the chat sends a wake that could not reach it once more: the same
    /// message, with fresh attempts, so the chat still receives it at most once.
    WakeAgain {
        wait_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WaitRead {
    /// The Host's work list: Waits still waiting, and ended Waits whose wake is pending or
    /// being delivered, ordered by identity.
    Live {
        after_id: Option<String>,
        limit: u32,
    },
    /// A chat's live Waits, the ones whose wake could not reach it, and its 20 most recently
    /// ended ones.
    Session { session_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WaitReadValue {
    Live {
        waits: Vec<ChatWait>,
    },
    Session {
        live: Vec<ChatWait>,
        /// Ended Waits whose wake could not reach the chat, newest first, until a Run starts
        /// after the wake failed or a person stops them.
        stranded: Vec<ChatWait>,
        ended: Vec<ChatWait>,
    },
}
