pub mod auth_handoff;
pub mod composio;
pub mod mcp;
pub mod openai;
pub mod tavily;
pub mod transcribe;
pub mod utility;

use axum::body::{Body, Bytes};
use axum::extract::DefaultBodyLimit;
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method};
use axum::response::Response;
use axum::routing::{any, delete, get, post};
use axum::Router;

use crate::shared::config;
use crate::shared::error::{ApiError, ApiResult};
use crate::state::ServerState;

pub fn public_routes() -> Router<ServerState> {
    Router::new()
        .route("/models", get(openai::list_models))
        .route("/auth/exchange", post(auth_handoff::exchange_handoff))
        .route("/auth/refresh", post(auth_handoff::refresh_token))
        .route("/transcribe/stream", get(transcribe::stream_ws))
}

pub fn protected_routes() -> Router<ServerState> {
    Router::new()
        .route("/auth/handoff", post(auth_handoff::create_handoff))
        .route("/auth/me", get(auth_handoff::get_me))
        .route(
            "/openai/{*path}",
            post(openai::generate).layer(DefaultBodyLimit::max(config::LARGE_BODY_LIMIT_BYTES)),
        )
        .route("/mcp/endpoints", post(mcp::list_endpoints))
        .route("/tavily/mcp", any(tavily::mcp_proxy))
        .route("/transcribe/ticket", post(transcribe::issue_ticket))
        .route(
            "/utility/{*path}",
            post(utility::handle_proxy).layer(DefaultBodyLimit::max(config::LARGE_BODY_LIMIT_BYTES)),
        )
        .route("/composio/catalog", get(composio::catalog))
        .route("/composio/accounts", get(composio::accounts))
        .route("/composio/accounts/{id}", delete(composio::disconnect))
        .route("/composio/connect", post(composio::connect))
        .route("/composio/mcp/{id}", any(composio::mcp_proxy))
}

pub(crate) async fn proxy_mcp(
    client: &reqwest::Client,
    service: &'static str,
    upstream_url: &str,
    extra_headers: Vec<(HeaderName, HeaderValue)>,
    method: Method,
    incoming_headers: &HeaderMap,
    body: Bytes,
) -> ApiResult<Response> {
    if !matches!(method, Method::GET | Method::POST | Method::DELETE) {
        return Err(ApiError::bad_request("Unsupported MCP HTTP method"));
    }
    let mut req = client.request(method, upstream_url);
    for key in [
        header::ACCEPT,
        header::CONTENT_TYPE,
        HeaderName::from_static("mcp-session-id"),
        HeaderName::from_static("last-event-id"),
        HeaderName::from_static("mcp-protocol-version"),
    ] {
        if let Some(val) = incoming_headers.get(&key) {
            req = req.header(key, val.clone());
        }
    }
    for (k, v) in extra_headers {
        req = req.header(k, v);
    }
    if !body.is_empty() {
        req = req.body(body);
    }
    let upstream = req
        .send()
        .await
        .map_err(|err| ApiError::unreachable(service, err))?;

    let mut builder = Response::builder().status(upstream.status());
    for key in [
        header::CONTENT_TYPE,
        header::CACHE_CONTROL,
        HeaderName::from_static("mcp-session-id"),
    ] {
        if let Some(val) = upstream.headers().get(&key) {
            builder = builder.header(key, val.clone());
        }
    }
    Ok(builder
        .body(Body::from_stream(upstream.bytes_stream()))
        .unwrap_or_else(|_| Response::new(Body::empty())))
}

pub(crate) fn jsonrpc_tool_call_name(body: &[u8]) -> Option<String> {
    let val: serde_json::Value = serde_json::from_slice(body).ok()?;
    (val.get("method").and_then(serde_json::Value::as_str) == Some("tools/call"))
        .then(|| {
            val.pointer("/params/name")
                .and_then(serde_json::Value::as_str)
                .map(str::to_string)
        })
        .flatten()
}
