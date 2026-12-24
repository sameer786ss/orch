use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use bytes::Bytes;
use dashmap::DashMap;
use futures_util::StreamExt;
use orch_harness::{HarnessGatewayClient, UserEventHub};
use orch_protocol::{
    ComposioConnectResponseDto, ComposioExecuteResponseDto, ComposioMetaToolsResponseDto,
    ComposioToolkitDto, DEFAULT_APP_URL, GEMINI_OPENAI_BASE_URL,
    GatewayChatCompletionsRequestDto, MAX_WEB_SEARCH_RESULTS, NVIDIA_BASE_URL, OrchError,
    OrchResult, TranscribeTokenResponseDto, UTILITY_MODEL_ID, UserEventDto, WebSearchArgsDto,
    WebSearchResponseDto, WebSearchResultItemDto, is_billed_model,
};
use serde_json::{Map, Value, json};
use tokio::sync::{Mutex as AsyncMutex, RwLock};

use crate::budget::BudgetService;

const TOOLKIT_CATALOG_TTL: Duration = Duration::from_secs(15 * 60);
const TOOLKIT_CATALOG_LIMIT: usize = 50;
const MAX_CATALOG_PAGES: usize = 20;
const MAX_SESSION_OWNERS: usize = 5_000;
const COMPOSIO_API_BASE: &str = "https://backend.composio.dev/api/v3";

#[derive(Debug, Clone)]
pub struct GatewayProviderConfig {
    pub nvidia_api_key: String,
    pub gemini_api_keys: Vec<String>,
    pub tavily_api_key: String,
    pub composio_api_key: String,
    pub assembly_ai_api_key: String,
}

#[derive(Debug, Clone)]
struct CatalogToolkitEntry {
    slug: String,
    name: String,
    description: String,
    logo: Option<String>,
    categories: Vec<String>,
}

#[derive(Debug, Clone)]
struct CatalogCache {
    expires_at: Instant,
    items: Vec<CatalogToolkitEntry>,
}

pub type GatewayErrorCallback = Arc<dyn Fn(&str, &str) + Send + Sync>;

#[derive(Clone)]
pub struct CloudGateways {
    config: GatewayProviderConfig,
    http: reqwest::Client,
    budget: BudgetService,
    events: Arc<UserEventHub>,
    gemini_cursor: Arc<AtomicUsize>,
    toolkit_cache: Arc<RwLock<Option<CatalogCache>>>,
    toolkit_load_lock: Arc<AsyncMutex<()>>,
    session_owners: Arc<DashMap<String, String>>,
    on_error: Option<GatewayErrorCallback>,
}

impl std::fmt::Debug for CloudGateways {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CloudGateways").finish_non_exhaustive()
    }
}

impl CloudGateways {
    pub fn new(
        config: GatewayProviderConfig,
        budget: BudgetService,
        events: Arc<UserEventHub>,
        on_error: Option<GatewayErrorCallback>,
    ) -> OrchResult<Self> {
        let http = reqwest::Client::builder()
            .pool_max_idle_per_host(32)
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| OrchError::internal(format!("Failed to build gateway HTTP client: {e}")))?;

