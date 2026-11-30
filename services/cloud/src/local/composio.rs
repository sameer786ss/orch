use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use axum::extract::State;
use axum::{Extension, Json};
use orch_protocol::models::{
    ConnectorAccountDto, ConnectorAccountsResponse, ConnectorConnectRequest,
    ConnectorExecuteRequest, ConnectorExecuteResponse, ConnectorToolDto, ConnectorToolsResponse,
    OkResponse, RedirectUrlResponse,
};
use orchharness::connector_tools::client::{
    AccountWire, ComposioError, ComposioTransport, ConnectorCatalogEntry, ExecuteWire, ToolWire,
};
use reqwest::Method;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::shared::auth::VerifiedUser;
use crate::shared::config;
use crate::shared::error::{ApiError, ApiResult};
use crate::shared::extract::{ApiJson, ApiPath, ApiQuery};
use crate::state::ServerState;

const SERVICE: &str = "The connector service";
const LIST_TIMEOUT_SECS: u64 = 20;
const TOOLS_TIMEOUT_SECS: u64 = 30;
const EXECUTE_TIMEOUT_SECS: u64 = 120;
const PAGE_LIMIT: &str = "100";
const CATALOG_LIMIT: &str = "1000";

#[derive(Deserialize)]
struct Page<T> {
    items: Vec<T>,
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
struct RawTool {
    slug: String,
    description: Option<String>,
    version: String,
    #[serde(default)]
    is_deprecated: bool,
    #[serde(default)]
    tags: Vec<String>,
    input_parameters: Value,
}

impl From<RawTool> for ConnectorToolDto {
    fn from(raw: RawTool) -> Self {
        Self {
            slug: raw.slug,
            description: raw.description.unwrap_or_default(),
            version: raw.version,
            is_deprecated: raw.is_deprecated,
            tags: raw.tags,
            input_parameters: raw.input_parameters,
        }
    }
}

#[derive(Deserialize)]
struct RawExecuteResult {
    #[serde(default)]
    data: Value,
    #[serde(default)]
    error: Value,
    #[serde(default)]
    successful: bool,
}

impl From<RawExecuteResult> for ConnectorExecuteResponse {
    fn from(raw: RawExecuteResult) -> Self {
        let error = match raw.error {
            Value::Null => None,
            Value::String(message) if message.trim().is_empty() => None,
            Value::String(message) => Some(message),
            other => Some(other.to_string()),
        };
        Self {
            data: raw.data,
            error,
            successful: raw.successful,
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

async fn call<T: DeserializeOwned>(
    state: &ServerState,
    method: Method,
    path: &str,
    query: &[(&str, String)],
    body: Option<Value>,
    timeout_secs: u64,
) -> ApiResult<T> {
    let mut request = state
        .http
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

fn is_supported_slug(catalog: &[ConnectorCatalogEntry], slug: &str) -> bool {
    slug.chars()
        .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
        && slug.split_once('_').is_some_and(|(prefix, rest)| {
            !rest.is_empty()
                && catalog
                    .iter()
                    .any(|entry| entry.id.eq_ignore_ascii_case(prefix))
        })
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

#[derive(Deserialize)]
pub struct ToolsQuery {
    #[serde(default)]
    toolkit: Option<String>,
}

async fn fetch_toolkit_tools(state: &ServerState, toolkit: &str) -> ApiResult<Vec<ConnectorToolDto>> {
    let catalog = catalog_entries(state).await?;
    let key = toolkit.trim().to_ascii_lowercase();
    if !catalog.iter().any(|entry| entry.id == key) {
        return Err(ApiError::bad_request("Unknown connector").with_code("UNKNOWN_CONNECTOR"));
    }
    let page: Page<RawTool> = call(
        state,
        Method::GET,
        "/tools",
        &[
            ("toolkit_slug", key),
            ("important", "true".to_string()),
            ("toolkit_versions", "latest".to_string()),
            ("limit", PAGE_LIMIT.to_string()),
        ],
        None,
        TOOLS_TIMEOUT_SECS,
    )
    .await?;
    Ok(page.items.into_iter().map(Into::into).collect())
}

#[utoipa::path(
    get,
    path = "/composio/tools",
    params(("toolkit" = String, Query, description = "Connector toolkit slug")),
    responses((status = 200, body = ConnectorToolsResponse))
)]
pub async fn tools(
    State(state): State<ServerState>,
    ApiQuery(query): ApiQuery<ToolsQuery>,
) -> ApiResult<Json<ConnectorToolsResponse>> {
    let toolkit = query
        .toolkit
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            ApiError::bad_request("toolkit query parameter is required").with_code("BAD_QUERY")
        })?;
    let items = fetch_toolkit_tools(&state, toolkit).await?;
    Ok(Json(ConnectorToolsResponse { tools: items }))
}

async fn execute_tool(
    state: &ServerState,
    user_id: &str,
    slug: &str,
    version: &str,
    arguments: Value,
) -> ApiResult<ConnectorExecuteResponse> {
    let catalog = catalog_entries(state).await?;
    if !is_supported_slug(&catalog, slug) {
        return Err(ApiError::bad_request("Unsupported tool").with_code("BAD_SLUG"));
    }
    if version.is_empty() {
        return Err(ApiError::bad_request("version is required").with_code("BAD_VERSION"));
    }
    let result: RawExecuteResult = call(
        state,
        Method::POST,
        &format!("/tools/execute/{slug}"),
        &[],
        Some(json!({
            "user_id": user_id,
            "version": version,
            "arguments": arguments,
        })),
        EXECUTE_TIMEOUT_SECS,
    )
    .await?;
    Ok(result.into())
}

#[utoipa::path(
    post,
    path = "/composio/execute",
    request_body = ConnectorExecuteRequest,
    responses((status = 200, body = ConnectorExecuteResponse))
)]
pub async fn execute(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiJson(request): ApiJson<ConnectorExecuteRequest>,
) -> ApiResult<Json<ConnectorExecuteResponse>> {
    let res = execute_tool(&state, &user.id, &request.slug, &request.version, Value::Object(request.arguments)).await?;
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

    async fn toolkit_tools(&self, toolkit: &str) -> Result<Vec<ToolWire>, ComposioError> {
        fetch_toolkit_tools(&self.state, toolkit)
            .await
            .map_err(map_api_err)
    }

    async fn execute(
        &self,
        slug: &str,
        version: &str,
        arguments: Value,
    ) -> Result<ExecuteWire, ComposioError> {
        execute_tool(&self.state, &self.user_id, slug, version, arguments)
            .await
            .map_err(map_api_err)
    }
}
