use std::sync::Arc;
use std::time::Duration;

use arc_swap::ArcSwapOption;
use async_trait::async_trait;
use orch_engine::connector_tools::client::{
    AccountWire, ComposioError, ComposioTransport, ConnectorCatalogEntry, ExecuteWire, SessionWire,
};
use orch_engine::error::{AppError, AppResult};
use orch_engine::llm::{build_client_with_middleware, ChatClient};
use orch_engine::traits::{LlmProvider, SummarizerBackend, TavilyRequest, TavilyResponse, WebSearchBackend};
use orch_protocol::models::{
    ConnectorAccountsResponse, ConnectorConnectRequest, RedirectUrlResponse,
    ToolRouterExecuteRequest, ToolRouterSessionRequest,
};
use secrecy::{ExposeSecret, SecretString};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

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

#[derive(Clone)]
pub struct GatewayWebSearch {
    http: reqwest::Client,
    gateway_url: String,
    token: TokenHandle,
}

#[async_trait]
impl WebSearchBackend for GatewayWebSearch {
    async fn tavily(&self, req: &TavilyRequest) -> AppResult<TavilyResponse> {
        post_json(&self.http, &self.gateway_url, &self.token, "/tavily", req, Duration::from_secs(30)).await
    }
}

#[derive(Clone)]
pub struct GatewaySummarizer {
    http: reqwest::Client,
    gateway_url: String,
    token: TokenHandle,
}

#[async_trait]
impl SummarizerBackend for GatewaySummarizer {
    async fn summarize(&self, system: &str, prompt: &str, max_tokens: u64) -> AppResult<String> {
        #[derive(Deserialize)]
        struct Resp {
            text: String,
        }
        let resp: Resp = post_json(
            &self.http,
            &self.gateway_url,
            &self.token,
            "/summarize",
            &json!({ "system": system, "prompt": prompt, "maxTokens": max_tokens }),
            Duration::from_secs(60),
        )
        .await?;
        Ok(resp.text)
    }
}

#[derive(Clone)]
pub struct GatewayComposioTransport {
    http: reqwest::Client,
    gateway_url: String,
    token: TokenHandle,
}

impl GatewayComposioTransport {
    pub fn new(gateway_url: String, token: TokenHandle) -> Self {
        Self {
            http: orch_engine::util::http_client(),
            gateway_url: gateway_url.trim_end_matches('/').to_string(),
            token,
        }
    }

    async fn send<T: DeserializeOwned>(&self, req: reqwest::RequestBuilder) -> Result<T, ComposioError> {
        let tok = self
            .token
            .load_full()
            .map(|t| t.expose_secret().to_string())
            .filter(|t| !t.is_empty())
            .ok_or(ComposioError::NoToken)?;
        let resp = req
            .bearer_auth(tok)
            .timeout(Duration::from_secs(60))
            .send()
            .await
            .map_err(|e| ComposioError::Transport(e.to_string()))?;
        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|e| ComposioError::Transport(e.to_string()))?;
        if !status.is_success() {
            let message = serde_json::from_str::<Value>(&body)
                .ok()
                .and_then(|v| v.get("error").and_then(Value::as_str).map(str::to_string))
                .unwrap_or_else(|| body.clone());
            return Err(ComposioError::Rejected {
                status: status.as_u16(),
                code: None,
                message,
            });
        }
        serde_json::from_str(&body).map_err(|e| ComposioError::Malformed(e.to_string()))
    }
}

#[async_trait]
impl ComposioTransport for GatewayComposioTransport {
    async fn catalog(&self) -> Result<Vec<ConnectorCatalogEntry>, ComposioError> {
        self.send(self.http.get(format!("{}/composio/catalog", self.gateway_url)))
            .await
    }

    async fn accounts(&self) -> Result<Vec<AccountWire>, ComposioError> {
        let resp: ConnectorAccountsResponse = self
            .send(self.http.get(format!("{}/composio/accounts", self.gateway_url)))
            .await?;
        Ok(resp.accounts)
    }

    async fn connect(&self, toolkit: &str) -> Result<String, ComposioError> {
        let resp: RedirectUrlResponse = self
            .send(
                self.http
                    .post(format!("{}/composio/connect", self.gateway_url))
                    .json(&ConnectorConnectRequest {
                        toolkit: toolkit.to_string(),
                        platform: Some("desktop".to_string()),
                    }),
            )
            .await?;
        Ok(resp.redirect_url)
    }

    async fn disconnect(&self, account_id: &str) -> Result<(), ComposioError> {
        let _: Value = self
            .send(
                self.http
                    .delete(format!("{}/composio/accounts/{account_id}", self.gateway_url)),
            )
            .await?;
        Ok(())
    }

    async fn create_session(&self, platform: Option<&str>) -> Result<SessionWire, ComposioError> {
        self.send(
            self.http
                .post(format!("{}/composio/session", self.gateway_url))
                .json(&ToolRouterSessionRequest {
                    platform: platform.map(str::to_string),
                }),
        )
        .await
    }

    async fn execute_session_tool(
        &self,
        session_id: &str,
        tool_slug: &str,
        arguments: Value,
    ) -> Result<ExecuteWire, ComposioError> {
        let args_map = match arguments {
            Value::Object(map) => map,
            _ => Map::new(),
        };
        self.send(
            self.http
                .post(format!("{}/composio/session/{session_id}/execute", self.gateway_url))
                .json(&ToolRouterExecuteRequest {
                    tool_slug: tool_slug.to_string(),
                    arguments: args_map,
                }),
        )
        .await
    }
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
            http: orch_engine::util::http_client(),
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

    fn summarizer(&self) -> Arc<dyn SummarizerBackend> {
        Arc::new(GatewaySummarizer {
            http: self.http.clone(),
            gateway_url: self.gateway_url.clone(),
            token: self.token.clone(),
        })
    }

    fn web_search(&self) -> Arc<dyn WebSearchBackend> {
        Arc::new(GatewayWebSearch {
            http: self.http.clone(),
            gateway_url: self.gateway_url.clone(),
            token: self.token.clone(),
        })
    }

    fn composio_transport(&self) -> Option<Arc<dyn ComposioTransport>> {
        Some(Arc::new(GatewayComposioTransport::new(
            self.gateway_url.clone(),
            self.token.clone(),
        )))
    }

    async fn generate_title(&self, prompt: &str) -> AppResult<String> {
        #[derive(Deserialize)]
        struct Resp {
            title: String,
        }
        let resp: Resp = post_json(
            &self.http,
            &self.gateway_url,
            &self.token,
            "/title",
            &json!({ "prompt": prompt }),
            Duration::from_secs(20),
        )
        .await?;
        Ok(resp.title)
    }
}

async fn post_json<B: Serialize + ?Sized, R: DeserializeOwned>(
    http: &reqwest::Client,
    gateway_url: &str,
    token: &TokenHandle,
    path: &str,
    body: &B,
    timeout: Duration,
) -> AppResult<R> {
    let tok = require_token(token)?;
    let resp = http
        .post(format!("{gateway_url}{path}"))
        .bearer_auth(tok)
        .timeout(timeout)
        .json(body)
        .send()
        .await
        .map_err(|e| AppError::other(format!("Gateway request {path} failed: {e}")))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::other(format!("Gateway response {path} failed: {e}")))?;
    if !status.is_success() {
        return Err(AppError::other(format!("Gateway {path} returned {status}: {text}")));
    }
    serde_json::from_str(&text)
        .map_err(|e| AppError::other(format!("Gateway {path} decode error: {e}")))
}
