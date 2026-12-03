use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use arc_swap::ArcSwapOption;
use async_trait::async_trait;
use orch_core::error::{AppError, AppResult};
use orch_core::llm::{build_client_with_middleware, ChatClient};
use orch_core::mcp::McpEndpoint;
use orch_core::traits::LlmProvider;
use rig::operation::Completion;
use rig::DynModel;
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};

pub type TokenHandle = Arc<ArcSwapOption<SecretString>>;

pub fn new_token_handle() -> TokenHandle {
    Arc::new(ArcSwapOption::empty())
}

pub fn set_token(handle: &TokenHandle, token: Option<String>) {
    handle.store(token.filter(|t| !t.is_empty()).map(|t| Arc::new(SecretString::from(t))));
}

pub fn require_token(handle: &TokenHandle) -> AppResult<String> {
    handle
        .load_full()
        .map(|s| s.expose_secret().to_string())
        .filter(|s| !s.is_empty())
        .ok_or(AppError::NoToken)
}

#[derive(Clone, Debug)]
pub struct AuthMiddleware {
    token: TokenHandle,
}

impl AuthMiddleware {
    pub fn new(token: TokenHandle) -> Self {
        Self { token }
    }
}

#[async_trait]
impl reqwest_middleware::Middleware for AuthMiddleware {
    async fn handle(
        &self,
        mut req: reqwest::Request,
        extensions: &mut http::Extensions,
        next: reqwest_middleware::Next<'_>,
    ) -> reqwest_middleware::Result<reqwest::Response> {
        req.headers_mut().remove(reqwest::header::AUTHORIZATION);
        if let Some(tok) = self.token.load_full().filter(|t| !t.expose_secret().is_empty()) {
            if let Ok(val) =
                reqwest::header::HeaderValue::from_str(&format!("Bearer {}", tok.expose_secret()))
            {
                req.headers_mut().insert(reqwest::header::AUTHORIZATION, val);
            }
        }
        next.run(req, extensions).await
    }
}

#[derive(Serialize)]
struct McpEndpointsRequest<'a> {
    platform: &'a str,
}

#[derive(Deserialize)]
struct McpEndpointEntry {
    name: String,
    url: String,
}

#[derive(Clone)]
pub struct GatewayLlmProvider {
    http: reqwest::Client,
    gateway_url: String,
    token: TokenHandle,
}

impl GatewayLlmProvider {
    pub fn new(gateway_url: String, token: TokenHandle) -> Self {
        Self {
            http: orch_core::util::http_client(),
            gateway_url: gateway_url.trim_end_matches('/').to_string(),
            token,
        }
    }

    pub fn gateway_url(&self) -> &str {
        &self.gateway_url
    }

    pub fn token_handle(&self) -> &TokenHandle {
        &self.token
    }
}

#[async_trait]
impl LlmProvider for GatewayLlmProvider {
    fn chat_client(&self) -> AppResult<ChatClient> {
        let _ = require_token(&self.token)?;
        Ok(build_client_with_middleware(
            format!("{}/openai", self.gateway_url),
            AuthMiddleware::new(self.token.clone()),
        ))
    }

    fn summary_model(&self) -> AppResult<DynModel<Completion>> {
        let _ = require_token(&self.token)?;
        Ok(build_client_with_middleware(
            format!("{}/utility", self.gateway_url),
            AuthMiddleware::new(self.token.clone()),
        )
        .chat("utility")
        .into())
    }

    async fn mcp_endpoints(&self, platform: Option<&str>) -> AppResult<Vec<McpEndpoint>> {
        let tok = require_token(&self.token)?;
        let resp = self
            .http
            .post(format!("{}/mcp/endpoints", self.gateway_url))
            .bearer_auth(&tok)
            .timeout(Duration::from_secs(30))
            .json(&McpEndpointsRequest {
                platform: platform.unwrap_or("desktop"),
            })
            .send()
            .await
            .map_err(|e| AppError::Connector(format!("MCP endpoints request failed: {e}")))?;
        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(AppError::Connector(format!(
                "MCP endpoints request failed ({status}): {body}"
            )));
        }
        let entries: Vec<McpEndpointEntry> = resp
            .json()
            .await
            .map_err(|e| AppError::Connector(format!("Invalid MCP endpoints response: {e}")))?;
        Ok(entries
            .into_iter()
            .map(|entry| {
                let is_gateway = entry.url.starts_with('/');
                McpEndpoint {
                    name: entry.name,
                    url: if is_gateway {
                        format!("{}{}", self.gateway_url, entry.url)
                    } else {
                        entry.url
                    },
                    auth_header: is_gateway.then(|| format!("Bearer {tok}")),
                    custom_headers: HashMap::new(),
                }
            })
            .collect())
    }
}
