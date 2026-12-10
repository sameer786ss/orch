use std::fmt::Display;

use axum::extract::rejection::{JsonRejection, PathRejection, QueryRejection};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use http::{header as http_header, HeaderMap, HeaderValue, StatusCode as HttpStatusCode};
use rig_http::http_client::Error as RigHttpError;
use serde_json::{Map, Value};

#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub body: Map<String, Value>,
}

impl ApiError {
    pub fn new(status: StatusCode, message: impl Into<String>) -> Self {
        let mut body = Map::new();
        body.insert("error".to_string(), Value::String(message.into()));
        Self { status, body }
    }

    pub fn with_code(self, code: impl Into<String>) -> Self {
        self.with_field("code", code.into())
    }

    pub fn with_field(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.body.insert(key.to_string(), value.into());
        self
    }

    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }

    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, message)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, message)
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, message)
    }

    pub fn unauthorized() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "Unauthorized").with_code("INVALID_TOKEN")
    }

    pub fn unavailable(message: impl Into<String>) -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, message)
    }

    pub fn bad_gateway(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_GATEWAY, message)
    }

    pub fn gateway_timeout(message: impl Into<String>) -> Self {
        Self::new(StatusCode::GATEWAY_TIMEOUT, message).with_code("UPSTREAM_TIMEOUT")
    }

    pub fn internal(detail: impl Display) -> Self {
        tracing::error!(%detail, "internal error");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error")
    }

    pub fn unreachable(service: &str, error: reqwest::Error) -> Self {
        let error = error.without_url();
        tracing::warn!(service, %error, "upstream request failed");
        if error.is_timeout() {
            Self::gateway_timeout(format!("{service} did not respond in time"))
        } else {
            Self::bad_gateway(format!("{service} is unreachable"))
        }
    }

    pub fn unreachable_mw(service: &str, error: reqwest_middleware::Error) -> Self {
        match error {
            reqwest_middleware::Error::Reqwest(inner) => Self::unreachable(service, inner),
            reqwest_middleware::Error::Middleware(inner) => {
                tracing::warn!(service, %inner, "upstream request middleware failed");
                Self::bad_gateway(format!("{service} is unreachable"))
            }
        }
    }

    pub fn upstream_failure(service: &str, status: u16, detail: &str) -> Self {
        tracing::warn!(service, status, detail, "upstream returned an error");
        let message = if status == 429 {
            format!("{service} is temporarily rate limited. Please retry.")
        } else {
            format!("{service} returned an error")
        };
        Self::upstream(status, message)
    }

    pub fn upstream(status: u16, message: impl Into<String>) -> Self {
        let mapped = match status {
            429 => StatusCode::TOO_MANY_REQUESTS,
            408 | 504 => StatusCode::GATEWAY_TIMEOUT,
            401 | 403 => StatusCode::BAD_GATEWAY,
            400..=499 => StatusCode::BAD_REQUEST,
            _ => StatusCode::BAD_GATEWAY,
        };
        Self::new(mapped, message)
    }

    pub fn message(&self) -> &str {
        self.body
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Request failed")
    }

    pub fn into_rig_error(self) -> RigHttpError {
        let mut headers = HeaderMap::new();
        headers.insert(
            http_header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        );
        let body = serde_json::to_string(&Value::Object(self.body)).unwrap_or_default();
        let status =
            HttpStatusCode::from_u16(self.status.as_u16()).unwrap_or(HttpStatusCode::BAD_GATEWAY);
        RigHttpError::non_success_with_details(status, headers, body)
    }
}

impl From<String> for ApiError {
    fn from(detail: String) -> Self {
        Self::internal(detail)
    }
}

impl From<orch_core::error::AppError> for ApiError {
    fn from(err: orch_core::error::AppError) -> Self {
        use orch_core::error::AppError;
        match err {
            AppError::Unauthorized | AppError::NoToken | AppError::AuthExpired => {
                Self::unauthorized()
            }
            AppError::Forbidden(msg) => Self::forbidden(msg),
            AppError::BadRequest(msg) | AppError::PathEscapesWorkspace(msg) => {
                Self::bad_request(msg)
            }
            AppError::NotFound(msg) => Self::not_found(msg),
            AppError::RunConflict => Self::conflict(err.to_string()).with_code("RUN_CONFLICT"),
            AppError::Conflict(msg) => Self::conflict(msg),
            AppError::PayloadTooLarge(msg) => Self::new(StatusCode::PAYLOAD_TOO_LARGE, msg),
            AppError::Unavailable(msg) => Self::new(StatusCode::SERVICE_UNAVAILABLE, msg),
            AppError::BadGateway(msg) => Self::new(StatusCode::BAD_GATEWAY, msg),
            AppError::GatewayTimeout(msg) => Self::new(StatusCode::GATEWAY_TIMEOUT, msg),
            AppError::Gateway { status, body } => {
                let code = StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY);
                Self::new(code, body)
            }
            other => Self::internal(other),
        }
    }
}

macro_rules! from_rejection {
    ($($rejection:ty),*) => {
        $(
            impl From<$rejection> for ApiError {
                fn from(rejection: $rejection) -> Self {
                    Self::new(rejection.status(), rejection.body_text())
                }
            }
        )*
    };
}

from_rejection!(JsonRejection, QueryRejection, PathRejection);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(Value::Object(self.body))).into_response()
    }
}

pub type ApiResult<T> = Result<T, ApiError>;
