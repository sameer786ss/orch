use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::{Extension, Json};
use moka::future::Cache;
use orch_core::tools::{ConnectorAction, ConnectorArgs};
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
const EXECUTE_TIMEOUT_SECS: u64 = 60;
const PAGE_LIMIT: &str = "100";
const CATALOG_LIMIT: &str = "1000";
const CATALOG_TTL_SECS: u64 = 300;
const ACCOUNTS_TTL_SECS: u64 = 30;
const SESSION_TTL_SECS: u64 = 7200;

pub type ConnectorCatalogCache = Cache<(), Arc<Vec<ConnectorCatalogEntry>>>;
pub type ConnectorAccountsCache = Cache<String, Arc<Vec<ConnectorAccountDto>>>;
pub type ComposioSessionCache = Cache<(String, String), String>;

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

pub fn new_session_cache() -> ComposioSessionCache {
    Cache::builder()
        .max_capacity(4_096)
        .time_to_live(Duration::from_secs(SESSION_TTL_SECS))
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
struct RawSessionCreate {
    session_id: String,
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

fn normalize_platform(platform: Option<&str>) -> &'static str {
    match platform.map(str::trim) {
        Some(p) if p.eq_ignore_ascii_case("mobile") => "mobile",
        Some(p) if p.eq_ignore_ascii_case("web") => "web",
        _ => "desktop",
    }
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

async fn get_or_create_session(
    state: &ServerState,
    user_id: &str,
    platform: Option<&str>,
) -> ApiResult<String> {
    let plat = normalize_platform(platform);
    let key = (user_id.to_string(), plat.to_string());
    if let Some(session_id) = state.composio_sessions.get(&key).await {
        return Ok(session_id);
    }
    let callback_url = callback_url_for_platform(&state.config.composio.callback_url, Some(plat));
    let created = create_raw_session(state, user_id, &callback_url).await?;
    state
        .composio_sessions
        .insert(key, created.session_id.clone())
        .await;
    Ok(created.session_id)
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
    let session_id = get_or_create_session(&state, &user.id, request.platform.as_deref()).await?;
    let link: Link = call(
        &state,
        ReqMethod::POST,
        &format!("/tool_router/session/{session_id}/link"),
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

fn build_meta_payload(args: &ConnectorArgs) -> Value {
    match args.action {
        ConnectorAction::Search => {
            let mut query_item = json!({
                "use_case": args.query.as_deref().unwrap_or_default(),
            });
            if let Some(ref toolkits) = args.toolkits
                && !toolkits.is_empty()
            {
                query_item["toolkits"] = json!(toolkits);
            }
            json!({
                "slug": "COMPOSIO_SEARCH_TOOLS",
                "arguments": {
                    "queries": [query_item]
                }
            })
        }
        ConnectorAction::Schema => json!({
            "slug": "COMPOSIO_GET_TOOL_SCHEMAS",
            "arguments": {
                "tool_slugs": args.tool_slugs.as_deref().unwrap_or(&[])
            }
        }),
        ConnectorAction::Execute => {
            let items: Vec<Value> = args
                .tools
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .map(|t| {
                    json!({
                        "tool_slug": t.tool_slug,
                        "arguments": if t.arguments.is_null() { json!({}) } else { t.arguments.clone() },
                    })
                })
                .collect();
            json!({
                "slug": "COMPOSIO_MULTI_EXECUTE_TOOL",
                "arguments": {
                    "tools": items
                }
            })
        }
        ConnectorAction::Connect => json!({
            "slug": "COMPOSIO_MANAGE_CONNECTIONS",
            "arguments": {
                "toolkits": args.toolkits.as_deref().unwrap_or(&[])
            }
        }),
    }
}

pub async fn execute_connector(
    state: &ServerState,
    user_id: &str,
    args: ConnectorArgs,
    platform: Option<&str>,
) -> ApiResult<Value> {
    let plat = normalize_platform(platform);
    let session_id = get_or_create_session(state, user_id, Some(plat)).await?;
    let payload = build_meta_payload(&args);
    let result: ApiResult<Value> = call(
        state,
        ReqMethod::POST,
        &format!("/tool_router/session/{session_id}/execute_meta"),
        &[],
        Some(payload.clone()),
        EXECUTE_TIMEOUT_SECS,
    )
    .await;

    let value = match result {
        Ok(v) => v,
        Err(err) if matches!(err.status.as_u16(), 404 | 410) => {
            let key = (user_id.to_string(), plat.to_string());
            state.composio_sessions.invalidate(&key).await;
            let fresh_id = get_or_create_session(state, user_id, Some(plat)).await?;
            call(
                state,
                ReqMethod::POST,
                &format!("/tool_router/session/{fresh_id}/execute_meta"),
                &[],
                Some(payload),
                EXECUTE_TIMEOUT_SECS,
            )
            .await?
        }
        Err(err) => return Err(err),
    };

    if args.action == ConnectorAction::Connect {
        state.connector_accounts_cache.invalidate(user_id).await;
    }

    Ok(value)
}

#[derive(Deserialize)]
pub struct ConnectorToolRequest {
    #[serde(flatten)]
    pub args: ConnectorArgs,
    #[serde(default)]
    pub platform: Option<String>,
}

pub async fn tool_execute(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiJson(req): ApiJson<ConnectorToolRequest>,
) -> ApiResult<Json<Value>> {
    let value = execute_connector(&state, &user.id, req.args, req.platform.as_deref()).await?;
    Ok(Json(value))
}
