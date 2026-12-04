#[cfg(feature = "ws")]
use std::error::Error as _;

use thiserror::Error;

#[derive(Debug, Error)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Error))]
#[cfg_attr(feature = "uniffi", uniffi(flat_error))]
pub enum ClientError {
    #[error("{message}")]
    Http {
        status: u16,
        code: Option<String>,
        message: String,
    },
    #[error("{0}")]
    Network(String),
    #[error("{0}")]
    Other(String),
}

impl ClientError {
    pub fn status(&self) -> Option<u16> {
        match self {
            Self::Http { status, .. } => Some(*status),
            _ => None,
        }
    }

    pub fn message(&self) -> &str {
        match self {
            Self::Http { message, .. } => message,
            Self::Network(msg) | Self::Other(msg) => msg,
        }
    }

    pub fn network(err: impl std::fmt::Display) -> Self {
        Self::Network(err.to_string())
    }

    #[cfg(feature = "ws")]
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
        Self::Http {
            status,
            code,
            message,
        }
    }

    pub fn other(message: impl Into<String>) -> Self {
        Self::Other(message.into())
    }
}

pub type ClientResult<T> = Result<T, ClientError>;
