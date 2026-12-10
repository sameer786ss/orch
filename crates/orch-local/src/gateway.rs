use std::sync::Arc;
use std::time::{Duration, Instant};

use arc_swap::ArcSwapOption;
use async_trait::async_trait;
use orch_core::error::{AppError, AppResult};
use orch_core::llm::{
    build_client_with_middleware, build_gemini_client_with_middleware, ChatClient,
};
use orch_core::models::ModelInfo;
use orch_core::tools::{ConnectorArgs, WebSearchArgs};
use orch_core::traits::LlmProvider;
use rig::operation::Completion;
use rig::DynModel;
use secrecy::{ExposeSecret, SecretString};
use serde::Serialize;
use serde_json::Value;
use tokio::sync::RwLock;

pub type TokenHandle = Arc<ArcSwapOption<SecretString>>;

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
struct ConnectorGatewayRequest<'a> {
    #[serde(flatten)]
    args: &'a ConnectorArgs,
    platform: &'a str,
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
            .await
            .map_err(|e| {
                AppError::bad_gateway(format!(
                    "Failed to fetch model catalog from gateway: {e}"
                ))
            })?;

        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(AppError::Gateway {
                status: status.as_u16(),
                body: if body.is_empty() {
                    format!("Gateway /models request failed with status {status}")
                } else {
                    body
                },
            });
        }

        let models = resp.json::<Vec<ModelInfo>>().await.map_err(|e| {
            AppError::bad_gateway(format!(
                "Invalid model catalog response from gateway: {e}"
            ))
        })?;
        let found = models.iter().find(|m| m.id == model_id).cloned();
        *self.models_cache.write().await = Some((Instant::now(), models));
        found.ok_or_else(|| AppError::bad_request(format!("Unsupported model: {model_id}")))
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
        Ok(build_gemini_client_with_middleware(
            format!("{}/utility", self.gateway_url),
            AuthMiddleware::new(self.token.clone()),
        )
        .completion(orch_core::config::UTILITY_MODEL)
        .into())
    }

    async fn web_search(&self, args: WebSearchArgs) -> AppResult<Value> {
        let tok = require_token(&self.token)?;
        let resp = self
            .http
            .post(format!("{}/tools/search", self.gateway_url))
            .bearer_auth(&tok)
            .timeout(Duration::from_secs(30))
            .json(&args)
            .send()
            .await
            .map_err(|e| AppError::Connector(format!("Web search request failed: {e}")))?;
        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(AppError::Connector(format!(
                "Web search request failed ({status}): {body}"
            )));
        }
        resp.json()
            .await
            .map_err(|e| AppError::Connector(format!("Invalid web search response: {e}")))
    }

    async fn connector(&self, args: ConnectorArgs, platform: Option<&str>) -> AppResult<Value> {
        let tok = require_token(&self.token)?;
        let resp = self
            .http
            .post(format!("{}/tools/connector", self.gateway_url))
            .bearer_auth(&tok)
            .timeout(Duration::from_secs(60))
            .json(&ConnectorGatewayRequest {
                args: &args,
                platform: platform.unwrap_or("desktop"),
            })
            .send()
            .await
            .map_err(|e| AppError::Connector(format!("Connector request failed: {e}")))?;
        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(AppError::Connector(format!(
                "Connector request failed ({status}): {body}"
            )));
        }
        resp.json()
            .await
            .map_err(|e| AppError::Connector(format!("Invalid connector response: {e}")))
    }
}
