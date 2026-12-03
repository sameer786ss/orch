use axum::body::Bytes;
use axum::extract::State;
use axum::http::{header, HeaderMap, HeaderValue, Method};
use axum::response::Response;

use crate::shared::config;
use crate::shared::error::{ApiError, ApiResult};
use crate::state::ServerState;

const SERVICE: &str = "Search service";

pub async fn mcp_proxy(
    State(state): State<ServerState>,
    method: Method,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Response> {
    let auth = HeaderValue::from_str(&format!("Bearer {}", state.config.tavily_api_key))
        .map_err(|_| ApiError::bad_gateway("Invalid Tavily API key header"))?;
    super::proxy_mcp(
        &state.streaming_http,
        SERVICE,
        config::TAVILY_MCP_URL,
        vec![(header::AUTHORIZATION, auth)],
        method,
        &headers,
        body,
    )
    .await
}
