use serde::Serialize;
use thiserror::Error;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CliErrorCode {
    ProfileMismatch,
    ProjectNotFound,
    ProjectAmbiguous,
    ProjectRequired,
    ScopeNotFound,
    ScopeAmbiguous,
    IdentityUnauthorized,
    AgentTurnEnded,
    AgentSessionUnavailable,
    AgentGenerationChanged,
    AgentBindingMalformed,

    ScopeBudgetExceeded,
    MaterializationStale,
    CoreUnavailable,
    ProtocolIncompatible,
    SnapshotExpired,
    RgArgumentUnsupported,
    PatchSyntax,
    PatchInvalid,
    PatchNotFound,
    PatchAmbiguous,
    PatchOverlap,
    EtagConflict,
    ProtectedOwnerDeletion,
    IdempotencyKeyReused,
    IdempotencyWindowExpired,
    DraftUnsafePath,
    MetaYamlSyntax,
    MetaYamlInvalid,
    PageIdMismatch,
    DraftReadOnlyFieldChanged,
    DraftInvalidMarkdown,
    DraftAlreadyApplied,
    DraftConflict,
    DraftAmbiguousEdit,
    DraftEditLimit,
    SkillBundleUnavailable,
    SkillBundleInvalid,
    SkillTargetConflict,
    SkillTargetRaced,
    SkillAgentUnsupported,
    OpenFailed,
    InvalidInput,
    Internal,
}

impl CliErrorCode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ProfileMismatch => "PROFILE_MISMATCH",
            Self::ProjectNotFound => "PROJECT_NOT_FOUND",
            Self::ProjectAmbiguous => "PROJECT_AMBIGUOUS",
            Self::ProjectRequired => "PROJECT_REQUIRED",
            Self::ScopeNotFound => "SCOPE_NOT_FOUND",
            Self::ScopeAmbiguous => "SCOPE_AMBIGUOUS",
            Self::IdentityUnauthorized => "IDENTITY_UNAUTHORIZED",
            Self::AgentTurnEnded => "AGENT_TURN_ENDED",
            Self::AgentSessionUnavailable => "AGENT_SESSION_UNAVAILABLE",
            Self::AgentGenerationChanged => "AGENT_GENERATION_CHANGED",
            Self::AgentBindingMalformed => "AGENT_BINDING_MALFORMED",

            Self::ScopeBudgetExceeded => "SCOPE_BUDGET_EXCEEDED",
            Self::MaterializationStale => "MATERIALIZATION_STALE",
            Self::CoreUnavailable => "CORE_UNAVAILABLE",
            Self::ProtocolIncompatible => "PROTOCOL_INCOMPATIBLE",
            Self::SnapshotExpired => "SNAPSHOT_EXPIRED",
            Self::RgArgumentUnsupported => "RG_ARGUMENT_UNSUPPORTED",
            Self::PatchSyntax => "PATCH_SYNTAX",
            Self::PatchInvalid => "PATCH_INVALID",
            Self::PatchNotFound => "PATCH_NOT_FOUND",
            Self::PatchAmbiguous => "PATCH_AMBIGUOUS",
            Self::PatchOverlap => "PATCH_OVERLAP",
            Self::EtagConflict => "ETAG_CONFLICT",
            Self::ProtectedOwnerDeletion => "PROTECTED_OWNER_DELETION",
            Self::IdempotencyKeyReused => "IDEMPOTENCY_KEY_REUSED",
            Self::IdempotencyWindowExpired => "IDEMPOTENCY_WINDOW_EXPIRED",
            Self::DraftUnsafePath => "DRAFT_UNSAFE_PATH",
            Self::MetaYamlSyntax => "META_YAML_SYNTAX",
            Self::MetaYamlInvalid => "META_YAML_INVALID",
            Self::PageIdMismatch => "PAGE_ID_MISMATCH",
            Self::DraftReadOnlyFieldChanged => "DRAFT_READ_ONLY_FIELD_CHANGED",
            Self::DraftInvalidMarkdown => "DRAFT_INVALID_MARKDOWN",
            Self::DraftAlreadyApplied => "DRAFT_ALREADY_APPLIED",
            Self::DraftConflict => "DRAFT_CONFLICT",
            Self::DraftAmbiguousEdit => "DRAFT_AMBIGUOUS_EDIT",
            Self::DraftEditLimit => "DRAFT_EDIT_LIMIT",
            Self::SkillBundleUnavailable => "SKILL_BUNDLE_UNAVAILABLE",
            Self::SkillBundleInvalid => "SKILL_BUNDLE_INVALID",
            Self::SkillTargetConflict => "SKILL_TARGET_CONFLICT",
            Self::SkillTargetRaced => "SKILL_TARGET_RACED",
            Self::SkillAgentUnsupported => "SKILL_AGENT_UNSUPPORTED",
            Self::OpenFailed => "OPEN_FAILED",
            Self::InvalidInput => "INVALID_INPUT",
            Self::Internal => "CLI_INTERNAL",
        }
    }
}

#[derive(Clone, Debug, Eq, Error, PartialEq)]
#[error("{message}")]
pub struct CliError {
    pub code: CliErrorCode,
    pub message: String,
    pub line: Option<usize>,
    pub column: Option<usize>,
    pub hunk: Option<usize>,
    pub path: Option<String>,
    pub details: Option<Box<serde_json::Value>>,
    pub core_recovery: Option<Box<(bool, nodex_core_contracts::CoreErrorRecovery)>>,
}

