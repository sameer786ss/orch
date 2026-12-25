use std::collections::HashMap;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use bytes::Bytes;
use dashmap::DashMap;
use futures_util::Stream;
use futures_util::stream::{BoxStream, StreamExt};
use orch_harness::{HarnessGatewayClient, UserEventHub};
use orch_protocol::{
    ComposioConnectResponseDto, ComposioExecuteResponseDto, ComposioMetaToolsResponseDto,
    ComposioToolkitDto, DEFAULT_APP_URL, DEFAULT_WEB_APP_URL, GEMINI_OPENAI_BASE_URL,
    GatewayChatCompletionsRequestDto, MAX_WEB_SEARCH_RESULTS, NVIDIA_BASE_URL, OrchError,
    OrchResult, TranscribeTokenResponseDto, UTILITY_MODEL_ID, UTILITY_MODEL_MAX_TOKENS,
    UserEventPayload, WebSearchArgsDto, WebSearchResponseDto, WebSearchResultItemDto,
    error_codes, estimate_tokens, find_model_definition,
};
use serde_json::{Map, Value, json};
use tokio::sync::{Mutex as AsyncMutex, RwLock};

use crate::auth::{HmacSha256, derive_mac, sign, verify};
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
    pub nvidia_api_key: String,
    pub gemini_api_keys: Vec<String>,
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
    tools: Vec<Map<String, Value>>,
    expires_at: Instant,
}

