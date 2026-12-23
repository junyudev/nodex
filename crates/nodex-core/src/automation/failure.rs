//! Structured failure evidence shared by the clock and event execution paths.
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};
use nodex_core_contracts::automation::{
    AutomationFailure, AutomationFailureCode, AutomationFailureStage,
};
use std::sync::LazyLock;

pub(crate) fn bounded_detail(value: &str) -> Option<String> {
    static SECRET: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"(?i)authorization|bearer\s|api[_-]?key|password|secret|token\s*[:=]|sk-[\w-]{10}|gh[pousr]_|github_pat_|://[^/\s]+@|-----BEGIN|[?&]\w+=").expect("credential pattern")
    });
    if value.is_empty() || SECRET.is_match(value) {
        return None;
    }
    Some(value[..value.floor_char_boundary(2000)].into())
}

pub(crate) fn normalize(failure: &AutomationFailure) -> Result<AutomationFailure, StoreError> {
    use AutomationFailureCode::*;
    use AutomationFailureStage::*;
    let stage = match failure.code {
        Unknown => failure.stage,
        WorkspaceFailed => Preparation,
        TurnFailed | UsageLimited | NeedsInput | TimedOut | Interrupted => Running,
        ModelOff
        | ModelUnavailable
        | AgentUnavailable
        | NoFolder
        | FolderMissing
        | ProjectUnavailable
        | RunbookMissing
        | MaintainedPageMissing
        | ChatUnavailable
        | ChatAgentMismatch
        | OwnerUnavailable
        | AutomationChanged
        | ScriptFailed => Admission,
    };
    if stage != failure.stage
        || failure.params.iter().any(|(key, value)| {
            !matches!(
                key.as_str(),
                "agent" | "model" | "folder" | "project" | "minutes" | "resetAt" | "error"
            ) || value.len() > 4096
        })
    {
        return Err(StoreError::new(
            StoreErrorCode::InvalidInput,
            "Invalid Automation failure stage or parameters",
            false,
        ));
    }
    Ok(AutomationFailure {
        detail: failure.detail.as_deref().and_then(bounded_detail),
        ..failure.clone()
    })
}

pub(crate) fn reason(failure: &AutomationFailure) -> String {
    use AutomationFailureCode::*;
    let param = |name: &str, default: &str| {
        failure
            .params
            .get(name)
            .cloned()
            .unwrap_or_else(|| default.into())
    };
    let agent = param("agent", "Its Agent");
    let model = param("model", "Its model");
    match failure.code {
        ModelOff => format!("{model} is off in Settings → Agents"),
        ModelUnavailable => format!("{agent} no longer offers {model}"),
        AgentUnavailable => format!("{agent} isn’t available"),
        NoFolder => "It has no folder to run in".into(),
        FolderMissing => format!("The folder {} no longer exists", param("folder", "it uses")),
        ProjectUnavailable => format!(
            "Its Project {} is archived or deleted",
            param("project", "")
        ),
        RunbookMissing => "Its runbook was deleted".into(),
        MaintainedPageMissing => "The Page it keeps up to date was deleted".into(),
        ChatUnavailable => "The chat it continues is archived or deleted".into(),
        ChatAgentMismatch => format!("A heartbeat runs on its chat’s Agent, {agent}"),
        OwnerUnavailable => "Its Owner is no longer in this Space".into(),
        AutomationChanged => "The Automation changed before this run started".into(),
        WorkspaceFailed => "Couldn’t prepare its workspace".into(),
        TurnFailed => "The run ended with an error".into(),
        UsageLimited => format!("{agent} reached its usage limit"),
        NeedsInput => "It stopped at a question or approval".into(),
        TimedOut => format!(
            "It ran longer than {} minutes and was stopped",
            param("minutes", "14")
        ),
        Interrupted => "Nodex stopped before it finished".into(),
        ScriptFailed => match failure.params.get("error") {
            Some(error) => format!("Its script failed: {error}"),
            None => "Its script failed".into(),
        },
        Unknown => failure
            .detail
            .clone()
            .unwrap_or_else(|| "Something went wrong".into()),
    }
}
