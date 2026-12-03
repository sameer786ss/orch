use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method};
use axum::response::Response;
use axum::{Extension, Json};
use moka::future::Cache;
use orch_core::wire::models::{
    ConnectorAccountDto, ConnectorAccountsResponse, ConnectorCatalogEntry,
    ConnectorConnectRequest, OkResponse, RedirectUrlResponse,
};
use reqwest::Method as ReqMethod;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::shared::auth::VerifiedUser;
use crate::shared::config;
use crate::shared::error::{ApiError, ApiResult};
use crate::shared::extract::{ApiJson, ApiPath};
use crate::state::ServerState;

const SERVICE: &str = "The connector service";
const LIST_TIMEOUT_SECS: u64 = 20;
const SESSION_TIMEOUT_SECS: u64 = 30;
const PAGE_LIMIT: &str = "100";
const CATALOG_LIMIT: &str = "1000";
const CATALOG_TTL_SECS: u64 = 300;
const ACCOUNTS_TTL_SECS: u64 = 30;
const MCP_SESSION_TTL_SECS: u64 = 7200;

pub type ConnectorCatalogCache = Cache<(), Arc<Vec<ConnectorCatalogEntry>>>;
pub type ConnectorAccountsCache = Cache<String, Arc<Vec<ConnectorAccountDto>>>;
pub type ComposioMcpSessionCache = Cache<String, CachedMcpSession>;

#[derive(Clone)]
pub struct CachedMcpSession {
    pub user_id: String,
    pub url: String,
    pub headers: HashMap<String, String>,
}

pub fn new_catalog_cache() -> ConnectorCatalogCache {
    Cache::builder()
        .time_to_live(Duration::from_secs(CATALOG_TTL_SECS))
        .build()
}

pub fn new_accounts_cache() -> ConnectorAccountsCache {
    Cache::builder()
        .max_capacity(4_096)
        .time_to_live(Duration::from_secs(ACCOUNTS_TTL_SECS))
        .build()
}

pub fn new_mcp_session_cache() -> ComposioMcpSessionCache {
    Cache::builder()
        .max_capacity(4_096)
        .time_to_live(Duration::from_secs(MCP_SESSION_TTL_SECS))
        .build()
}

#[derive(Deserialize)]
struct Page<T> {
    items: Vec<T>,
}

#[derive(Deserialize)]
struct ConnectedAccount {
    id: String,
    status: String,
    #[serde(default)]
    is_disabled: bool,
    toolkit: ToolkitRef,
}

#[derive(Deserialize)]
struct ToolkitRef {
    slug: String,
}

#[derive(Deserialize, Default)]
struct ToolkitCategory {
    #[serde(default)]
    name: String,
    #[serde(default)]
    slug: String,
}

#[derive(Deserialize, Default)]
struct ToolkitMeta {
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    logo: Option<String>,
    #[serde(default)]
    categories: Vec<ToolkitCategory>,
    #[serde(default)]
    tools_count: u32,
}

#[derive(Deserialize)]
struct ToolkitWire {
    #[serde(default)]
    slug: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    no_auth: bool,
    #[serde(default)]
    composio_managed_auth_schemes: Vec<String>,
    #[serde(default)]
    meta: ToolkitMeta,
}

#[derive(Deserialize)]
struct RawSessionMcp {
    #[serde(default)]
    url: String,
    #[serde(default)]
    headers: HashMap<String, String>,
}

#[derive(Deserialize)]
struct RawSessionCreate {
    session_id: String,
    #[serde(default)]
    mcp: Option<RawSessionMcp>,
}

#[derive(Deserialize)]
struct Link {
    redirect_url: String,
}

