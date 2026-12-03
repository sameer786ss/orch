use axum::extract::rejection::{JsonRejection, PathRejection, QueryRejection};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use crate::error::AppError;
use serde_json::{Map, Value};

#[derive(Debug)]
pub struct OrchdError {
    pub status: StatusCode,
    pub body: Map<String, Value>,
}

impl OrchdError {
    pub fn new(status: StatusCode, message: impl Into<String>) -> Self {
        let mut body = Map::new();
        body.insert("error".to_string(), Value::String(message.into()));
        Self { status, body }
    }

    pub fn with_code(mut self, code: impl Into<String>) -> Self {
        self.body.insert("code".to_string(), Value::String(code.into()));
        self
    }

    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }

    pub fn unauthorized() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "Unauthorized").with_code("INVALID_TOKEN")
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, message)
    }

    pub fn unavailable(message: impl Into<String>) -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, message)
    }

    pub fn payload_too_large(message: impl Into<String>) -> Self {
        Self::new(StatusCode::PAYLOAD_TOO_LARGE, message)
    }
}

impl From<AppError> for OrchdError {
    fn from(err: AppError) -> Self {
        match err {
            AppError::RunConflict => {
                Self::new(StatusCode::CONFLICT, "A run is already active for this session.")
                    .with_code("RUN_ACTIVE")
            }
            AppError::NoToken | AppError::Unauthorized => Self::unauthorized(),
            AppError::BadRequest(m) => Self::bad_request(m),
            AppError::Forbidden(m) => Self::new(StatusCode::FORBIDDEN, m),
            AppError::NotFound(m) => Self::not_found(m),
            AppError::Conflict(m) => Self::new(StatusCode::CONFLICT, m),
            AppError::PayloadTooLarge(m) => Self::payload_too_large(m),
            AppError::Unavailable(m) => Self::unavailable(m),
            AppError::BadGateway(m) => Self::new(StatusCode::BAD_GATEWAY, m),
            AppError::GatewayTimeout(m) => {
                Self::new(StatusCode::GATEWAY_TIMEOUT, m).with_code("UPSTREAM_TIMEOUT")
            }
            AppError::PathEscapesWorkspace(p) => {
                Self::bad_request(format!("Path escapes workspace: {p}"))
            }
            other => {
                tracing::error!(error = %other, "orch-core error");
                Self::new(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error")
            }
        }
    }
}

macro_rules! from_rejection {
    ($($r:ty),*) => {
        $(impl From<$r> for OrchdError {
            fn from(r: $r) -> Self {
                Self::new(r.status(), r.body_text())
            }
        })*
    };
}

from_rejection!(JsonRejection, QueryRejection, PathRejection);

impl IntoResponse for OrchdError {
    fn into_response(self) -> Response {
        (self.status, Json(Value::Object(self.body))).into_response()
    }
}

pub type OrchdResult<T> = Result<T, OrchdError>;
