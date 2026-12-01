#[cfg(not(target_arch = "wasm32"))]
use std::error::Error as _;

use thiserror::Error;

#[derive(Debug, Error)]
#[error("{message}")]
pub struct ClientError {
    pub status: Option<u16>,
    pub code: Option<String>,
    pub message: String,
}

impl ClientError {
    pub fn network(err: impl std::fmt::Display) -> Self {
        Self { status: None, code: None, message: err.to_string() }
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn request(err: reqwest::Error) -> Self {
        let err = err.without_url();
        let mut message = err.to_string();
        if let Some(mut cause) = err.source() {
            while let Some(next) = cause.source() {
                cause = next;
            }
            message.push_str(" (");
            message.push_str(&cause.to_string());
            message.push(')');
        }
        Self::network(message)
    }

    pub fn http(status: u16, code: Option<String>, message: String) -> Self {
        Self { status: Some(status), code, message }
    }

    pub fn other(message: impl Into<String>) -> Self {
        Self { status: None, code: None, message: message.into() }
    }

    pub fn is_auth(&self) -> bool {
        matches!(self.status, Some(401 | 403))
    }

    pub fn is_conflict(&self) -> bool {
        self.status == Some(409) || self.code.as_deref() == Some("RUN_ACTIVE")
    }
}

pub type ClientResult<T> = Result<T, ClientError>;
