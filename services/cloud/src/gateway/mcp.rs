use std::collections::HashMap;

use axum::extract::State;
use axum::http::{HeaderName, HeaderValue};
use axum::{Extension, Json};
use orch_core::error::{AppError, AppResult};
use orch_core::mcp::McpEndpoint;
use serde::{Deserialize, Serialize};

use crate::gateway::composio;
use crate::shared::auth::VerifiedUser;
use crate::shared::config;
use crate::shared::error::ApiResult;
use crate::state::ServerState;

#[derive(Deserialize)]
pub struct McpEndpointsRequest {
    #[serde(default)]
    pub platform: Option<String>,
}

#[derive(Serialize)]
pub struct McpEndpointDto {
    pub name: String,
    pub url: String,
}

pub async fn list_endpoints(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    Json(req): Json<McpEndpointsRequest>,
) -> ApiResult<Json<Vec<McpEndpointDto>>> {
    let mut endpoints = Vec::new();
    let (session_id, url, headers) =
        composio::create_mcp_session_raw(&state, &user.id, req.platform.as_deref()).await?;
    state
        .composio_mcp_sessions
        .insert(
            session_id.clone(),
            composio::CachedMcpSession {
                user_id: user.id.clone(),
                url,
                headers,
            },
        )
        .await;
    endpoints.push(McpEndpointDto {
        name: "composio".to_string(),
        url: format!("/composio/mcp/{session_id}"),
    });
    if !state.config.tavily_api_key.is_empty() {
        endpoints.push(McpEndpointDto {
            name: "tavily".to_string(),
            url: "/tavily/mcp".to_string(),
        });
    }
    Ok(Json(endpoints))
}

pub(crate) async fn resolve_direct_mcp_endpoints(
    state: &ServerState,
    user_id: &str,
    platform: Option<&str>,
) -> AppResult<Vec<McpEndpoint>> {
    let mut endpoints = Vec::new();
    let (_, composio_url, raw_headers) =
        composio::create_mcp_session_raw(state, user_id, platform.or(Some("web")))
            .await
            .map_err(|e| AppError::Connector(e.message().to_string()))?;
    let mut composio_headers = HashMap::with_capacity(raw_headers.len());
    for (k, v) in raw_headers {
        let name = HeaderName::from_bytes(k.as_bytes())
            .map_err(|_| AppError::Connector("Invalid Composio header name".to_string()))?;
        let val = HeaderValue::from_str(&v)
            .map_err(|_| AppError::Connector("Invalid Composio header value".to_string()))?;
        composio_headers.insert(name, val);
    }
    endpoints.push(McpEndpoint {
        name: "composio".to_string(),
        url: composio_url,
        auth_header: None,
        custom_headers: composio_headers,
    });
    if !state.config.tavily_api_key.is_empty() {
        endpoints.push(McpEndpoint {
            name: "tavily".to_string(),
            url: config::TAVILY_MCP_URL.to_string(),
            auth_header: Some(format!("Bearer {}", state.config.tavily_api_key)),
            custom_headers: HashMap::new(),
        });
    }
    Ok(endpoints)
}
