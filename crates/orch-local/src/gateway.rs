use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use arc_swap::ArcSwapOption;
use async_trait::async_trait;
use orch_core::error::{AppError, AppResult};
use orch_core::llm::{build_client_with_middleware, ChatClient};
use orch_core::mcp::McpEndpoint;
use orch_core::models::{resolve_static_model, ModelInfo};
use orch_core::traits::LlmProvider;
use rig::operation::Completion;
use rig::DynModel;
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};
use tokio::sync::RwLock;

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

const MODELS_CACHE_TTL: Duration = Duration::from_secs(60);

#[derive(Clone)]
pub struct GatewayLlmProvider {
    http: reqwest::Client,
    gateway_url: String,
    token: TokenHandle,
    models_cache: Arc<RwLock<Option<(Instant, Vec<ModelInfo>)>>>,
}

impl GatewayLlmProvider {
    pub fn new(gateway_url: String, token: TokenHandle) -> Self {
        Self {
            http: orch_core::util::http_client(),
            gateway_url: gateway_url.trim_end_matches('/').to_string(),
            token,
            models_cache: Arc::new(RwLock::new(None)),
        }
    }

    pub fn gateway_url(&self) -> &str {
        &self.gateway_url
    }

    pub fn token_handle(&self) -> &TokenHandle {
        &self.token
    }

    pub async fn resolve_model(&self, model_id: &str) -> AppResult<ModelInfo> {
        {
            let guard = self.models_cache.read().await;
            if let Some((fetched_at, models)) = guard.as_ref()
                && fetched_at.elapsed() < MODELS_CACHE_TTL
                && let Some(model) = models.iter().find(|m| m.id == model_id)
            {
                return Ok(model.clone());
            }
        }

        let resp = self
            .http
            .get(format!("{}/models", self.gateway_url))
            .timeout(Duration::from_secs(10))
            .send()
            .await;

        if let Ok(resp) = resp
            && resp.status().is_success()
            && let Ok(models) = resp.json::<Vec<ModelInfo>>().await
        {
            let found = models.iter().find(|m| m.id == model_id).cloned();
            *self.models_cache.write().await = Some((Instant::now(), models));
            return found.ok_or_else(|| {
                AppError::bad_request(format!("Unsupported model: {model_id}"))
            });
        }

        if let Some((_, models)) = self.models_cache.read().await.as_ref()
            && let Some(model) = models.iter().find(|m| m.id == model_id)
        {
            return Ok(model.clone());
        }

        resolve_static_model(model_id)
            .map(orch_core::models::StaticModelInfo::to_model_info)
            .ok_or_else(|| AppError::bad_request(format!("Unsupported model: {model_id}")))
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
                    auth_header: is_gateway.then(|| tok.clone()),
                    custom_headers: HashMap::new(),
                }
            })
            .collect())
    }
}
