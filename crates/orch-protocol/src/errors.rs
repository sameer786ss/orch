use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::Value;
use thiserror::Error;

use crate::constants::error_codes;
use crate::schemas::ApiErrorDto;

/// Structured domain/HTTP error shared across all Orch crates and hosts.
#[derive(Debug, Error)]
pub enum OrchError {
    #[error("{message}")]
    BadRequest {
        message: String,
        details: Option<Value>,
    },

    #[error("{0}")]
    Unauthenticated(String),

    #[error("{message}")]
    Forbidden {
        code: &'static str,
        message: String,
    },

    #[error("{0}")]
    NotFound(String),

    #[error("{message}")]
    Conflict {
        code: &'static str,
        message: String,
    },

    #[error("{0}")]
    PayloadTooLarge(String),

    #[error("{message}")]
    RateLimited {
        code: &'static str,
        message: String,
    },

    #[error("{0}")]
    Unavailable(String),

    #[error("{message}")]
    Upstream {
        message: String,
        details: Option<Value>,
    },

    #[error("{message}")]
    Internal {
        message: String,
        details: Option<Value>,
    },
}

impl OrchError {
    #[must_use]
    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::BadRequest {
            message: message.into(),
            details: None,
        }
    }

    #[must_use]
    pub fn bad_request_with_details(message: impl Into<String>, details: Value) -> Self {
        Self::BadRequest {
            message: message.into(),
            details: Some(details),
        }
    }

    #[must_use]
    pub fn unauthenticated(message: impl Into<String>) -> Self {
        Self::Unauthenticated(message.into())
    }

    #[must_use]
    pub fn forbidden(message: impl Into<String>, code: &'static str) -> Self {
        Self::Forbidden {
            code,
            message: message.into(),
        }
    }

    #[must_use]
    pub fn not_found(message: impl Into<String>) -> Self {
        Self::NotFound(message.into())
    }

    #[must_use]
    pub fn conflict(message: impl Into<String>) -> Self {
        Self::Conflict {
            code: error_codes::CONFLICT,
            message: message.into(),
        }
    }

    #[must_use]
    pub fn conflict_with_code(message: impl Into<String>, code: &'static str) -> Self {
        Self::Conflict {
            code,
            message: message.into(),
        }
    }

    #[must_use]
    pub fn payload_too_large(message: impl Into<String>) -> Self {
        Self::PayloadTooLarge(message.into())
    }

    #[must_use]
    pub fn rate_limited(message: impl Into<String>, code: &'static str) -> Self {
        Self::RateLimited {
            code,
            message: message.into(),
        }
    }

    #[must_use]
    pub fn unavailable(message: impl Into<String>) -> Self {
        Self::Unavailable(message.into())
    }

    #[must_use]
    pub fn upstream(message: impl Into<String>) -> Self {
        Self::Upstream {
            message: message.into(),
            details: None,
        }
    }

    #[must_use]
    pub fn upstream_with_details(message: impl Into<String>, details: Value) -> Self {
        Self::Upstream {
            message: message.into(),
            details: Some(details),
        }
    }

    #[must_use]
    pub fn internal(message: impl Into<String>) -> Self {
        Self::Internal {
            message: message.into(),
            details: None,
        }
    }

    #[must_use]
    pub const fn status_code(&self) -> StatusCode {
        match self {
            Self::BadRequest { .. } => StatusCode::BAD_REQUEST,
            Self::Unauthenticated(_) => StatusCode::UNAUTHORIZED,
            Self::Forbidden { .. } => StatusCode::FORBIDDEN,
            Self::NotFound(_) => StatusCode::NOT_FOUND,
            Self::Conflict { .. } => StatusCode::CONFLICT,
            Self::PayloadTooLarge(_) => StatusCode::PAYLOAD_TOO_LARGE,
            Self::RateLimited { .. } => StatusCode::TOO_MANY_REQUESTS,
            Self::Unavailable(_) => StatusCode::SERVICE_UNAVAILABLE,
            Self::Upstream { .. } => StatusCode::BAD_GATEWAY,
            Self::Internal { .. } => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    #[must_use]
    pub const fn code(&self) -> &'static str {
        match self {
            Self::BadRequest { .. } => error_codes::BAD_REQUEST,
            Self::Unauthenticated(_) => error_codes::UNAUTHENTICATED,
            Self::Forbidden { code, .. }
            | Self::Conflict { code, .. }
            | Self::RateLimited { code, .. } => code,
            Self::NotFound(_) => error_codes::NOT_FOUND,
            Self::PayloadTooLarge(_) => error_codes::PAYLOAD_TOO_LARGE,
            Self::Unavailable(_) => error_codes::UNAVAILABLE,
            Self::Upstream { .. } => error_codes::UPSTREAM_ERROR,
            Self::Internal { .. } => error_codes::INTERNAL_ERROR,
        }
    }

    #[must_use]
    pub const fn details(&self) -> Option<&Value> {
        match self {
            Self::BadRequest { details, .. }
            | Self::Upstream { details, .. }
            | Self::Internal { details, .. } => details.as_ref(),
            _ => None,
        }
    }

    /// Server faults worth alerting on. `Unavailable` is an expected, retryable state (draining on deploy).
    #[must_use]
    pub fn reportable(&self) -> bool {
        self.status_code().as_u16() >= 500 && !matches!(self, Self::Unavailable(_))
    }

    #[must_use]
    pub fn to_api_error(&self) -> ApiErrorDto {
        ApiErrorDto {
            error: self.to_string(),
            code: self.code().to_string(),
            details: self.details().cloned(),
        }
    }
}

impl IntoResponse for OrchError {
    fn into_response(self) -> Response {
        let status = self.status_code();
        let body = self.to_api_error();
        (status, Json(body)).into_response()
    }
}

pub type OrchResult<T> = Result<T, OrchError>;