fn failure(status: u16, detail: &str) -> ApiError {
    tracing::warn!(status, detail, "connector request failed");
    let parsed: Option<Value> = serde_json::from_str(detail).ok();
    let error = parsed.as_ref().and_then(|value| value.get("error"));
    let code = error
        .and_then(|error| error.get("slug"))
        .and_then(Value::as_str)
        .unwrap_or("CONNECTOR_ERROR");
    let message = if matches!(status, 400 | 404 | 408 | 413 | 422 | 429) {
        error
            .and_then(|error| {
                error
                    .get("message")
                    .and_then(Value::as_str)
                    .or_else(|| error.as_str())
            })
            .unwrap_or("Connector request failed")
    } else {
        "The connector service returned an error. Please retry."
    };
    ApiError::upstream(status, message).with_code(code)
}

async fn call<T: DeserializeOwned>(
    state: &ServerState,
    method: ReqMethod,
    path: &str,
    query: &[(&str, String)],
    body: Option<Value>,
    timeout_secs: u64,
) -> ApiResult<T> {
    let mut request = state
        .retrying_http
        .request(method, format!("{}{path}", config::COMPOSIO_API_BASE))
        .header("x-api-key", &state.config.composio.api_key)
        .query(query)
        .timeout(Duration::from_secs(timeout_secs));
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request
        .send()
        .await
        .map_err(|error| ApiError::unreachable_mw(SERVICE, error))?;
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(failure(status.as_u16(), &detail));
    }
    response
        .json()
        .await
        .map_err(|error| ApiError::unreachable(SERVICE, error))
}

fn is_safe_identifier(value: &str) -> bool {
    !value.is_empty()
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
}

fn extract_category(wire: &ToolkitWire) -> String {
    wire.meta
        .categories
        .iter()
        .find_map(|c| {
            let name = c.name.trim();
            if !name.is_empty() {
                Some(name)
            } else {
                let slug = c.slug.trim();
                (!slug.is_empty()).then_some(slug)
            }
        })
        .unwrap_or_default()
        .to_string()
}

async fn catalog_entries(state: &ServerState) -> ApiResult<Vec<ConnectorCatalogEntry>> {
    let state_bg = state.clone();
    let cached = state
        .connector_catalog_cache
        .try_get_with((), async move {
            let page: Page<ToolkitWire> = call(
                &state_bg,
                ReqMethod::GET,
                "/toolkits",
                &[
                    ("type", "native".to_string()),
                    ("limit", CATALOG_LIMIT.to_string()),
                ],
                None,
                LIST_TIMEOUT_SECS,
            )
            .await?;
            let mut entries: Vec<ConnectorCatalogEntry> = page
                .items
                .into_iter()
                .filter(|wire| {
                    !wire.no_auth
                        && !wire.composio_managed_auth_schemes.is_empty()
                        && wire.meta.tools_count > 0
                })
                .filter_map(|wire| {
                    let id = wire.slug.trim().to_ascii_lowercase();
                    if id.is_empty() {
                        return None;
                    }
                    let name = wire.name.trim().to_string();
                    let description = wire
                        .meta
                        .description
                        .as_deref()
                        .unwrap_or_default()
                        .trim()
                        .to_string();
                    let category = extract_category(&wire);
                    let icon_url = wire
                        .meta
                        .logo
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());
                    Some(ConnectorCatalogEntry {
                        id,
                        name,
                        description,
                        category,
                        icon_url,
                        tool_count: wire.meta.tools_count,
                    })
                })
                .collect();
            entries.sort_by(|a, b| a.name.cmp(&b.name));
            Ok::<_, ApiError>(Arc::new(entries))
        })
        .await
        .map_err(|err| {
            Arc::try_unwrap(err)
                .unwrap_or_else(|e| ApiError::upstream(e.status.as_u16(), e.message()))
        })?;
    Ok((*cached).clone())
}

#[utoipa::path(
    get,
    path = "/composio/catalog",
    responses((status = 200, body = [ConnectorCatalogEntry]))
)]
pub async fn catalog(State(state): State<ServerState>) -> ApiResult<Json<Vec<ConnectorCatalogEntry>>> {
    Ok(Json(catalog_entries(&state).await?))
}