struct GatewaysInner {
    config: GatewayProviderConfig,
    http: reqwest::Client,
    budget: BudgetService,
    events: Arc<UserEventHub>,
    gemini_cursor: AtomicUsize,
    catalog: RwLock<Option<CatalogCache>>,
    catalog_lock: AsyncMutex<()>,
    sessions: DashMap<String, ComposioSession>,
    session_key: HmacSha256,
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

fn composio_tool_name(tool: &Map<String, Value>) -> Option<&str> {
    tool.get("function")
        .and_then(|f| f.get("name"))
        .or_else(|| tool.get("slug"))
        .or_else(|| tool.get("name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// Content length of an OpenAI chat chunk or response, used to estimate unreported usage.
fn completion_chars(v: &Value) -> usize {
    let Some(choices) = v.get("choices").and_then(Value::as_array) else {
        return 0;
    };
    choices
        .iter()
        .filter_map(|c| c.get("delta").or_else(|| c.get("message")))
        .map(|m| {
            ["content", "reasoning_content", "reasoning"]
                .iter()
                .filter_map(|k| m.get(*k).and_then(Value::as_str))
                .map(str::len)
                .sum::<usize>()
                + m.get("tool_calls")
                    .and_then(Value::as_array)
                    .map_or(0, |calls| {
                        calls
                            .iter()
                            .filter_map(|c| c.pointer("/function/arguments").and_then(Value::as_str))
                            .map(str::len)
                            .sum()
                    })
        })
        .sum()
}

fn usage_of(v: &Value) -> Option<(i64, i64)> {
    let usage = v.get("usage").filter(|u| u.is_object())?;
    Some((
        usage.get("prompt_tokens").and_then(Value::as_i64).unwrap_or(0),
        usage.get("completion_tokens").and_then(Value::as_i64).unwrap_or(0),
    ))
}

struct PendingCharge {
    gateways: CloudGateways,
    user_id: String,
    model_id: String,
    prompt_estimate: i64,
}

/// Forwards an upstream SSE stream unchanged and bills its usage when it ends or is dropped,
/// estimating from the streamed text when the client disconnects before the usage chunk.
struct BillingStream {
    inner: BoxStream<'static, reqwest::Result<Bytes>>,
    line: Vec<u8>,
    usage: Option<(i64, i64)>,
    streamed_chars: usize,
    charge: Option<PendingCharge>,
}

impl BillingStream {
    fn observe(&mut self, chunk: &[u8]) {
        for &byte in chunk {
            if byte != b'\n' {
                self.line.push(byte);
                continue;
            }
            if let Some(data) = self.line.strip_prefix(b"data:")
                && let Ok(value) = serde_json::from_slice::<Value>(data.trim_ascii())
            {
                if let Some(usage) = usage_of(&value) {
                    self.usage = Some(usage);
                }
                self.streamed_chars += completion_chars(&value);
            }
            self.line.clear();
        }
    }

    fn settle(&mut self) {
        let Some(charge) = self.charge.take() else {
            return;
        };
        let (input, output) = self.usage.unwrap_or((
            charge.prompt_estimate,
            estimate_tokens(self.streamed_chars),
        ));
        tokio::spawn(async move {
            charge
                .gateways
                .charge(&charge.user_id, &charge.model_id, input, output)
                .await;
        });
    }
}

impl Stream for BillingStream {
    type Item = Result<Bytes, std::io::Error>;

    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = self.get_mut();
        match this.inner.poll_next_unpin(cx) {
            Poll::Ready(Some(Ok(chunk))) => {
                this.observe(&chunk);
                Poll::Ready(Some(Ok(chunk)))
            }
            Poll::Ready(Some(Err(err))) => {
                this.settle();
                Poll::Ready(Some(Err(std::io::Error::other(err))))
            }
            Poll::Ready(None) => {
                this.settle();
                Poll::Ready(None)
            }
            Poll::Pending => Poll::Pending,
        }
    }
}

impl Drop for BillingStream {
    fn drop(&mut self) {
        self.settle();
    }
}

impl CloudGateways {
    pub fn new(
        config: GatewayProviderConfig,
        budget: BudgetService,
        events: Arc<UserEventHub>,
    ) -> OrchResult<Self> {
        if config.gemini_api_keys.is_empty() {
            return Err(OrchError::internal("At least one Gemini API key is required"));
        }
        let http = reqwest::Client::builder()
            .pool_max_idle_per_host(32)
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| OrchError::internal(format!("Failed to build gateway HTTP client: {e}")))?;
        Ok(Self {
            inner: Arc::new(GatewaysInner {
                session_key: derive_mac(&config.server_secret, "orch-composio-session-v1")?,
                config,
                http,
                budget,
                events,
                gemini_cursor: AtomicUsize::new(0),
                catalog: RwLock::new(None),
                catalog_lock: AsyncMutex::new(()),
                sessions: DashMap::new(),
                transcribe_last: DashMap::new(),
            }),
        })
    }

    /// Round-robins across the configured Gemini keys.
    #[must_use]
    pub fn next_gemini_key(&self) -> String {
        let keys = &self.inner.config.gemini_api_keys;
        let idx = self.inner.gemini_cursor.fetch_add(1, Ordering::Relaxed) % keys.len();
        keys[idx].clone()
    }

    #[must_use]
    pub fn nvidia_api_key(&self) -> &str {
        &self.inner.config.nvidia_api_key
    }

    /// Bills a model call and pushes the new budget to the user's clients.
    pub async fn charge(&self, user_id: &str, model_id: &str, input_tokens: i64, output_tokens: i64) {
        match self
            .inner
            .budget
            .record_usage(user_id, model_id, input_tokens, output_tokens)
            .await
        {
            Ok(budget) => {
                self.inner
                    .events
                    .publish(user_id, UserEventPayload::BudgetUpdated { budget });
            }
            Err(err) => {
                tracing::error!(error = %err, user_id, model_id, "failed to record model usage");
            }
        }
    }

    pub async fn web_search(&self, args: WebSearchArgsDto) -> OrchResult<WebSearchResponseDto> {
        let query = args.query.trim().to_string();
        if query.is_empty() {
            return Err(OrchError::bad_request("Search query must not be empty"));
        }
        let mut payload = json!({
            "query": query,
            "search_depth": "basic",
            "max_results": MAX_WEB_SEARCH_RESULTS,
            "topic": args.topic.as_str(),
            "include_answer": true,
        });
        if let Some(obj) = payload.as_object_mut() {
            if !args.include_domains.is_empty() {
                obj.insert("include_domains".to_string(), json!(args.include_domains));
            }
            if !args.exclude_domains.is_empty() {
                obj.insert("exclude_domains".to_string(), json!(args.exclude_domains));
            }
        }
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

    fn session_handle(&self, user_id: &str, session_id: &str) -> String {
        let signature = sign(&self.inner.session_key, format!("{user_id}:{session_id}").as_bytes());
        format!("{session_id}.{signature}")
    }

    fn open_session_handle(&self, user_id: &str, handle: &str) -> OrchResult<String> {
        handle
            .rsplit_once('.')
            .filter(|(session_id, signature)| {
                verify(
                    &self.inner.session_key,
                    format!("{user_id}:{session_id}").as_bytes(),
                    signature,
                )
            })
            .map(|(session_id, _)| session_id.to_string())
            .ok_or_else(|| OrchError::not_found("Composio session not found"))
    }

    async fn create_session(&self, user_id: &str) -> OrchResult<(String, Vec<Map<String, Value>>)> {
        let resp = self
            .inner
            .http
            .post(format!("{COMPOSIO_API_BASE}/tool_router/session"))
            .header("x-api-key", &self.inner.config.composio_api_key)
            .timeout(REQUEST_TIMEOUT)
            .json(&json!({ "user_id": user_id, "manage_connections": { "enable": true } }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Composio session create failed: {e}")))?;
        let body = expect_json(resp, "Composio session").await?;
        let session_id = str_field(&body, &["session_id", "sessionId"])
            .ok_or_else(|| OrchError::upstream("Missing session_id in Composio response"))?;
        let resp = self
            .inner
            .http
            .get(format!("{COMPOSIO_API_BASE}/tool_router/session/{session_id}/tools"))
            .header("x-api-key", &self.inner.config.composio_api_key)
            .timeout(REQUEST_TIMEOUT)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Composio meta-tools failed: {e}")))?;
        let body = expect_json(resp, "Composio meta-tools").await?;
        let mut tools: Vec<Map<String, Value>> = body
            .get("items")
            .or_else(|| body.get("tools"))
            .or(Some(&body))
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(|v| v.as_object().cloned()).collect())
            .unwrap_or_default();
        tools.sort_by(|a, b| {
            composio_tool_name(a)
                .unwrap_or_default()
                .cmp(composio_tool_name(b).unwrap_or_default())
        });
        Ok((session_id, tools))
    }

    /// Reuses the user's Tool Router session while it is fresh.
    async fn session(&self, user_id: &str) -> OrchResult<(String, Vec<Map<String, Value>>)> {
        if let Some(s) = self.inner.sessions.get(user_id)
            && Instant::now() < s.expires_at
        {
            return Ok((s.session_id.clone(), s.tools.clone()));
        }
        let (session_id, tools) = self.create_session(user_id).await?;
        self.inner.sessions.insert(
            user_id.to_string(),
            ComposioSession {
                session_id: session_id.clone(),
                tools: tools.clone(),
                expires_at: Instant::now() + COMPOSIO_SESSION_TTL,
            },
        );
        Ok((session_id, tools))
    }

    pub async fn composio_meta_tools(&self, user_id: &str) -> OrchResult<ComposioMetaToolsResponseDto> {
        let ((session_id, tools), toolkits) =
            tokio::try_join!(self.session(user_id), self.list_toolkits(user_id))?;
        let mut connected_toolkits: Vec<String> = toolkits
            .into_iter()
            .filter(|t| t.connected)
            .map(|t| t.name)
            .collect();
        connected_toolkits.sort_unstable();
        connected_toolkits.dedup();
        Ok(ComposioMetaToolsResponseDto {
            session_id: self.session_handle(user_id, &session_id),
            tools,
            connected_toolkits,
        })
    }

    pub async fn execute_composio_meta_tool(
        &self,
        user_id: &str,
        session_handle: &str,
        tool_name: &str,
        arguments: Map<String, Value>,
    ) -> OrchResult<ComposioExecuteResponseDto> {
        let session_id = self.open_session_handle(user_id, session_handle)?;
        let resp = self
            .inner
            .http
            .post(format!("{COMPOSIO_API_BASE}/tool_router/session/{session_id}/execute"))
            .header("x-api-key", &self.inner.config.composio_api_key)
            .timeout(REQUEST_TIMEOUT)
            .json(&json!({ "tool_name": tool_name, "arguments": arguments }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Composio execute failed: {e}")))?;
        let body = expect_json(resp, "Composio execute").await?;
        let successful = body
            .get("successful")
            .and_then(Value::as_bool)
            .unwrap_or_else(|| str_field(&body, &["result_type", "resultType"]).as_deref() == Some("completed"));
        Ok(ComposioExecuteResponseDto {
            successful,
            data: body.get("data").cloned().unwrap_or(Value::Null),
            error: str_field(&body, &["error"]),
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
        let (session_id, _) = self.session(user_id).await?;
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

    /// OpenAI-compatible proxy for the catalog models (NVIDIA) and the utility model (Gemini).
    pub async fn proxy_chat_completions(
        &self,
        user_id: &str,
        mut request: GatewayChatCompletionsRequestDto,
    ) -> OrchResult<Response> {
        let model_id = request.model.trim().to_string();
        let is_utility = model_id == UTILITY_MODEL_ID;
        let max_tokens_cap = if is_utility {
            UTILITY_MODEL_MAX_TOKENS
        } else {
            find_model_definition(&model_id)
                .ok_or_else(|| OrchError::bad_request(format!("Unsupported model: {model_id}")))?
                .max_tokens
        };
        if request.extra.get("n").is_some_and(|n| n.as_i64() != Some(1)) {
            return Err(OrchError::bad_request("Only n = 1 is supported"));
        }
        match request.max_tokens {
            Some(m) if !(1..=max_tokens_cap).contains(&m) => {
                return Err(OrchError::bad_request(format!(
                    "max_tokens must be between 1 and {max_tokens_cap}"
                )));
            }
            Some(_) => {}
            None => request.max_tokens = Some(max_tokens_cap),
        }
        self.inner.budget.assert_available(user_id).await?;

        request.model.clone_from(&model_id);
        if request.stream {
            request
                .extra
                .insert("stream_options".to_string(), json!({ "include_usage": true }));
        }
        let prompt_estimate = estimate_tokens(
            request
                .messages
                .iter()
                .map(|m| Value::Object(m.clone()).to_string().len())
                .sum(),
        );
        let payload = serde_json::to_value(&request)
            .map_err(|e| OrchError::internal(format!("Failed to encode completion request: {e}")))?;

        let (base, attempts) = if is_utility {
            (GEMINI_OPENAI_BASE_URL, self.inner.config.gemini_api_keys.len())
        } else {
            (NVIDIA_BASE_URL, 1)
        };
        let mut upstream = None;
        for attempt in 1..=attempts {
            let key = if is_utility {
                self.next_gemini_key()
            } else {
                self.inner.config.nvidia_api_key.clone()
            };
            let resp = self
                .inner
                .http
                .post(format!("{base}/chat/completions"))
                .bearer_auth(&key)
                .json(&payload)
                .send()
                .await
                .map_err(|e| OrchError::upstream(format!("Upstream completion failed: {e}")))?;
            let retryable = resp.status() == StatusCode::TOO_MANY_REQUESTS || resp.status().is_server_error();
            if !retryable || attempt == attempts {
                upstream = Some(resp);
                break;
            }
        }
        let upstream = upstream.ok_or_else(|| OrchError::internal("No upstream attempt was made"))?;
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
                usage: None,
                streamed_chars: 0,
                charge: Some(PendingCharge {
                    gateways: self.clone(),
                    user_id: user_id.to_string(),
                    model_id,
                    prompt_estimate,
                }),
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
        if status.is_success() {
            let parsed: Value = serde_json::from_slice(&body)
                .map_err(|e| OrchError::upstream(format!("Invalid upstream completion: {e}")))?;
            let (input, output) = usage_of(&parsed)
                .unwrap_or((prompt_estimate, estimate_tokens(completion_chars(&parsed))));
            self.charge(user_id, &model_id, input, output).await;
        }
        let mut resp = (status, body).into_response();
        resp.headers_mut().insert(header::CONTENT_TYPE, content_type);
        Ok(resp)
    }
}

impl HarnessGatewayClient for CloudGateways {
    async fn web_search(&self, args: WebSearchArgsDto) -> OrchResult<WebSearchResponseDto> {
        Self::web_search(self, args).await
    }

    async fn get_composio_meta_tools(&self, user_id: &str) -> OrchResult<ComposioMetaToolsResponseDto> {
        self.composio_meta_tools(user_id).await
    }

    async fn execute_composio_meta_tool(
        &self,
        user_id: &str,
        session_id: &str,
        tool_name: &str,
        arguments: Map<String, Value>,
    ) -> OrchResult<ComposioExecuteResponseDto> {
        Self::execute_composio_meta_tool(self, user_id, session_id, tool_name, arguments).await
    }
}
