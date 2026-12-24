use thiserror::Error;

use crate::constants::error_codes;
use crate::schemas::ApiErrorDto;

/// Structured domain/HTTP error shared across all Orch crates and hosts.
#[derive(Debug, Clone, Error)]
pub enum OrchError {
    #[error("{0}")]
    BadRequest(String),

    #[error("{message}")]
    Unauthenticated { code: &'static str, message: String },

    #[error("{message}")]
    Forbidden { code: &'static str, message: String },

    #[error("{0}")]
    NotFound(String),

    #[error("{message}")]
    Conflict { code: &'static str, message: String },

    #[error("{0}")]
    PayloadTooLarge(String),

    #[error("{message}")]
    RateLimited { code: &'static str, message: String },

    #[error("{0}")]
    Unavailable(String),

    #[error("{0}")]
    Upstream(String),

    #[error("{0}")]
    Internal(String),
}

impl OrchError {
    #[must_use]
    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::BadRequest(message.into())
    }

    #[must_use]
    pub fn unauthenticated(message: impl Into<String>) -> Self {
        Self::Unauthenticated {
            code: error_codes::UNAUTHENTICATED,
            message: message.into(),
        }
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
        Self::Upstream(message.into())
    }

    #[must_use]
    pub fn internal(message: impl Into<String>) -> Self {
        Self::Internal(message.into())
    }

    /// Rebuilds an error received from another Orch service, preserving its status and code.
    #[must_use]
    pub fn from_remote(status: u16, code: &str, message: String) -> Self {
        let known = error_codes::lookup(code);
        match status {
            400 => Self::BadRequest(message),
            401 => Self::Unauthenticated {
                code: known.unwrap_or(error_codes::UNAUTHENTICATED),
                message,
            },
            403 => Self::Forbidden {
                code: known.unwrap_or(error_codes::FORBIDDEN),
                message,
            },
            404 => Self::NotFound(message),
            409 => Self::Conflict {
                code: known.unwrap_or(error_codes::CONFLICT),
                message,
            },
            413 => Self::PayloadTooLarge(message),
            429 => Self::RateLimited {
                code: known.unwrap_or(error_codes::RATE_LIMITED),
                message,
            },
            503 => Self::Unavailable(message),
            _ => Self::Upstream(message),
        }
    }

    #[must_use]
    pub const fn status(&self) -> u16 {
        match self {
            Self::BadRequest(_) => 400,
            Self::Unauthenticated { .. } => 401,
            Self::Forbidden { .. } => 403,
            Self::NotFound(_) => 404,
            Self::Conflict { .. } => 409,
            Self::PayloadTooLarge(_) => 413,
            Self::RateLimited { .. } => 429,
            Self::Unavailable(_) => 503,
            Self::Upstream(_) => 502,
            Self::Internal(_) => 500,
        }
    }

    #[must_use]
    pub const fn code(&self) -> &'static str {
        match self {
            Self::BadRequest(_) => error_codes::BAD_REQUEST,
            Self::Unauthenticated { code, .. }
            | Self::Forbidden { code, .. }
            | Self::Conflict { code, .. }
            | Self::RateLimited { code, .. } => code,
            Self::NotFound(_) => error_codes::NOT_FOUND,
            Self::PayloadTooLarge(_) => error_codes::PAYLOAD_TOO_LARGE,
            Self::Unavailable(_) => error_codes::UNAVAILABLE,
            Self::Upstream(_) => error_codes::UPSTREAM_ERROR,
            Self::Internal(_) => error_codes::INTERNAL_ERROR,
        }
    }

    /// Server faults worth alerting on. `Unavailable` is an expected, retryable state (draining on deploy).
    #[must_use]
    pub const fn reportable(&self) -> bool {
        matches!(self, Self::Upstream(_) | Self::Internal(_))
    }

    /// Message safe to show to clients; internal details stay in logs.
    #[must_use]
    pub fn public_message(&self) -> String {
        match self {
            Self::Internal(_) => "Internal server error".to_string(),
            other => other.to_string(),
        }
    }

    #[must_use]
    pub fn to_api_error(&self) -> ApiErrorDto {
        ApiErrorDto {
            error: self.public_message(),
            code: self.code().to_string(),
        }
    }
}

#[cfg(feature = "axum")]
impl axum::response::IntoResponse for OrchError {
    /// Reportable errors are attached to the response extensions so the host's
    /// reporting middleware sees the full error, while the client only gets the public message.
    fn into_response(self) -> axum::response::Response {
        let status = axum::http::StatusCode::from_u16(self.status())
            .unwrap_or(axum::http::StatusCode::INTERNAL_SERVER_ERROR);
        let mut resp = (status, axum::Json(self.to_api_error())).into_response();
        if self.reportable() {
            resp.extensions_mut().insert(self);
        }
        resp
    }
}

pub type OrchResult<T> = Result<T, OrchError>;
