use serde::{Deserialize, Serialize};

/// Why a source could not be read as a whole. Problems with single notes or files are
/// [`crate::Notice`]s instead, so one bad file never stops an import.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportErrorCode {
    /// The chosen path does not exist or is not a folder or file Nodex can read.
    NotFound,
    /// The path exists but holds nothing Nodex knows how to import.
    Unsupported,
    /// Reading the source failed part-way, such as a damaged archive.
    Unreadable,
    /// The source is larger than one import allows.
    TooLarge,
    /// The person's choices name something the source does not have.
    InvalidOptions,
    /// A reader produced a plan that breaks its own rules; always a defect.
    InvalidPlan,
}

#[derive(Clone, Debug, Eq, PartialEq, thiserror::Error)]
#[error("{message}")]
pub struct ImportError {
    pub code: ImportErrorCode,
    pub message: String,
}

impl ImportError {
    pub fn new(code: ImportErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(ImportErrorCode::NotFound, message)
    }

    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new(ImportErrorCode::Unsupported, message)
    }

    pub fn unreadable(message: impl Into<String>) -> Self {
        Self::new(ImportErrorCode::Unreadable, message)
    }

    pub fn too_large(message: impl Into<String>) -> Self {
        Self::new(ImportErrorCode::TooLarge, message)
    }

    pub fn invalid_options(message: impl Into<String>) -> Self {
        Self::new(ImportErrorCode::InvalidOptions, message)
    }

    pub fn invalid_plan(message: impl Into<String>) -> Self {
        Self::new(ImportErrorCode::InvalidPlan, message)
    }
}