async fn fetch_active_accounts(
    state: &ServerState,
    user_id: &str,
) -> ApiResult<Vec<ConnectedAccount>> {
    let page: Page<ConnectedAccount> = call(
        state,
        ReqMethod::GET,
        "/connected_accounts",
        &[
            ("user_ids", user_id.to_string()),
            ("limit", PAGE_LIMIT.to_string()),
            ("statuses", "ACTIVE".to_string()),
        ],
        None,
        LIST_TIMEOUT_SECS,
    )
    .await?;
    Ok(page
        .items
        .into_iter()
        .filter(|account| !account.is_disabled)
        .collect())
}

async fn cached_active_accounts(
    state: &ServerState,
    user_id: &str,
) -> ApiResult<Arc<Vec<ConnectorAccountDto>>> {
    let state_bg = state.clone();
    let uid = user_id.to_string();
    state
        .connector_accounts_cache
        .try_get_with(user_id.to_string(), async move {
            let accounts: Vec<ConnectorAccountDto> = fetch_active_accounts(&state_bg, &uid)
                .await?
                .into_iter()
                .map(|account| ConnectorAccountDto {
                    id: account.id,
                    toolkit: account.toolkit.slug,
                    status: account.status,
                })
                .collect();
            Ok::<_, ApiError>(Arc::new(accounts))
        })
        .await
        .map_err(|err| {
            Arc::try_unwrap(err)
                .unwrap_or_else(|e| ApiError::upstream(e.status.as_u16(), e.message()))
        })
}

#[utoipa::path(
    get,
    path = "/composio/accounts",
    responses((status = 200, body = ConnectorAccountsResponse))
)]
pub async fn accounts(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
) -> ApiResult<Json<ConnectorAccountsResponse>> {
    let cached = cached_active_accounts(&state, &user.id).await?;
    Ok(Json(ConnectorAccountsResponse {
        accounts: (*cached).clone(),
    }))
}

fn callback_url_for_platform(base: &str, platform: Option<&str>) -> String {
    let Some(plat) = platform
        .map(str::trim)
        .filter(|p| p.eq_ignore_ascii_case("mobile") || p.eq_ignore_ascii_case("web"))
    else {
        return base.to_string();
    };
    match reqwest::Url::parse(base) {
        Ok(mut url) => {
            url.query_pairs_mut()
                .append_pair("platform", &plat.to_ascii_lowercase());
            url.to_string()
        }
        Err(_) => base.to_string(),
    }
}

#[utoipa::path(
    post,
    path = "/composio/connect",
    request_body = ConnectorConnectRequest,
    responses((status = 200, body = RedirectUrlResponse))
)]
pub async fn connect(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiJson(request): ApiJson<ConnectorConnectRequest>,
) -> ApiResult<Json<RedirectUrlResponse>> {
    let toolkit = request.toolkit.trim().to_ascii_lowercase();
    let catalog = catalog_entries(&state).await?;
    if !catalog.iter().any(|entry| entry.id == toolkit) {
        return Err(ApiError::bad_request("Unknown connector").with_code("UNKNOWN_CONNECTOR"));
    }
    let callback_url =
        callback_url_for_platform(&state.config.composio.callback_url, request.platform.as_deref());
    let created = create_raw_session(&state, &user.id, &callback_url).await?;
    let link: Link = call(
        &state,
        ReqMethod::POST,
        &format!("/tool_router/session/{}/link", created.session_id),
        &[],
        Some(json!({
            "toolkit": toolkit,
            "callback_url": callback_url,
        })),
        SESSION_TIMEOUT_SECS,
    )
    .await?;
    state.connector_accounts_cache.invalidate(&user.id).await;
    Ok(Json(RedirectUrlResponse {
        redirect_url: link.redirect_url,
    }))
}