impl CliError {
    pub fn new(code: CliErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            line: None,
            column: None,
            hunk: None,
            path: None,
            details: None,
            core_recovery: None,
        }
    }

    pub fn with_recovery(
        mut self,
        retryable: bool,
        recovery: nodex_core_contracts::CoreErrorRecovery,
    ) -> Self {
        self.core_recovery = Some(Box::new((retryable, recovery)));
        self
    }

    pub fn with_details(mut self, details: serde_json::Value) -> Self {
        self.details = Some(Box::new(details));
        self
    }

    pub fn at_line(mut self, line: usize) -> Self {
        self.line = Some(line);
        self
    }

    pub fn in_hunk(mut self, hunk: usize) -> Self {
        self.hunk = Some(hunk);
        self
    }

    pub fn at_column(mut self, column: usize) -> Self {
        self.column = Some(column);
        self
    }

    pub fn at_path(mut self, path: impl Into<String>) -> Self {
        self.path = Some(path.into());
        self
    }
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct ErrorEnvelope<'a> {
    pub version: u32,
    pub ok: bool,
    pub error: ErrorBody<'a>,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct ErrorBody<'a> {
    /// IDEMPOTENCY_KEY_REUSED: use a new key for a new intent.
    /// IDEMPOTENCY_WINDOW_EXPIRED: Core no longer knows the outcome; re-read state before issuing a fresh call with a new key or no key.
    pub code: &'static str,
    pub message: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hunk: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<&'a serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retryable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery: Option<&'a nodex_core_contracts::CoreErrorRecovery>,
}

impl<'a> ErrorEnvelope<'a> {
    pub fn new(error: &'a CliError) -> Self {
        Self {
            version: 1,
            ok: false,
            error: ErrorBody {
                code: error.code.as_str(),
                message: &error.message,
                line: error.line,
                column: error.column,
                hunk: error.hunk,
                path: error.path.as_deref(),
                details: error.details.as_deref(),
                retryable: error
                    .core_recovery
                    .as_deref()
                    .map(|(retryable, _)| *retryable),
                recovery: error.core_recovery.as_deref().map(|(_, recovery)| recovery),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn core_retry_window_refusal_keeps_its_code_and_recovery() {
        use nodex_core_contracts::{CoreError, CoreErrorCode, CoreErrorRecovery};
        use nodex_core_protocol::client::ClientError;

        let error = crate::runtime::map_client_error(ClientError::Http {
            status: 409,
            message: "Retry window expired".into(),
            core_error: Some(Box::new(CoreError {
                code: CoreErrorCode::IdempotencyWindowExpired,
                message: "Re-read state before issuing a fresh call".into(),
                retryable: false,
                recovery: CoreErrorRecovery::ReconcileExpiredOperation,
            })),
        });
        let envelope = serde_json::to_value(ErrorEnvelope::new(&error)).unwrap();
        assert_eq!(envelope["error"]["code"], "IDEMPOTENCY_WINDOW_EXPIRED");
        assert_eq!(envelope["error"]["retryable"], false);
        assert_eq!(
            envelope["error"]["recovery"]["kind"],
            "reconcile_expired_operation"
        );
    }

    #[test]
    fn core_admission_refusal_preserves_retry_guidance() {
        use nodex_core_contracts::{CoreError, CoreErrorCode, CoreErrorRecovery};
        use nodex_core_protocol::client::ClientError;

        let message = "Core interactive request admission is full";
        let error = crate::runtime::map_client_error(ClientError::Http {
            status: 429,
            message: message.into(),
            core_error: Some(Box::new(CoreError {
                code: CoreErrorCode::Overloaded,
                message: message.into(),
                retryable: true,
                recovery: CoreErrorRecovery::RetryAdmission { milliseconds: 100 },
            })),
        });
        let envelope = serde_json::to_value(ErrorEnvelope::new(&error)).unwrap();
        assert_eq!(envelope["error"]["code"], "CORE_UNAVAILABLE");
        assert_eq!(envelope["error"]["message"], message);
        assert_eq!(envelope["error"]["retryable"], true);
        assert_eq!(
            envelope["error"]["recovery"],
            serde_json::json!({
                "kind": "retry_admission",
                "milliseconds": 100,
            })
        );
    }

    #[test]
    fn structured_errors_use_stable_codes_and_evidence() {
        let error = CliError::new(CliErrorCode::PatchSyntax, "expected hunk")
            .at_line(4)
            .in_hunk(2)
            .with_details(serde_json::json!({"expected": "hunk"}));
        let value = serde_json::to_value(ErrorEnvelope::new(&error)).expect("error JSON");

        assert_eq!(value["version"], 1);
        assert_eq!(value["ok"], false);
        assert_eq!(value["error"]["code"], "PATCH_SYNTAX");
        assert_eq!(value["error"]["line"], 4);
        assert_eq!(value["error"]["hunk"], 2);
        assert_eq!(
            value["error"]["details"],
            serde_json::json!({"expected": "hunk"})
        );
    }
}
