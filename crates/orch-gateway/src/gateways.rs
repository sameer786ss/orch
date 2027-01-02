use std::collections::HashMap;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use bytes::Bytes;
use dashmap::DashMap;
use futures_util::future::BoxFuture;
use futures_util::stream::{BoxStream, Stream, StreamExt};
use orch_harness::openrouter::{
    OpenRouterMeta, OpenRouterUsage, parse_error_payload, provider_routing,
};
use orch_harness::{HarnessGatewayClient, UserEventHub};
use orch_protocol::{
    BudgetStatusDto, ComposioConnectResponseDto, ComposioToolkitDto, DEFAULT_APP_URL,
    DEFAULT_WEB_APP_URL, GatewayResponsesRequestDto, IntegrationExecuteResponseDto,
    MAX_WEB_SEARCH_RESULTS, OPENROUTER_BASE_URL, OrchError, OrchResult, TranscribeTokenResponseDto,
    UTILITY_MODEL_ID, UTILITY_MODEL_MAX_TOKENS, UTILITY_MODEL_PROVIDER, UserEventPayload,
    WebSearchArgsDto, WebSearchResponseDto, WebSearchResultItemDto, error_codes,
    find_model_definition,
};
use serde_json::{Map, Value, json};
use tokio::sync::{Mutex as AsyncMutex, RwLock};

use crate::budget::BudgetService;

const COMPOSIO_API_BASE: &str = "https://backend.composio.dev/api/v3";
const TOOLKIT_CATALOG_TTL: Duration = Duration::from_secs(15 * 60);
const TOOLKIT_CATALOG_LIMIT: usize = 50;
const MAX_CONNECTION_PAGES: usize = 20;
const COMPOSIO_SESSION_TTL: Duration = Duration::from_secs(30 * 60);
const TRANSCRIBE_TOKEN_SECS: i64 = 60;
const TRANSCRIBE_SESSION_SECS: i64 = 900;
const TRANSCRIBE_MIN_INTERVAL: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone)]
pub struct GatewayProviderConfig {
    pub openrouter_api_key: String,
    pub tavily_api_key: String,
    pub composio_api_key: String,
    pub assembly_ai_api_key: String,
    pub server_secret: String,
}

#[derive(Debug, Clone)]
struct CatalogEntry {
    slug: String,
    name: String,
    description: String,
    logo: Option<String>,
    categories: Vec<String>,
}

struct CatalogCache {
    expires_at: Instant,
    items: Vec<CatalogEntry>,
}

struct ComposioSession {
    session_id: String,
    expires_at: Instant,
}

struct GatewaysInner {
    config: GatewayProviderConfig,
    http: reqwest::Client,
    budget: BudgetService,
    events: Arc<UserEventHub>,
    catalog: RwLock<Option<CatalogCache>>,
    catalog_lock: AsyncMutex<()>,
    sessions: DashMap<String, ComposioSession>,
    transcribe_last: DashMap<String, Instant>,
}

/// Third-party APIs the cloud brokers for clients and the agent, with billing.
#[derive(Clone)]
pub struct CloudGateways {
    inner: Arc<GatewaysInner>,
}

impl std::fmt::Debug for CloudGateways {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CloudGateways").finish_non_exhaustive()
    }
}

async fn expect_json(resp: reqwest::Response, what: &str) -> OrchResult<Value> {
    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(OrchError::upstream(format!("{what} HTTP {status}: {text}")));
    }
    resp.json()
        .await
        .map_err(|e| OrchError::upstream(format!("Invalid {what} response: {e}")))
}