#[utoipa::path(
    delete,
    path = "/composio/accounts/{id}",
    params(("id" = String, Path, description = "Connected account ID")),
    responses((status = 200, body = OkResponse))
)]
pub async fn disconnect(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiPath(account_id): ApiPath<String>,
) -> ApiResult<Json<OkResponse>> {
    if !is_safe_identifier(&account_id) {
        return Err(ApiError::bad_request("Invalid account id").with_code("BAD_ACCOUNT"));
    }
    let owned: Page<ConnectedAccount> = call(
        &state,
        ReqMethod::GET,
        "/connected_accounts",
        &[
            ("user_ids", user.id.clone()),
            ("limit", PAGE_LIMIT.to_string()),
        ],
        None,
        LIST_TIMEOUT_SECS,
    )
    .await?;
    if !owned.items.iter().any(|account| account.id == account_id) {
        return Err(ApiError::not_found("Unknown account").with_code("UNKNOWN_ACCOUNT"));
    }
    let _: Value = call(
        &state,
        ReqMethod::DELETE,
        &format!("/connected_accounts/{account_id}"),
        &[],
        None,
        LIST_TIMEOUT_SECS,
    )
    .await?;
    state.connector_accounts_cache.invalidate(&user.id).await;
    Ok(Json(OkResponse { ok: true }))
}

async fn create_raw_session(
    state: &ServerState,
    user_id: &str,
    callback_url: &str,
) -> ApiResult<RawSessionCreate> {
    let created: RawSessionCreate = call(
        state,
        ReqMethod::POST,
        "/tool_router/session",
        &[],
        Some(json!({
            "user_id": user_id,
            "manage_connections": {
                "enable": true,
                "callback_url": callback_url,
                "enable_connection_removal": true,
            },
            "sandbox": {
                "enable": false,
            },
            "proxy_execute": {
                "enable": false,
            },
        })),
        SESSION_TIMEOUT_SECS,
    )
    .await?;
    if !is_safe_identifier(&created.session_id) {
        return Err(ApiError::bad_gateway(
            "The connector service returned an invalid session identifier.",
        ));
    }
    Ok(created)
}

pub async fn create_mcp_session_raw(
    state: &ServerState,
    user_id: &str,
    platform: Option<&str>,
) -> ApiResult<(String, String, HashMap<String, String>)> {
    let callback_url =
        callback_url_for_platform(&state.config.composio.callback_url, platform);
    let created = create_raw_session(state, user_id, &callback_url).await?;
    let mcp = created.mcp.ok_or_else(|| {
        ApiError::bad_gateway("The connector service did not return an MCP endpoint.")
    })?;
    let url = mcp.url.trim().to_string();
    if url.is_empty() {
        return Err(ApiError::bad_gateway(
            "The connector service returned an empty MCP endpoint URL.",
        ));
    }
    let mut headers = mcp.headers;
    if !headers.keys().any(|k| k.eq_ignore_ascii_case("x-api-key")) {
        headers.insert(
            "x-api-key".to_string(),
            state.config.composio.api_key.clone(),
        );
    }
    Ok((created.session_id, url, headers))
}

pub async fn mcp_proxy(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiPath(session_id): ApiPath<String>,
    method: Method,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Response> {
    if !is_safe_identifier(&session_id) {
        return Err(ApiError::bad_request("Invalid session id").with_code("BAD_SESSION"));
    }
    let cached = state
        .composio_mcp_sessions
        .get(&session_id)
        .await
        .filter(|entry| entry.user_id == user.id)
        .ok_or_else(|| ApiError::not_found("Unknown MCP session"))?;
    let called_tool = if method == Method::POST {
        super::jsonrpc_tool_call_name(&body)
    } else {
        None
    };
    let mut extra = Vec::with_capacity(cached.headers.len());
    for (k, v) in &cached.headers {
        let name = HeaderName::from_bytes(k.as_bytes())
            .map_err(|_| ApiError::bad_gateway("Invalid MCP header name"))?;
        let val = HeaderValue::from_str(v)
            .map_err(|_| ApiError::bad_gateway("Invalid MCP header value"))?;
        extra.push((name, val));
    }
    let resp = super::proxy_mcp(
        &state.streaming_http,
        SERVICE,
        &cached.url,
        extra,
        method,
        &headers,
        body,
    )
    .await?;
    if called_tool.as_deref() == Some("COMPOSIO_MANAGE_CONNECTIONS") && resp.status().is_success() {
        state.connector_accounts_cache.invalidate(&user.id).await;
    }
    Ok(resp)
}
