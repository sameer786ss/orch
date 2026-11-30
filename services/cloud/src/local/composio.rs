use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use axum::extract::State;
use axum::{Extension, Json};
use orch_protocol::models::{
    ConnectorAccountDto, ConnectorAccountsResponse, ConnectorConnectRequest, OkResponse,
    RedirectUrlResponse, ToolRouterExecuteRequest, ToolRouterExecuteResponse,
    ToolRouterSessionRequest, ToolRouterSessionResponse, ToolRouterToolDto,
};
use orchharness::connector_tools::client::{
    AccountWire, ComposioError, ComposioTransport, ConnectorCatalogEntry, ExecuteWire, SessionWire,
};
use reqwest::Method;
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
const EXECUTE_TIMEOUT_SECS: u64 = 120;
const PAGE_LIMIT: &str = "100";
const CATALOG_LIMIT: &str = "1000";
const MAX_SESSION_TOOL_PAGES: usize = 10;

#[derive(Deserialize)]
struct Page<T> {
    items: Vec<T>,
    #[serde(default)]
    next_cursor: Option<String>,
}

#[derive(Deserialize)]
struct AuthConfigItem {
    id: String,
    #[serde(default)]
    is_disabled: bool,
    toolkit: ToolkitRef,
}

#[derive(Deserialize)]
struct CreatedAuthConfig {
    auth_config: CreatedAuthConfigInner,
}

#[derive(Deserialize)]
struct CreatedAuthConfigInner {
    id: String,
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
struct RawSessionTool {
    slug: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(alias = "input_schema")]
    input_parameters: Value,
}

impl From<RawSessionTool> for ToolRouterToolDto {
    fn from(raw: RawSessionTool) -> Self {
        Self {
            slug: raw.slug,
            name: raw.name.unwrap_or_default(),
            description: raw.description.unwrap_or_default(),
            tags: raw.tags,
            input_parameters: raw.input_parameters,
        }
    }
}

#[derive(Deserialize)]
struct RawSessionExecuteResult {
    #[serde(default)]
    data: Value,
    #[serde(default)]
    error: Value,
    #[serde(default)]
    result_type: Option<String>,
    #[serde(default)]
    log_id: Option<String>,
    #[serde(default)]
    successful: Option<bool>,
}

impl From<RawSessionExecuteResult> for ToolRouterExecuteResponse {
    fn from(raw: RawSessionExecuteResult) -> Self {
        let error = match raw.error {
            Value::Null => None,
            Value::String(message) if message.trim().is_empty() => None,
            Value::String(message) => Some(message),
            other => Some(other.to_string()),
        };
        let successful = raw
            .successful
            .unwrap_or_else(|| raw.result_type.as_deref() == Some("completed"));
        Self {
            data: raw.data,
            error,
            result_type: raw.result_type,
            log_id: raw.log_id,
            successful,
        }
    }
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
        .unwrap_or("COMPOSIO_ERROR");
    let message = if matches!(status, 400 | 404 | 408 | 413 | 422 | 429) {
        error
            .and_then(|error| {
                error
                    .get("message")
                    .and_then(Value::as_str)
                    .or_else(|| error.as_str())
            })
            .unwrap_or("Composio request failed")
    } else {
        "The connector service returned an error. Please retry."
    };
    ApiError::upstream(status, message).with_code(code)
}