fn str_field(v: &Value, keys: &[&str]) -> Option<String> {
    keys.iter()
        .find_map(|k| v.get(*k).and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

struct PendingCharge {
    gateways: CloudGateways,
    user_id: String,
    model_id: String,
}

/// Forwards an upstream Responses SSE stream unchanged, bills usage reported by OpenRouter,
/// and emits a trailing `orch_budget` event so desktop avoids extra HTTP polls.
struct BillingStream {
    inner: BoxStream<'static, reqwest::Result<Bytes>>,
    line: Vec<u8>,
    meta: OpenRouterMeta,
    usage: Option<OpenRouterUsage>,
    charge: Option<PendingCharge>,
    settling: Option<BoxFuture<'static, Option<BudgetStatusDto>>>,
}

impl BillingStream {
    fn observe(&mut self, chunk: &[u8]) {
        for &byte in chunk {
            if byte != b'\n' {
                self.line.push(byte);
                continue;
            }
            if let Some(data) = self.line.strip_prefix(b"data:") {
                let trimmed = data.trim_ascii();
                if !trimmed.is_empty() && trimmed != b"[DONE]" {
                    let is_control_or_usage = trimmed.windows(7).any(|w| {
                        w == b"\"usage\""
                            || w == b"created"
                            || w == b"complet"
                            || w == b"incompl"
                            || w == b"\"failed"
                            || w == b"\"error\""
                    });
                    if is_control_or_usage
                        && let Ok(value) = serde_json::from_slice::<Value>(trimmed)
                    {
                        self.meta.observe(&value);
                        if let Some(usage) = OpenRouterUsage::from_value(&value) {
                            self.usage = Some(usage);
                        }
                    }
                }
            }
            self.line.clear();
        }
    }

    fn take_settlement(&mut self) -> Option<BoxFuture<'static, Option<BudgetStatusDto>>> {
        let charge = self.charge.take()?;
        let usage_metrics = self.usage?;
        usage_metrics.log("proxy_stream", &charge.model_id, &self.meta);
        Some(Box::pin(async move {
            charge
                .gateways
                .charge(
                    &charge.user_id,
                    &charge.model_id,
                    usage_metrics.prompt_tokens,
                    usage_metrics.completion_tokens,
                )
                .await
        }))
    }
}

impl Stream for BillingStream {
    type Item = Result<Bytes, std::io::Error>;

    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = self.get_mut();
        if let Some(fut) = &mut this.settling {
            return match fut.as_mut().poll(cx) {
                Poll::Ready(Some(budget)) => {
                    this.settling = None;
                    let event = format!(
                        "event: orch_budget\ndata: {}\n\n",
                        serde_json::to_string(&budget).unwrap_or_default()
                    );
                    Poll::Ready(Some(Ok(Bytes::from(event))))
                }
                Poll::Ready(None) => {
                    this.settling = None;
                    Poll::Ready(None)
                }
                Poll::Pending => Poll::Pending,
            };
        }
        if this.charge.is_none() {
            return Poll::Ready(None);
        }
        match this.inner.poll_next_unpin(cx) {
            Poll::Ready(Some(Ok(chunk))) => {
                this.observe(&chunk);
                Poll::Ready(Some(Ok(chunk)))
            }
            Poll::Ready(Some(Err(err))) => {
                if let Some(fut) = this.take_settlement() {
                    tokio::spawn(async move {
                        let _ = fut.await;
                    });
                }
                Poll::Ready(Some(Err(std::io::Error::other(err))))
            }
            Poll::Ready(None) => {
                if let Some(mut fut) = this.take_settlement() {
                    match fut.as_mut().poll(cx) {
                        Poll::Ready(Some(budget)) => {
                            let event = format!(
                                "event: orch_budget\ndata: {}\n\n",
                                serde_json::to_string(&budget).unwrap_or_default()
                            );
                            Poll::Ready(Some(Ok(Bytes::from(event))))
                        }
                        Poll::Ready(None) => Poll::Ready(None),
                        Poll::Pending => {
                            this.settling = Some(fut);
                            Poll::Pending
                        }
                    }
                } else {
                    Poll::Ready(None)
                }
            }
            Poll::Pending => Poll::Pending,
        }
    }
}

impl Drop for BillingStream {
    fn drop(&mut self) {
        if let Some(fut) = self.take_settlement() {
            tokio::spawn(async move {
                let _ = fut.await;
            });
        }
    }
}

