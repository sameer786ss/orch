use std::time::Duration;

use async_trait::async_trait;
use axum::extract::State;
use axum::{Extension, Json};
use orch_engine::error::{AppError, AppResult};
use orch_engine::traits::{
    SearchDepth, SearchTopic, TavilyRequest, TavilyResponse, WebSearchBackend,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::shared::auth::VerifiedUser;
use crate::shared::config;
use crate::shared::error::{ApiError, ApiResult};
use crate::shared::extract::ApiJson;
use crate::state::ServerState;

const SERVICE: &str = "Search service";
const DEFAULT_MAX_RESULTS: u64 = 5;
const MAX_RESULTS_LIMIT: u64 = 20;
const REQUEST_TIMEOUT_SECS: u64 = 30;

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SearchRequest {
    pub query: String,
    #[serde(default)]
    #[schema(value_type = Option<String>)]
    pub search_depth: SearchDepth,
    #[serde(default)]
    #[schema(value_type = Option<String>)]
    pub topic: SearchTopic,
    pub max_results: Option<u64>,
    #[serde(default)]
    pub include_images: bool,
    pub domain: Option<String>,
}

#[derive(Serialize)]
struct SearchPayload<'a> {
    query: &'a str,
    search_depth: SearchDepth,
    topic: SearchTopic,
    max_results: u64,
    include_images: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    include_domains: Option<[&'a str; 1]>,
}

pub async fn execute_search(
    state: &ServerState,
    user_id: &str,
    request: SearchRequest,
) -> ApiResult<Value> {
    let query = request.query.trim();
    if query.is_empty() {
        return Err(ApiError::bad_request("query is required"));
    }

    state.require_budget(user_id).await?;

    let cost_multiplier = match request.search_depth {
        SearchDepth::Basic => 1.0,
        SearchDepth::Advanced => 2.0,
    };

    let payload = SearchPayload {
        query,
        search_depth: request.search_depth,
        topic: request.topic,
        max_results: request
            .max_results
            .unwrap_or(DEFAULT_MAX_RESULTS)
            .clamp(1, MAX_RESULTS_LIMIT),
        include_images: request.include_images,
        include_domains: request
            .domain
            .as_deref()
            .filter(|domain| !domain.is_empty())
            .map(|domain| [domain]),
    };

    let response = state
        .retrying_http
        .post(config::TAVILY_SEARCH_URL)
        .bearer_auth(&state.config.tavily_api_key)
        .json(&payload)
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .send()
        .await
        .map_err(|error| ApiError::unreachable_mw(SERVICE, error))?;

    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(ApiError::upstream_failure(SERVICE, status.as_u16(), &detail));
    }
    let body: Value = response
        .json()
        .await
        .map_err(|error| ApiError::unreachable(SERVICE, error))?;

    state
        .record_cost(user_id, config::TAVILY_SEARCH_COST_USD * cost_multiplier)
        .await;

    Ok(body)
}

#[utoipa::path(
    post,
    path = "/tavily",
    request_body = SearchRequest,
    responses((status = 200, description = "Tavily search results"))
)]
pub async fn handle(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiJson(request): ApiJson<SearchRequest>,
) -> ApiResult<Json<Value>> {
    Ok(Json(execute_search(&state, &user.id, request).await?))
}

#[derive(Clone)]
pub struct InProcessWebSearchBackend {
    pub state: ServerState,
    pub user_id: String,
}

#[async_trait]
impl WebSearchBackend for InProcessWebSearchBackend {
    async fn tavily(&self, req: &TavilyRequest) -> AppResult<TavilyResponse> {
        let parsed = SearchRequest {
            query: req.query.clone(),
            search_depth: req.search_depth.unwrap_or_default(),
            topic: req.topic.unwrap_or_default(),
            max_results: req.max_results.map(u64::from),
            include_images: false,
            domain: req.domain.clone(),
        };
        let result = execute_search(&self.state, &self.user_id, parsed)
            .await
            .map_err(|e| AppError::Gateway {
                status: e.status.as_u16(),
                body: e.message().to_string(),
            })?;
        serde_json::from_value(result).map_err(|e| AppError::Gateway {
            status: 502,
            body: e.to_string(),
        })
    }
}