async fn call_base<T: DeserializeOwned>(
    state: &ServerState,
    base: &str,
    method: Method,
    path: &str,
    query: &[(&str, String)],
    body: Option<Value>,
    timeout_secs: u64,
) -> ApiResult<T> {
    let mut request = state
        .http
        .request(method, format!("{base}{path}"))
        .header("x-api-key", &state.config.composio.api_key)
        .query(query)
        .timeout(Duration::from_secs(timeout_secs));
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request
        .send()
        .await
        .map_err(|error| ApiError::unreachable(SERVICE, error))?;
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

async fn call<T: DeserializeOwned>(
    state: &ServerState,
    method: Method,
    path: &str,
    query: &[(&str, String)],
    body: Option<Value>,
    timeout_secs: u64,
) -> ApiResult<T> {
    call_base(
        state,
        config::COMPOSIO_API_BASE,
        method,
        path,
        query,
        body,
        timeout_secs,
    )
    .await
}

async fn auth_config_map(state: &ServerState) -> ApiResult<Arc<HashMap<String, String>>> {
    let state_bg = state.clone();
    state
        .connector_auth_configs_cache
        .try_get_with((), async move {
            let page: Page<AuthConfigItem> = call(
                &state_bg,
                Method::GET,
                "/auth_configs",
                &[("limit", CATALOG_LIMIT.to_string())],
                None,
                LIST_TIMEOUT_SECS,
            )
            .await?;
            let mut map = HashMap::with_capacity(page.items.len());
            for item in page.items {
                if item.is_disabled {
                    continue;
                }
                let slug = item.toolkit.slug.trim().to_ascii_lowercase();
                if !slug.is_empty() {
                    map.entry(slug).or_insert(item.id);
                }
            }
            Ok::<_, ApiError>(Arc::new(map))
        })
        .await
        .map_err(|err| {
            Arc::try_unwrap(err).unwrap_or_else(|e| ApiError::upstream(e.status.as_u16(), e.message()))
        })
}

async fn ensure_auth_config_id(state: &ServerState, toolkit: &str) -> ApiResult<String> {
    let existing = auth_config_map(state).await?;
    if let Some(id) = existing.get(toolkit) {
        return Ok(id.clone());
    }
    let catalog = catalog_entries(state).await?;
    if !catalog.iter().any(|entry| entry.id == toolkit) {
        return Err(ApiError::bad_request("Unknown connector").with_code("UNKNOWN_CONNECTOR"));
    }
    let created: CreatedAuthConfig = call(
        state,
        Method::POST,
        "/auth_configs",
        &[],
        Some(json!({
            "toolkit": { "slug": toolkit },
            "auth_config": { "type": "use_composio_managed_auth" }
        })),
        LIST_TIMEOUT_SECS,
    )
    .await?;
    state.connector_auth_configs_cache.invalidate(&()).await;
    Ok(created.auth_config.id)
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
                Method::GET,
                "/toolkits",
                &[
                    ("managed_by", "composio".to_string()),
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
        .map_err(|err| Arc::try_unwrap(err).unwrap_or_else(|e| ApiError::upstream(e.status.as_u16(), e.message())))?;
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
        Method::GET,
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
) -> ApiResult<Arc<Vec<AccountWire>>> {
    let state_bg = state.clone();
    let uid = user_id.to_string();
    state
        .connector_accounts_cache
        .try_get_with(user_id.to_string(), async move {
            let accounts: Vec<AccountWire> = fetch_active_accounts(&state_bg, &uid)
                .await?
                .into_iter()
                .map(|account| AccountWire {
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
    let accounts: Vec<ConnectorAccountDto> = cached
        .iter()
        .map(|account| ConnectorAccountDto {
            id: account.id.clone(),
            toolkit: account.toolkit.clone(),
            status: account.status.clone(),
        })
        .collect();
    Ok(Json(ConnectorAccountsResponse { accounts }))
}

fn callback_url_for_platform(base: &str, platform: Option<&str>) -> String {
    let Some(plat) = platform.map(str::trim).filter(|p| p.eq_ignore_ascii_case("mobile")) else {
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
    let auth_config_id = ensure_auth_config_id(&state, &toolkit).await?;
    let callback_url =
        callback_url_for_platform(&state.config.composio.callback_url, request.platform.as_deref());
    let link: Link = call(
        &state,
        Method::POST,
        "/connected_accounts/link",
        &[],
        Some(json!({
            "auth_config_id": auth_config_id,
            "user_id": user.id,
            "callback_url": callback_url,
        })),
        LIST_TIMEOUT_SECS,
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
    if account_id.is_empty()
        || !account_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        return Err(ApiError::bad_request("Invalid account id").with_code("BAD_ACCOUNT"));
    }
    let owned: Page<ConnectedAccount> = call(
        &state,
        Method::GET,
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
        Method::DELETE,
        &format!("/connected_accounts/{account_id}"),
        &[],
        None,
        LIST_TIMEOUT_SECS,
    )
    .await?;
    state.connector_accounts_cache.invalidate(&user.id).await;
    Ok(Json(OkResponse { ok: true }))
}

async fn create_tool_router_session(
    state: &ServerState,
    user_id: &str,
    platform: Option<&str>,
) -> ApiResult<ToolRouterSessionResponse> {
    let callback_url =
        callback_url_for_platform(&state.config.composio.callback_url, platform);
    let created: RawSessionCreate = call_base(
        state,
        config::COMPOSIO_V31_API_BASE,
        Method::POST,
        "/tool_router/session",
        &[],
        Some(json!({
            "user_id": user_id,
            "manage_connections": {
                "enabled": true,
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
    let mut tools = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..MAX_SESSION_TOOL_PAGES {
        let mut query = vec![("limit", PAGE_LIMIT.to_string())];
        if let Some(next) = cursor.take() {
            query.push(("cursor", next));
        }
        let page: Page<RawSessionTool> = call_base(
            state,
            config::COMPOSIO_V31_API_BASE,
            Method::GET,
            &format!("/tool_router/session/{}/tools", created.session_id),
            &query,
            None,
            SESSION_TIMEOUT_SECS,
        )
        .await?;
        tools.extend(page.items.into_iter().map(Into::into));
        match page.next_cursor.filter(|c| !c.trim().is_empty()) {
            Some(next) => cursor = Some(next),
            None => break,
        }
    }
    Ok(ToolRouterSessionResponse {
        session_id: created.session_id,
        tools,
    })
}

#[utoipa::path(
    post,
    path = "/composio/session",
    request_body = ToolRouterSessionRequest,
    responses((status = 200, body = ToolRouterSessionResponse))
)]
pub async fn create_session(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiJson(request): ApiJson<ToolRouterSessionRequest>,
) -> ApiResult<Json<ToolRouterSessionResponse>> {
    let session =
        create_tool_router_session(&state, &user.id, request.platform.as_deref()).await?;
    Ok(Json(session))
}

async fn execute_tool_router_tool(
    state: &ServerState,
    user_id: &str,
    session_id: &str,
    tool_slug: &str,
    arguments: Value,
) -> ApiResult<ToolRouterExecuteResponse> {
    if !is_safe_identifier(session_id) {
        return Err(ApiError::bad_request("Invalid session id").with_code("BAD_SESSION"));
    }
    if !is_safe_identifier(tool_slug) {
        return Err(ApiError::bad_request("Invalid tool slug").with_code("BAD_SLUG"));
    }
    let result: RawSessionExecuteResult = call_base(
        state,
        config::COMPOSIO_V31_API_BASE,
        Method::POST,
        &format!("/tool_router/session/{session_id}/execute"),
        &[],
        Some(json!({
            "tool_slug": tool_slug,
            "arguments": arguments,
        })),
        EXECUTE_TIMEOUT_SECS,
    )
    .await?;
    if tool_slug == "COMPOSIO_MANAGE_CONNECTIONS" {
        state.connector_accounts_cache.invalidate(user_id).await;
    }
    Ok(result.into())
}

#[utoipa::path(
    post,
    path = "/composio/session/{id}/execute",
    params(("id" = String, Path, description = "Tool Router session ID")),
    request_body = ToolRouterExecuteRequest,
    responses((status = 200, body = ToolRouterExecuteResponse))
)]
pub async fn execute_session_tool(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiPath(session_id): ApiPath<String>,
    ApiJson(request): ApiJson<ToolRouterExecuteRequest>,
) -> ApiResult<Json<ToolRouterExecuteResponse>> {
    let res = execute_tool_router_tool(
        &state,
        &user.id,
        &session_id,
        &request.tool_slug,
        Value::Object(request.arguments),
    )
    .await?;
    Ok(Json(res))
}

fn map_api_err(err: ApiError) -> ComposioError {
    let code = err
        .body
        .get("code")
        .and_then(Value::as_str)
        .map(str::to_string);
    ComposioError::Rejected {
        status: err.status.as_u16(),
        code,
        message: err.message().to_string(),
    }
}

#[derive(Clone)]
pub struct InProcessComposioTransport {
    pub state: ServerState,
    pub user_id: String,
}

#[async_trait]
impl ComposioTransport for InProcessComposioTransport {
    async fn catalog(&self) -> Result<Vec<ConnectorCatalogEntry>, ComposioError> {
        catalog_entries(&self.state).await.map_err(map_api_err)
    }

    async fn accounts(&self) -> Result<Vec<AccountWire>, ComposioError> {
        let cached = cached_active_accounts(&self.state, &self.user_id)
            .await
            .map_err(map_api_err)?;
        Ok((*cached).clone())
    }

    async fn connect(&self, _toolkit: &str) -> Result<String, ComposioError> {
        Err(ComposioError::Rejected {
            status: 400,
            code: Some("LOCAL_ONLY".to_string()),
            message: "Connector linking must be performed from the client.".to_string(),
        })
    }

    async fn disconnect(&self, _account_id: &str) -> Result<(), ComposioError> {
        Err(ComposioError::Rejected {
            status: 400,
            code: Some("LOCAL_ONLY".to_string()),
            message: "Connector unlinking must be performed from the client.".to_string(),
        })
    }

    async fn create_session(&self, platform: Option<&str>) -> Result<SessionWire, ComposioError> {
        create_tool_router_session(&self.state, &self.user_id, platform)
            .await
            .map_err(map_api_err)
    }

    async fn execute_session_tool(
        &self,
        session_id: &str,
        tool_slug: &str,
        arguments: Value,
    ) -> Result<ExecuteWire, ComposioError> {
        execute_tool_router_tool(&self.state, &self.user_id, session_id, tool_slug, arguments)
            .await
            .map_err(map_api_err)
    }
}