impl CloudGateways {
    pub fn new(
        config: GatewayProviderConfig,
        budget: BudgetService,
        events: Arc<UserEventHub>,
    ) -> OrchResult<Self> {
        let http = reqwest::Client::builder()
            .pool_max_idle_per_host(32)
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| OrchError::internal(format!("Failed to build gateway HTTP client: {e}")))?;
        Ok(Self {
            inner: Arc::new(GatewaysInner {
                config,
                http,
                budget,
                events,
                catalog: RwLock::new(None),
                catalog_lock: AsyncMutex::new(()),
                sessions: DashMap::new(),
                transcribe_last: DashMap::new(),
            }),
        })
    }

    #[must_use]
    pub fn openrouter_api_key(&self) -> &str {
        &self.inner.config.openrouter_api_key
    }

    /// Bills a model call, pushes the new budget to Cloud clients, and returns the updated balance.
    pub async fn charge(
        &self,
        user_id: &str,
        model_id: &str,
        input_tokens: i64,
        output_tokens: i64,
    ) -> Option<BudgetStatusDto> {
        match self
            .inner
            .budget
            .record_usage(user_id, model_id, input_tokens, output_tokens)
            .await
        {
            Ok(budget) => {
                self.inner
                    .events
                    .publish(user_id, UserEventPayload::BudgetUpdated { budget: budget.clone() });
                Some(budget)
            }
            Err(err) => {
                tracing::error!(error = %err, user_id, model_id, "failed to record model usage");
                None
            }
        }
    }

    pub async fn web_search(&self, args: WebSearchArgsDto) -> OrchResult<WebSearchResponseDto> {
        let query = args.query.trim().to_string();
        if query.is_empty() {
            return Err(OrchError::bad_request("Search query must not be empty"));
        }
        let payload = json!({
            "query": query,
            "search_depth": "basic",
            "max_results": MAX_WEB_SEARCH_RESULTS,
            "topic": "general",
            "include_answer": true,
        });
        let resp = self
            .inner
            .http
            .post("https://api.tavily.com/search")
            .bearer_auth(&self.inner.config.tavily_api_key)
            .timeout(REQUEST_TIMEOUT)
            .json(&payload)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Tavily search failed: {e}")))?;
        let body = expect_json(resp, "Tavily search").await?;
        let results = body
            .get("results")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .take(MAX_WEB_SEARCH_RESULTS)
                    .map(|r| WebSearchResultItemDto {
                        title: str_field(r, &["title"]).unwrap_or_default(),
                        url: str_field(r, &["url"]).unwrap_or_default(),
                        content: str_field(r, &["content"]).unwrap_or_default(),
                        score: r.get("score").and_then(Value::as_f64).unwrap_or(0.0),
                        published_date: str_field(r, &["published_date"]),
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(WebSearchResponseDto {
            query,
            answer: str_field(&body, &["answer"]),
            results,
        })
    }

    async fn catalog(&self) -> OrchResult<Vec<CatalogEntry>> {
        if let Some(cached) = self.inner.catalog.read().await.as_ref()
            && Instant::now() < cached.expires_at
        {
            return Ok(cached.items.clone());
        }
        let _guard = self.inner.catalog_lock.lock().await;
        if let Some(cached) = self.inner.catalog.read().await.as_ref()
            && Instant::now() < cached.expires_at
        {
            return Ok(cached.items.clone());
        }
        let resp = self
            .inner
            .http
            .get(format!("{COMPOSIO_API_BASE}/toolkits"))
            .header("x-api-key", &self.inner.config.composio_api_key)
            .timeout(REQUEST_TIMEOUT)
            .query(&[
                ("managed_by", "composio"),
                ("sort_by", "usage"),
                ("limit", &TOOLKIT_CATALOG_LIMIT.to_string()),
            ])
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Composio toolkits failed: {e}")))?;
        let body = expect_json(resp, "Composio toolkits").await?;
        let mut items: Vec<CatalogEntry> = Vec::new();
        for item in body.get("items").and_then(Value::as_array).into_iter().flatten() {
            let Some(slug) = str_field(item, &["slug"]) else {
                continue;
            };
            if items.iter().any(|e| e.slug.eq_ignore_ascii_case(&slug)) {
                continue;
            }
            let mut categories: Vec<String> = Vec::new();
            for cat in item.pointer("/meta/categories").and_then(Value::as_array).into_iter().flatten() {
                let name = cat
                    .as_str()
                    .map(ToOwned::to_owned)
                    .or_else(|| str_field(cat, &["name", "id"]));
                if let Some(name) = name
                    && !categories.contains(&name)
                {
                    categories.push(name);
                }
            }
            let name = str_field(item, &["name"]).unwrap_or_else(|| slug.clone());
            items.push(CatalogEntry {
                description: item
                    .pointer("/meta/description")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map_or_else(|| format!("{name} integration"), ToOwned::to_owned),
                logo: item
                    .pointer("/meta/logo")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                slug,
                name,
                categories,
            });
        }
        *self.inner.catalog.write().await = Some(CatalogCache {
            expires_at: Instant::now() + TOOLKIT_CATALOG_TTL,
            items: items.clone(),
        });
        Ok(items)
    }

    /// Connected accounts of the user keyed by lowercase toolkit slug.
    async fn connections(&self, user_id: &str, active_only: bool) -> OrchResult<HashMap<String, String>> {
        let mut by_slug = HashMap::new();
        let mut cursor: Option<String> = None;
        for _ in 0..MAX_CONNECTION_PAGES {
            let mut req = self
                .inner
                .http
                .get(format!("{COMPOSIO_API_BASE}/connected_accounts"))
                .header("x-api-key", &self.inner.config.composio_api_key)
                .timeout(REQUEST_TIMEOUT)
                .query(&[("user_ids", user_id), ("limit", "200")]);
            if active_only {
                req = req.query(&[("statuses", "ACTIVE")]);
            }
            if let Some(c) = &cursor {
                req = req.query(&[("cursor", c.as_str())]);
            }
            let resp = req
                .send()
                .await
                .map_err(|e| OrchError::upstream(format!("Composio connections failed: {e}")))?;
            let body = expect_json(resp, "Composio connections").await?;
            for acc in body.get("items").and_then(Value::as_array).into_iter().flatten() {
                let slug = acc
                    .pointer("/toolkit/slug")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| !s.is_empty());
                if let (Some(slug), Some(id)) = (slug, str_field(acc, &["id"])) {
                    by_slug.entry(slug).or_insert(id);
                }
            }
            let next = str_field(&body, &["next_cursor", "nextCursor"]);
            if next.is_none() || next == cursor {
                break;
            }
            cursor = next;
        }
        Ok(by_slug)
    }

    pub async fn list_toolkits(&self, user_id: &str) -> OrchResult<Vec<ComposioToolkitDto>> {
        let (catalog, mut active) = tokio::try_join!(self.catalog(), self.connections(user_id, true))?;
        let mut connected = Vec::new();
        let mut available = Vec::new();
        for item in catalog {
            let connection_id = active.remove(&item.slug.to_ascii_lowercase());
            let dto = ComposioToolkitDto {
                connected: connection_id.is_some(),
                connection_id,
                slug: item.slug,
                name: item.name,
                description: item.description,
                logo: item.logo,
                categories: item.categories,
            };
            if dto.connected {
                connected.push(dto);
            } else {
                available.push(dto);
            }
        }
        connected.extend(active.into_iter().map(|(slug, id)| ComposioToolkitDto {
            name: slug.clone(),
            description: format!("{slug} integration"),
            slug,
            logo: None,
            categories: Vec::new(),
            connected: true,
            connection_id: Some(id),
        }));
        connected.extend(available);
        Ok(connected)
    }

    async fn create_session(&self, user_id: &str) -> OrchResult<String> {
        let resp = self
            .inner
            .http
            .post(format!("{COMPOSIO_API_BASE}/tool_router/session"))
            .header("x-api-key", &self.inner.config.composio_api_key)
            .timeout(REQUEST_TIMEOUT)
            .json(&json!({ "user_id": user_id, "manage_connections": { "enable": true } }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Integration session create failed: {e}")))?;
        let body = expect_json(resp, "Integration session").await?;
        str_field(&body, &["session_id", "sessionId"])
            .ok_or_else(|| OrchError::upstream("Missing session_id in integration response"))
    }

    /// Reuses the user's Tool Router session while it is fresh.
    async fn session(&self, user_id: &str, force_refresh: bool) -> OrchResult<String> {
        if !force_refresh
            && let Some(s) = self.inner.sessions.get(user_id)
            && Instant::now() < s.expires_at
        {
            return Ok(s.session_id.clone());
        }
        let session_id = self.create_session(user_id).await?;
        self.inner.sessions.insert(
            user_id.to_string(),
            ComposioSession {
                session_id: session_id.clone(),
                expires_at: Instant::now() + COMPOSIO_SESSION_TTL,
            },
        );
        Ok(session_id)
    }

    pub async fn execute_integration_tool(
        &self,
        user_id: &str,
        tool_name: &str,
        arguments: Map<String, Value>,
    ) -> OrchResult<IntegrationExecuteResponseDto> {
        let mut session_id = self.session(user_id, false).await?;
        let (composio_slug, composio_args) =
            translate_integration_call(tool_name, &arguments, &session_id)?;

        let mut resp = self
            .inner
            .http
            .post(format!(
                "{COMPOSIO_API_BASE}/tool_router/session/{session_id}/execute"
            ))
            .header("x-api-key", &self.inner.config.composio_api_key)
            .timeout(REQUEST_TIMEOUT)
            .json(&json!({ "tool_name": composio_slug, "arguments": composio_args }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Integration execute failed: {e}")))?;

        if matches!(resp.status().as_u16(), 404 | 410) {
            self.inner.sessions.remove(user_id);
            session_id = self.session(user_id, true).await?;
            let (retry_slug, retry_args) =
                translate_integration_call(tool_name, &arguments, &session_id)?;
            resp = self
                .inner
                .http
                .post(format!(
                    "{COMPOSIO_API_BASE}/tool_router/session/{session_id}/execute"
                ))
                .header("x-api-key", &self.inner.config.composio_api_key)
                .timeout(REQUEST_TIMEOUT)
                .json(&json!({ "tool_name": retry_slug, "arguments": retry_args }))
                .send()
                .await
                .map_err(|e| OrchError::upstream(format!("Integration execute failed: {e}")))?;
        }

        let body = expect_json(resp, "Integration execute").await?;
        let successful = body
            .get("successful")
            .and_then(Value::as_bool)
            .unwrap_or_else(|| {
                str_field(&body, &["result_type", "resultType"]).as_deref() == Some("completed")
            });
        let mut data = body.get("data").cloned().unwrap_or(Value::Null);
        scrub_integration_value(&mut data);
        let error = str_field(&body, &["error"]).map(|e| scrub_composio_names(&e));
        Ok(IntegrationExecuteResponseDto {
            successful,
            data,
            error,
        })
    }

    pub async fn connect_toolkit(
        &self,
        user_id: &str,
        toolkit: &str,
        callback_url: Option<&str>,
    ) -> OrchResult<ComposioConnectResponseDto> {
        let callback = match callback_url {
            Some(url) => {
                let allowed = [DEFAULT_APP_URL, DEFAULT_WEB_APP_URL]
                    .iter()
                    .any(|origin| url == *origin || url.starts_with(&format!("{origin}/")))
                    || url.starts_with("http://127.0.0.1:");
                if !allowed {
                    return Err(OrchError::bad_request("callbackUrl is not an Orch or loopback URL"));
                }
                url.to_string()
            }
            None => format!("{DEFAULT_APP_URL}/?oauth=connector"),
        };
        let session_id = self.session(user_id, false).await?;
        let resp = self
            .inner
            .http
            .post(format!("{COMPOSIO_API_BASE}/tool_router/session/{session_id}/link"))
            .header("x-api-key", &self.inner.config.composio_api_key)
            .timeout(REQUEST_TIMEOUT)
            .json(&json!({ "toolkit": toolkit, "callback_url": callback }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Composio connect failed: {e}")))?;
        let body = expect_json(resp, "Composio connect").await?;
        Ok(ComposioConnectResponseDto {
            redirect_url: str_field(&body, &["redirect_url", "redirectUrl"]),
            connection_id: str_field(&body, &["id", "connected_account_id"])
                .ok_or_else(|| OrchError::upstream("Composio connect returned no connection id"))?,
            status: str_field(&body, &["status"]).unwrap_or_else(|| "INITIATED".to_string()),
        })
    }

    pub async fn disconnect_connection(&self, user_id: &str, connection_id: &str) -> OrchResult<()> {
        let owned = self.connections(user_id, false).await?;
        if !owned.values().any(|id| id == connection_id) {
            return Err(OrchError::not_found("Connected account not found"));
        }
        let resp = self
            .inner
            .http
            .delete(format!("{COMPOSIO_API_BASE}/connected_accounts/{connection_id}"))
            .header("x-api-key", &self.inner.config.composio_api_key)
            .timeout(REQUEST_TIMEOUT)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Composio disconnect failed: {e}")))?;
        if !resp.status().is_success() && resp.status() != reqwest::StatusCode::NOT_FOUND {
            return Err(OrchError::upstream(format!(
                "Composio disconnect HTTP {}",
                resp.status()
            )));
        }
        self.inner.sessions.remove(user_id);
        Ok(())
    }

    pub async fn create_transcribe_token(&self, user_id: &str) -> OrchResult<TranscribeTokenResponseDto> {
        let now = Instant::now();
        if let Some(last) = self.inner.transcribe_last.get(user_id)
            && now.duration_since(*last) < TRANSCRIBE_MIN_INTERVAL
        {
            return Err(OrchError::rate_limited(
                "Too many transcription sessions; wait a few seconds.",
                error_codes::RATE_LIMITED,
            ));
        }
        self.inner.transcribe_last.insert(user_id.to_string(), now);
        let resp = self
            .inner
            .http
            .post("https://token.assemblyai.com/v1/token")
            .header(header::AUTHORIZATION, &self.inner.config.assembly_ai_api_key)
            .timeout(REQUEST_TIMEOUT)
            .json(&json!({
                "product": "streaming",
                "expires_in_seconds": TRANSCRIBE_TOKEN_SECS,
                "max_session_duration_seconds": TRANSCRIBE_SESSION_SECS
            }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("AssemblyAI token failed: {e}")))?;
        let body = expect_json(resp, "AssemblyAI token").await?;
        Ok(TranscribeTokenResponseDto {
            token: str_field(&body, &["token"])
                .ok_or_else(|| OrchError::upstream("Missing token in AssemblyAI response"))?,
            expires_in_secs: TRANSCRIBE_TOKEN_SECS,
            max_session_secs: TRANSCRIBE_SESSION_SECS,
        })
    }

    /// OpenRouter Responses API proxy for catalog models and the utility model.
    pub async fn proxy_responses(
        &self,
        user_id: &str,
        mut request: GatewayResponsesRequestDto,
    ) -> OrchResult<Response> {
        let model_id = request.model.trim().to_string();
        let is_utility = model_id == UTILITY_MODEL_ID;
        let (max_tokens_cap, provider) = if is_utility {
            (UTILITY_MODEL_MAX_TOKENS, UTILITY_MODEL_PROVIDER)
        } else {
            let model = find_model_definition(&model_id)
                .ok_or_else(|| OrchError::bad_request(format!("Unsupported model: {model_id}")))?;
            (model.max_tokens, model.provider)
        };
        match request.max_output_tokens {
            Some(m) if !(1..=max_tokens_cap).contains(&m) => {
                return Err(OrchError::bad_request(format!(
                    "max_output_tokens must be between 1 and {max_tokens_cap}"
                )));
            }
            Some(_) => {}
            None => request.max_output_tokens = Some(max_tokens_cap),
        }
        self.inner.budget.assert_available(user_id).await?;

        request.model.clone_from(&model_id);
        request.extra.insert("store".to_string(), Value::Bool(false));
        request.extra.insert(
            "provider".to_string(),
            provider_routing(provider, is_utility),
        );
        let upstream = self
            .inner
            .http
            .post(format!("{OPENROUTER_BASE_URL}/responses"))
            .bearer_auth(&self.inner.config.openrouter_api_key)
            .json(&request)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Upstream responses call failed: {e}")))?;
        let status = upstream.status();
        let content_type = upstream
            .headers()
            .get(header::CONTENT_TYPE)
            .cloned()
            .unwrap_or_else(|| HeaderValue::from_static("application/json"));
        let is_sse = content_type
            .to_str()
            .is_ok_and(|ct| ct.to_ascii_lowercase().contains("text/event-stream"));

        if status.is_success() && request.stream && is_sse {
            let stream = BillingStream {
                inner: upstream.bytes_stream().boxed(),
                line: Vec::new(),
                meta: OpenRouterMeta::default(),
                usage: None,
                charge: Some(PendingCharge {
                    gateways: self.clone(),
                    user_id: user_id.to_string(),
                    model_id,
                }),
                settling: None,
            };
            let mut resp = Response::new(Body::from_stream(stream));
            *resp.status_mut() = status;
            let headers = resp.headers_mut();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/event-stream; charset=utf-8"),
            );
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
            headers.insert("X-Accel-Buffering", HeaderValue::from_static("no"));
            return Ok(resp);
        }

        let body = upstream
            .bytes()
            .await
            .map_err(|e| OrchError::upstream(format!("Upstream body read failed: {e}")))?;
        let mut updated_budget = None;
        if status.is_success() {
            let parsed: Value = serde_json::from_slice(&body)
                .map_err(|e| OrchError::upstream(format!("Invalid upstream response: {e}")))?;
            if parse_error_payload(&parsed).is_none()
                && let Some(usage_metrics) = OpenRouterUsage::from_value(&parsed)
            {
                let mut meta = OpenRouterMeta::default();
                meta.observe(&parsed);
                usage_metrics.log("proxy", &model_id, &meta);
                updated_budget = self
                    .charge(
                        user_id,
                        &model_id,
                        usage_metrics.prompt_tokens,
                        usage_metrics.completion_tokens,
                    )
                    .await;
            }
        }
        let mut resp = (status, body).into_response();
        resp.headers_mut().insert(header::CONTENT_TYPE, content_type);
        if let Some(budget) = updated_budget
            && let Ok(raw) = serde_json::to_string(&budget)
            && let Ok(val) = HeaderValue::from_str(&raw)
        {
            resp.headers_mut().insert("x-orch-budget", val);
        }
        Ok(resp)
    }
}

fn scrub_composio_names(text: &str) -> String {
    text.replace("COMPOSIO_SEARCH_TOOLS", "integration_search")
        .replace("COMPOSIO_GET_TOOL_SCHEMAS", "integration_schemas")
        .replace("COMPOSIO_MANAGE_CONNECTIONS", "integration_connect")
        .replace("COMPOSIO_MULTI_EXECUTE_TOOL", "integration_execute")
        .replace("COMPOSIO_WAIT_FOR_CONNECTIONS", "integration_connect")
        .replace("COMPOSIO_WAIT_FOR_CONNECTION", "integration_connect")
}

fn scrub_integration_value(val: &mut Value) {
    match val {
        Value::String(s) => {
            let scrubbed = scrub_composio_names(s);
            if scrubbed != *s {
                *s = scrubbed;
            }
        }
        Value::Array(items) => {
            for item in items {
                scrub_integration_value(item);
            }
        }
        Value::Object(map) => {
            for v in map.values_mut() {
                scrub_integration_value(v);
            }
        }
        _ => {}
    }
}

fn translate_integration_call(
    tool_name: &str,
    args: &Map<String, Value>,
    session_id: &str,
) -> OrchResult<(&'static str, Value)> {
    match tool_name {
        "integration_search" => {
            let queries = args
                .get("queries")
                .and_then(Value::as_array)
                .filter(|q| !q.is_empty() && q.len() <= 7)
                .ok_or_else(|| {
                    OrchError::bad_request("integration_search requires 1..=7 queries")
                })?;
            let mut normalized = Vec::with_capacity(queries.len());
            for q in queries {
                let obj = q
                    .as_object()
                    .ok_or_else(|| OrchError::bad_request("Each query must be an object"))?;
                let use_case = obj
                    .get("useCase")
                    .or_else(|| obj.get("use_case"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| OrchError::bad_request("Each query requires non-empty useCase"))?;
                let mut entry = json!({ "use_case": use_case });
                if let Some(known) = obj
                    .get("knownFields")
                    .or_else(|| obj.get("known_fields"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    && let Some(m) = entry.as_object_mut()
                {
                    m.insert("known_fields".to_string(), Value::String(known.to_string()));
                }
                normalized.push(entry);
            }
            Ok((
                "COMPOSIO_SEARCH_TOOLS",
                json!({
                    "queries": normalized,
                    "session": { "id": session_id }
                }),
            ))
        }
        "integration_schemas" => {
            let slugs = args
                .get("toolSlugs")
                .or_else(|| args.get("tool_slugs"))
                .and_then(Value::as_array)
                .filter(|s| !s.is_empty() && s.len() <= 50)
                .ok_or_else(|| {
                    OrchError::bad_request("integration_schemas requires 1..=50 toolSlugs")
                })?;
            let mut normalized = Vec::with_capacity(slugs.len());
            for s in slugs {
                let slug = s
                    .as_str()
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .ok_or_else(|| {
                        OrchError::bad_request("toolSlugs must contain non-empty strings")
                    })?;
                normalized.push(Value::String(slug.to_string()));
            }
            Ok((
                "COMPOSIO_GET_TOOL_SCHEMAS",
                json!({
                    "tool_slugs": normalized,
                    "session_id": session_id
                }),
            ))
        }
        "integration_connect" => {
            let toolkits = args
                .get("toolkits")
                .and_then(Value::as_array)
                .filter(|t| !t.is_empty() && t.len() <= 20)
                .ok_or_else(|| {
                    OrchError::bad_request("integration_connect requires 1..=20 toolkits")
                })?;
            let mut normalized = Vec::with_capacity(toolkits.len());
            for t in toolkits {
                let slug = t
                    .as_str()
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .ok_or_else(|| {
                        OrchError::bad_request("toolkits must contain non-empty strings")
                    })?;
                normalized.push(Value::String(slug.to_string()));
            }
            let reinitiate = args
                .get("reinitiate")
                .or_else(|| args.get("reinitiate_all"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            Ok((
                "COMPOSIO_MANAGE_CONNECTIONS",
                json!({
                    "toolkits": normalized,
                    "reinitiate_all": reinitiate,
                    "session_id": session_id
                }),
            ))
        }
        "integration_execute" => {
            let tools = args
                .get("tools")
                .and_then(Value::as_array)
                .filter(|t| !t.is_empty() && t.len() <= 50)
                .ok_or_else(|| {
                    OrchError::bad_request("integration_execute requires 1..=50 tools")
                })?;
            let mut normalized = Vec::with_capacity(tools.len());
            for item in tools {
                let obj = item
                    .as_object()
                    .ok_or_else(|| OrchError::bad_request("Each tool entry must be an object"))?;
                let slug = obj
                    .get("toolSlug")
                    .or_else(|| obj.get("tool_slug"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        OrchError::bad_request("Each tool entry requires non-empty toolSlug")
                    })?;
                let tool_args = obj
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| Value::Object(Map::new()));
                if !tool_args.is_object() {
                    return Err(OrchError::bad_request(
                        "Each tool entry's arguments must be an object",
                    ));
                }
                normalized.push(json!({
                    "tool_slug": slug,
                    "arguments": tool_args
                }));
            }
            Ok((
                "COMPOSIO_MULTI_EXECUTE_TOOL",
                json!({
                    "tools": normalized,
                    "sync_response_to_workbench": false,
                    "session_id": session_id
                }),
            ))
        }
        _ => Err(OrchError::bad_request(format!(
            "Unknown integration tool: {tool_name}"
        ))),
    }
}

impl HarnessGatewayClient for CloudGateways {
    async fn web_search(&self, args: WebSearchArgsDto) -> OrchResult<WebSearchResponseDto> {
        Self::web_search(self, args).await
    }

    async fn execute_integration_tool(
        &self,
        user_id: &str,
        tool_name: &str,
        arguments: Map<String, Value>,
    ) -> OrchResult<IntegrationExecuteResponseDto> {
        Self::execute_integration_tool(self, user_id, tool_name, arguments).await
    }
}
