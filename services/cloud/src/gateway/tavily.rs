use std::time::Duration;

use axum::extract::State;
use axum::Json;
use orch_core::tools::WebSearchArgs;
use serde_json::{json, Value};

use crate::shared::config;
use crate::shared::error::{ApiError, ApiResult};
use crate::shared::extract::ApiJson;
use crate::state::ServerState;

const SERVICE: &str = "Search service";
const SEARCH_TIMEOUT_SECS: u64 = 25;

pub async fn execute_search(state: &ServerState, args: WebSearchArgs) -> ApiResult<Value> {
    let query = args.query.trim();
    if query.is_empty() {
        return Err(ApiError::bad_request("Search query must not be empty"));
    }
    let mut payload = json!({
        "query": query,
        "search_depth": "basic",
        "max_results": 5,
    });
    if let Some(topic) = args.topic.map(|t| t.trim().to_ascii_lowercase()).filter(|t| !t.is_empty()) {
        payload["topic"] = Value::String(topic);
    }
    if let Some(inc) = args.include_domains.filter(|d| !d.is_empty()) {
        payload["include_domains"] = json!(inc);
    }
    if let Some(exc) = args.exclude_domains.filter(|d| !d.is_empty()) {
        payload["exclude_domains"] = json!(exc);
    }

    let response = state
        .retrying_http
        .post(config::TAVILY_SEARCH_URL)
        .bearer_auth(&state.config.tavily_api_key)
        .timeout(Duration::from_secs(SEARCH_TIMEOUT_SECS))
        .json(&payload)
        .send()
        .await
        .map_err(|err| ApiError::unreachable_mw(SERVICE, err))?;

    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        tracing::warn!(status = status.as_u16(), detail, "tavily search failed");
        return Err(ApiError::upstream(
            status.as_u16(),
            "Web search service returned an error. Please retry.",
        ));
    }

    response
        .json()
        .await
        .map_err(|err| ApiError::unreachable(SERVICE, err))
}

pub async fn search(
    State(state): State<ServerState>,
    ApiJson(args): ApiJson<WebSearchArgs>,
) -> ApiResult<Json<Value>> {
    Ok(Json(execute_search(&state, args).await?))
}