        Ok(Self {
            config,
            http,
            budget,
            events,
            gemini_cursor: Arc::new(AtomicUsize::new(0)),
            toolkit_cache: Arc::new(RwLock::new(None)),
            toolkit_load_lock: Arc::new(AsyncMutex::new(())),
            session_owners: Arc::new(DashMap::new()),
            on_error,
        })
    }

    fn report_err(&self, msg: &str, ctx: &str) {
        if let Some(cb) = &self.on_error {
            cb(msg, ctx);
        }
    }

    #[must_use]
    pub fn next_gemini_key(&self) -> String {
        let idx = self.gemini_cursor.fetch_add(1, Ordering::Relaxed);
        self.config.gemini_api_keys[idx % self.config.gemini_api_keys.len()].clone()
    }

    pub async fn web_search_impl(&self, args: WebSearchArgsDto) -> OrchResult<WebSearchResponseDto> {
        let query = args.query.trim().to_string();
        if query.is_empty() {
            return Err(OrchError::bad_request("Search query must not be empty"));
        }

        let mut payload = json!({
            "api_key": self.config.tavily_api_key,
            "query": query,
            "search_depth": "basic",
            "max_results": MAX_WEB_SEARCH_RESULTS,
            "topic": args.topic.unwrap_or(orch_protocol::WebSearchTopic::General).as_str(),
            "include_answer": true,
        });
        if let Some(obj) = payload.as_object_mut() {
            if let Some(inc) = args.include_domains {
                obj.insert("include_domains".to_string(), json!(inc));
            }
            if let Some(exc) = args.exclude_domains {
                obj.insert("exclude_domains".to_string(), json!(exc));
            }
        }

        let resp = self
            .http
            .post("https://api.tavily.com/search")
            .json(&payload)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Tavily search failed: {e}")))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(OrchError::upstream(format!(
                "Tavily search HTTP {status}: {text}"
            )));
        }

        let body: Value = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid Tavily response: {e}")))?;

        let results = body
            .get("results")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .take(MAX_WEB_SEARCH_RESULTS)
                    .map(|r| WebSearchResultItemDto {
                        title: r
                            .get("title")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        url: r
                            .get("url")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        content: r
                            .get("content")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        score: r.get("score").and_then(Value::as_f64).unwrap_or(0.0),
                        published_date: r
                            .get("published_date")
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned),
                    })
                    .collect()
            })
            .unwrap_or_default();

        Ok(WebSearchResponseDto {
            query: body
                .get("query")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(&query)
                .to_string(),
            answer: body
                .get("answer")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            results,
        })
    }

    async fn load_toolkit_catalog(&self) -> OrchResult<Vec<CatalogToolkitEntry>> {
        if let Some(cached) = self.toolkit_cache.read().await.as_ref()
            && Instant::now() < cached.expires_at
        {
            return Ok(cached.items.clone());
        }

        let _lock = self.toolkit_load_lock.lock().await;
        if let Some(cached) = self.toolkit_cache.read().await.as_ref()
            && Instant::now() < cached.expires_at
        {
            return Ok(cached.items.clone());
        }

        let resp = self
            .http
            .get(format!("{COMPOSIO_API_BASE}/toolkits"))
            .header("x-api-key", &self.config.composio_api_key)
            .query(&[
                ("managed_by", "composio"),
                ("sort_by", "usage"),
                ("limit", &TOOLKIT_CATALOG_LIMIT.to_string()),
            ])
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Composio toolkits failed: {e}")))?;

        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "Composio toolkits HTTP {}",
                resp.status()
            )));
        }

        let body: Value = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid Composio toolkits JSON: {e}")))?;

        let mut seen = HashSet::new();
        let mut entries = Vec::new();
        if let Some(items) = body.get("items").and_then(Value::as_array) {
            for item in items {
                if entries.len() >= TOOLKIT_CATALOG_LIMIT {
                    break;
                }
                let Some(slug) = item
                    .get("slug")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                let key = slug.to_ascii_lowercase();
                if !seen.insert(key) {
                    continue;
                }
                let mut cats = Vec::new();
                let mut cat_seen = HashSet::new();
                if let Some(raw_cats) = item.pointer("/meta/categories").and_then(Value::as_array) {
                    for cat in raw_cats {
                        let val = cat
                            .as_str()
                            .or_else(|| cat.get("name").and_then(Value::as_str))
                            .or_else(|| cat.get("id").and_then(Value::as_str))
                            .map(str::trim)
                            .unwrap_or("");
                        if !val.is_empty() && cat_seen.insert(val.to_string()) {
                            cats.push(val.to_string());
                        }
                    }
                }
                let name = item
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(slug)
                    .to_string();
                let description = item
                    .pointer("/meta/description")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| format!("{name} integration"));
                let logo = item
                    .pointer("/meta/logo")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);

                entries.push(CatalogToolkitEntry {
                    slug: slug.to_string(),
                    name,
                    description,
                    logo,
                    categories: cats,
                });
            }
        }

        let mut cache_w = self.toolkit_cache.write().await;
        *cache_w = Some(CatalogCache {
            expires_at: Instant::now() + TOOLKIT_CATALOG_TTL,
            items: entries.clone(),
        });
        Ok(entries)
    }

    async fn load_active_connections(
        &self,
        user_id: &str,
        active_only: bool,
    ) -> OrchResult<HashMap<String, String>> {
        let mut by_slug: HashMap<String, String> = HashMap::new();
        let mut cursor: Option<String> = None;

        for _ in 0..MAX_CATALOG_PAGES {
            let mut req = self
                .http
                .get(format!("{COMPOSIO_API_BASE}/connected_accounts"))
                .header("x-api-key", &self.config.composio_api_key)
                .query(&[("user_ids", user_id), ("limit", "200")]);
            if active_only {
                req = req.query(&[("statuses", "ACTIVE")]);
            }
            if let Some(ref c) = cursor {
                req = req.query(&[("cursor", c.as_str())]);
            }

            let resp = req
                .send()
                .await
                .map_err(|e| OrchError::upstream(format!("Composio connections failed: {e}")))?;
            if !resp.status().is_success() {
                return Err(OrchError::upstream(format!(
                    "Composio connections HTTP {}",
                    resp.status()
                )));
            }
            let body: Value = resp
                .json()
                .await
                .map_err(|e| OrchError::upstream(format!("Invalid Composio accounts JSON: {e}")))?;

            if let Some(items) = body.get("items").and_then(Value::as_array) {
                for acc in items {
                    let slug = acc
                        .pointer("/toolkit/slug")
                        .and_then(Value::as_str)
                        .map(|s| s.trim().to_ascii_lowercase())
                        .filter(|s| !s.is_empty());
                    let id = acc.get("id").and_then(Value::as_str);
                    if let (Some(s), Some(cid)) = (slug, id) {
                        by_slug.entry(s).or_insert_with(|| cid.to_string());
                    }
                }
            }

            let next_cursor = body
                .get("next_cursor")
                .or_else(|| body.get("nextCursor"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            if next_cursor.is_none() || next_cursor == cursor {
                break;
            }
            cursor = next_cursor;
        }
        Ok(by_slug)
    }

    pub async fn list_toolkits(&self, user_id: &str) -> OrchResult<Vec<ComposioToolkitDto>> {
        let (catalog, active_by_slug) = tokio::try_join!(
            self.load_toolkit_catalog(),
            self.load_active_connections(user_id, true)
        )?;

        let mut connected = Vec::new();
        let mut available = Vec::new();
        let mut matched_slugs = HashSet::new();

        for item in catalog {
            let key = item.slug.to_ascii_lowercase();
            let conn_id = active_by_slug.get(&key).cloned();
            let is_conn = conn_id.is_some();
            let dto = ComposioToolkitDto {
                slug: item.slug,
                name: item.name,
                description: item.description,
                logo: item.logo,
                categories: if item.categories.is_empty() {
                    None
                } else {
                    Some(item.categories)
                },
                connected: is_conn,
                connection_id: conn_id,
            };
            if is_conn {
                matched_slugs.insert(key);
                connected.push(dto);
            } else {
                available.push(dto);
            }
        }

        for (slug, conn_id) in active_by_slug {
            if matched_slugs.contains(&slug) {
                continue;
            }
            let mut chars = slug.chars();
            let cap_name = match chars.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                None => slug.clone(),
            };
            connected.push(ComposioToolkitDto {
                slug: slug.clone(),
                name: cap_name,
                description: format!("{slug} integration"),
                logo: None,
                categories: None,
                connected: true,
                connection_id: Some(conn_id),
            });
        }

        connected.extend(available);
        Ok(connected)
    }

    fn remember_session_owner(&self, session_id: &str, user_id: &str) {
        if self.session_owners.len() >= MAX_SESSION_OWNERS
            && let Some(first) = self
                .session_owners
                .iter()
                .next()
                .map(|r| r.key().clone())
        {
            self.session_owners.remove(&first);
        }
        self.session_owners
            .insert(session_id.to_string(), user_id.to_string());
    }

    async fn create_composio_session(&self, user_id: &str) -> OrchResult<String> {
        let resp = self
            .http
            .post(format!("{COMPOSIO_API_BASE}/tool_router/session"))
            .header("x-api-key", &self.config.composio_api_key)
            .json(&json!({
                "user_id": user_id,
                "manage_connections": { "enabled": true }
            }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Composio session create failed: {e}")))?;
        if !resp.status().is_success() {
            let status = resp.status();
            let detail = resp.text().await.unwrap_or_default();
            return Err(OrchError::upstream(format!(
                "Composio session HTTP {status}: {detail}"
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid Composio session JSON: {e}")))?;
        let session_id = body
            .get("session_id")
            .or_else(|| body.get("sessionId"))
            .and_then(Value::as_str)
            .ok_or_else(|| OrchError::upstream("Missing session_id in Composio response"))?
            .to_string();
        self.remember_session_owner(&session_id, user_id);
        Ok(session_id)
    }

    pub async fn get_composio_meta_tools_impl(
        &self,
        user_id: &str,
    ) -> OrchResult<ComposioMetaToolsResponseDto> {
        let session_id = self.create_composio_session(user_id).await?;
        let resp = self
            .http
            .get(format!(
                "{COMPOSIO_API_BASE}/tool_router/session/{session_id}/tools"
            ))
            .header("x-api-key", &self.config.composio_api_key)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Composio meta-tools failed: {e}")))?;
        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "Composio meta-tools HTTP {}",
                resp.status()
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid Composio tools JSON: {e}")))?;
        let items = body
            .get("items")
            .or_else(|| body.get("tools"))
            .or_else(|| body.as_array().map(|_| &body))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_object().cloned())
                    .collect()
            })
            .unwrap_or_default();

        Ok(ComposioMetaToolsResponseDto {
            session_id,
            tools: items,
        })
    }

    pub async fn execute_composio_meta_tool_impl(
        &self,
        user_id: &str,
        session_id: &str,
        tool_name: &str,
        arguments: Map<String, Value>,
    ) -> OrchResult<ComposioExecuteResponseDto> {
        let owner = self
            .session_owners
            .get(session_id)
            .map(|e| e.value().clone());
        if owner.as_deref() != Some(user_id) {
            return Err(OrchError::not_found("Composio session not found"));
        }

        let resp = self
            .http
            .post(format!(
                "{COMPOSIO_API_BASE}/tool_router/session/{session_id}/execute"
            ))
            .header("x-api-key", &self.config.composio_api_key)
            .json(&json!({
                "tool_name": tool_name,
                "arguments": arguments
            }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Composio execute failed: {e}")))?;
        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "Composio execute HTTP {}",
                resp.status()
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid Composio execute JSON: {e}")))?;
        let successful = body
            .get("successful")
            .and_then(Value::as_bool)
            .or_else(|| {
                body.get("result_type")
                    .or_else(|| body.get("resultType"))
                    .and_then(Value::as_str)
                    .map(|s| s == "completed")
            })
            .unwrap_or(false);

        Ok(ComposioExecuteResponseDto {
            successful,
            data: body.get("data").cloned().unwrap_or(Value::Null),
            error: body
                .get("error")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
        })
    }

    pub async fn connect_toolkit(
        &self,
        user_id: &str,
        toolkit: &str,
        callback_url: Option<&str>,
    ) -> OrchResult<ComposioConnectResponseDto> {
        let session_id = self.create_composio_session(user_id).await?;
        let cb = callback_url
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("{DEFAULT_APP_URL}/?oauth=connector"));

        let resp = self
            .http
            .post(format!(
                "{COMPOSIO_API_BASE}/tool_router/session/{session_id}/link"
            ))
            .header("x-api-key", &self.config.composio_api_key)
            .json(&json!({
                "toolkit": toolkit,
                "callback_url": cb
            }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Composio connect failed: {e}")))?;
        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "Composio connect HTTP {}",
                resp.status()
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid Composio link JSON: {e}")))?;
        Ok(ComposioConnectResponseDto {
            redirect_url: body
                .get("redirect_url")
                .or_else(|| body.get("redirectUrl"))
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            connection_id: body
                .get("id")
                .or_else(|| body.get("connected_account_id"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            status: body
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("INITIATED")
                .to_string(),
        })
    }

    pub async fn disconnect_connection(
        &self,
        user_id: &str,
        connection_id: &str,
    ) -> OrchResult<()> {
        let owned = self.load_active_connections(user_id, false).await?;
        if !owned.values().any(|id| id == connection_id) {
            return Err(OrchError::not_found("Connected account not found"));
        }
        let resp = self
            .http
            .delete(format!(
                "{COMPOSIO_API_BASE}/connected_accounts/{connection_id}"
            ))
            .header("x-api-key", &self.config.composio_api_key)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Composio disconnect failed: {e}")))?;
        if !resp.status().is_success() && resp.status().as_u16() != 404 {
            return Err(OrchError::upstream(format!(
                "Composio disconnect HTTP {}",
                resp.status()
            )));
        }
        Ok(())
    }

    pub async fn create_transcribe_token(&self) -> OrchResult<TranscribeTokenResponseDto> {
        let expires_in_secs = 60i64;
        let resp = self
            .http
            .get("https://streaming.assemblyai.com/v3/token")
            .header("Authorization", &self.config.assembly_ai_api_key)
            .query(&[("expires_in_seconds", expires_in_secs)])
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("AssemblyAI token failed: {e}")))?;

        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "AssemblyAI token HTTP {}",
                resp.status()
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid AssemblyAI JSON: {e}")))?;
        let token = body
            .get("token")
            .and_then(Value::as_str)
            .ok_or_else(|| OrchError::upstream("Missing token in AssemblyAI response"))?
            .to_string();

        Ok(TranscribeTokenResponseDto {
            token,
            expires_in_secs,
        })
    }

    pub async fn proxy_chat_completions(
        &self,
        user_id: &str,
        raw_body: GatewayChatCompletionsRequestDto,
    ) -> OrchResult<Response> {
        let model_id = raw_body.model.trim().to_string();
        let is_utility = model_id == UTILITY_MODEL_ID;
        let is_billed = !is_utility && is_billed_model(Some(&model_id));
        if !is_utility && !is_billed {
            return Err(OrchError::bad_request(format!(
                "Unsupported model: {model_id}"
            )));
        }
        if is_billed {
            self.budget.assert_available(user_id).await?;
        }

        let target_base = if is_utility {
            GEMINI_OPENAI_BASE_URL
        } else {
            NVIDIA_BASE_URL
        };
        let is_stream = raw_body.stream == Some(true);

        let mut payload = serde_json::to_value(&raw_body)
            .map_err(|e| OrchError::bad_request(format!("Invalid completion request: {e}")))?;
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("model".to_string(), Value::String(model_id.clone()));
            if is_stream && is_billed {
                obj.insert("stream_options".to_string(), json!({ "include_usage": true }));
            }
        }

        let max_attempts = if is_utility {
            self.config.gemini_api_keys.len().max(1)
        } else {
            1
        };
        let mut upstream_opt: Option<reqwest::Response> = None;
        for attempt in 0..max_attempts {
            let key = if is_utility {
                self.next_gemini_key()
            } else {
                self.config.nvidia_api_key.clone()
            };
            let resp = self
                .http
                .post(format!("{target_base}/chat/completions"))
                .bearer_auth(&key)
                .json(&payload)
                .send()
                .await
                .map_err(|e| OrchError::upstream(format!("Upstream completion failed: {e}")))?;

            let status = resp.status();
            if !is_utility
                || attempt + 1 == max_attempts
                || (status != StatusCode::TOO_MANY_REQUESTS && !status.is_server_error())
            {
                upstream_opt = Some(resp);
                break;
            }
        }

        let upstream = upstream_opt
            .ok_or_else(|| OrchError::upstream("No upstream completion response received"))?;
        let status = upstream.status();
        let content_type = upstream
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/json")
            .to_string();
        let upstream_is_sse = content_type
            .to_ascii_lowercase()
            .contains("text/event-stream");

        if !status.is_success() || !is_stream || !upstream_is_sse {
            let body_bytes = upstream
                .bytes()
                .await
                .map_err(|e| OrchError::upstream(format!("Upstream body read failed: {e}")))?;
            if status.is_success()
                && !upstream_is_sse
                && is_billed
                && let Ok(parsed) = serde_json::from_slice::<Value>(&body_bytes)
                && let Some(usage) = parsed.get("usage").and_then(Value::as_object)
            {
                let input = usage
                    .get("prompt_tokens")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                let output = usage
                    .get("completion_tokens")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                match self
                    .budget
                    .record_usage(user_id, input, output, None, Some(&model_id))
                    .await
                {
                    Ok(budget_status) => {
                        self.events.publish_user(user_id, |seq| {
                            UserEventDto::BudgetUpdated {
                                seq,
                                budget: budget_status,
                            }
                        });
                    }
                    Err(err) => self.report_err(&err.to_string(), "recordProxyUsage"),
                }
            }

            let mut resp = (status, body_bytes).into_response();
            if let Ok(ct) = HeaderValue::from_str(&content_type) {
                resp.headers_mut().insert(header::CONTENT_TYPE, ct);
            }
            return Ok(resp);
        }

        if !is_billed {
            let stream = upstream
                .bytes_stream()
                .map(|res| res.map_err(std::io::Error::other));
            let mut resp = Response::new(Body::from_stream(stream));
            *resp.status_mut() = status;
            resp.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/event-stream; charset=utf-8"),
            );
            resp.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
            resp.headers_mut()
                .insert("X-Accel-Buffering", HeaderValue::from_static("no"));
            return Ok(resp);
        }

        // Zero-copy SSE byte proxy while teeing usage chunks into BudgetService
        let (tx, rx) = tokio::sync::mpsc::channel::<Result<Bytes, std::io::Error>>(64);
        let budget = self.budget.clone();
        let events = Arc::clone(&self.events);
        let uid = user_id.to_string();
        let mid = model_id;
        let on_err = self.on_error.clone();

        tokio::spawn(async move {
            let mut byte_stream = upstream.bytes_stream();
            let mut line_buf = String::new();
            let mut last_usage: Option<(i64, i64)> = None;

            while let Some(chunk_res) = byte_stream.next().await {
                match chunk_res {
                    Ok(chunk) => {
                        let text = String::from_utf8_lossy(&chunk);
                        line_buf.push_str(&text);
                        while let Some(pos) = line_buf.find('\n') {
                            let line = line_buf[..pos].trim_end_matches('\r').to_string();
                            line_buf.drain(..=pos);
                            if let Some(json_str) = line.strip_prefix("data:") {
                                let trimmed = json_str.trim();
                                if !trimmed.is_empty()
                                    && trimmed != "[DONE]"
                                    && let Ok(val) = serde_json::from_str::<Value>(trimmed)
                                    && let Some(usage) = val.get("usage").and_then(Value::as_object)
                                {
                                    let pt = usage
                                        .get("prompt_tokens")
                                        .and_then(Value::as_i64)
                                        .unwrap_or(0);
                                    let ct = usage
                                        .get("completion_tokens")
                                        .and_then(Value::as_i64)
                                        .unwrap_or(0);
                                    last_usage = Some((pt, ct));
                                }
                            }
                        }
                        if tx.send(Ok(chunk)).await.is_err() {
                            break;
                        }
                    }
                    Err(e) => {
                        let _ = tx.send(Err(std::io::Error::other(e))).await;
                        break;
                    }
                }
            }

            if let Some((input, output)) = last_usage {
                match budget
                    .record_usage(&uid, input, output, None, Some(&mid))
                    .await
                {
                    Ok(status) => {
                        events.publish_user(&uid, |seq| UserEventDto::BudgetUpdated {
                            seq,
                            budget: status,
                        });
                    }
                    Err(err) => {
                        if let Some(cb) = on_err {
                            cb(&err.to_string(), "recordProxyStreamUsage");
                        }
                    }
                }
            }
        });

        let stream = tokio_stream_from_mpsc(rx);
        let mut resp = Response::new(Body::from_stream(stream));
        *resp.status_mut() = status;
        resp.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/event-stream; charset=utf-8"),
        );
        resp.headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        resp.headers_mut()
            .insert("X-Accel-Buffering", HeaderValue::from_static("no"));
        Ok(resp)
    }
}

fn tokio_stream_from_mpsc(
    mut rx: tokio::sync::mpsc::Receiver<Result<Bytes, std::io::Error>>,
) -> impl futures_util::Stream<Item = Result<Bytes, std::io::Error>> + Send + 'static {
    futures_util::stream::poll_fn(move |cx| rx.poll_recv(cx))
}

impl HarnessGatewayClient for CloudGateways {
    async fn web_search(&self, args: WebSearchArgsDto) -> OrchResult<WebSearchResponseDto> {
        self.web_search_impl(args).await
    }

    async fn get_composio_meta_tools(
        &self,
        user_id: &str,
    ) -> OrchResult<ComposioMetaToolsResponseDto> {
        self.get_composio_meta_tools_impl(user_id).await
    }

    async fn execute_composio_meta_tool(
        &self,
        user_id: &str,
        session_id: &str,
        tool_name: &str,
        arguments: Map<String, Value>,
    ) -> OrchResult<ComposioExecuteResponseDto> {
        self.execute_composio_meta_tool_impl(user_id, session_id, tool_name, arguments)
            .await
    }

    async fn list_connected_toolkits(&self, user_id: &str) -> OrchResult<Vec<String>> {
        let toolkits = self.list_toolkits(user_id).await?;
        Ok(toolkits
            .into_iter()
            .filter(|t| t.connected)
            .map(|t| t.name)
            .collect())
    }
}
