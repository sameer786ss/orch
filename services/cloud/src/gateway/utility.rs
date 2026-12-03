use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use axum::extract::State;
use axum::{Extension, Json};
use backon::{ExponentialBuilder, Retryable};
use orch_engine::error::{AppError, AppResult};
use orch_engine::models::ModelRates;
use orch_engine::traits::SummarizerBackend;
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::shared::auth::VerifiedUser;
use crate::shared::config::{self, UtilityConfig};
use crate::shared::error::{ApiError, ApiResult};
use crate::shared::extract::ApiJson;
use crate::state::ServerState;

const SERVICE: &str = "The model provider";

const UTILITY_RATES: ModelRates = ModelRates {
    input_per_mtok: config::UTILITY_INPUT_PER_MTOK_USD,
    output_per_mtok: config::UTILITY_OUTPUT_PER_MTOK_USD,
};

#[derive(Clone)]
pub struct UtilityKeyPool {
    api_keys: Arc<[String]>,
    base_url: Arc<str>,
    index: Arc<AtomicUsize>,
}

impl UtilityKeyPool {
    pub fn new(config: &UtilityConfig) -> Self {
        Self {
            api_keys: config.api_keys.clone().into(),
            base_url: config.base_url.as_str().into(),
            index: Arc::new(AtomicUsize::new(0)),
        }
    }

    fn current_index(&self) -> usize {
        self.index.load(Ordering::Relaxed) % self.api_keys.len()
    }

    fn advance_index(&self) -> usize {
        self.index.fetch_add(1, Ordering::Relaxed) + 1
    }

    fn key(&self, index: usize) -> &str {
        &self.api_keys[index % self.api_keys.len()]
    }

    fn endpoint(&self) -> String {
        format!("{}/chat/completions", self.base_url)
    }
}

enum UtilityAttemptErr {
    RetryableStatus(reqwest::Response),
    Api { err: ApiError, retryable: bool },
}

async fn send_attempt(
    state: &ServerState,
    key_index: usize,
    body: &Value,
) -> ApiResult<reqwest::Response> {
    let pool = &state.utility_keys;
    let request = state
        .http
        .post(pool.endpoint())
        .bearer_auth(pool.key(key_index))
        .json(body)
        .send();

    tokio::time::timeout(
        Duration::from_secs(config::UPSTREAM_OPEN_TIMEOUT_SECS),
        request,
    )
    .await
    .map_err(|_| {
        ApiError::gateway_timeout("The model provider did not respond in time. Please retry.")
    })?
    .map_err(|error| ApiError::unreachable(SERVICE, error))
}

#[derive(Deserialize)]
struct ChatCompletionResponse {
    #[serde(default)]
    choices: Vec<ChatChoice>,
    usage: Option<ChatUsage>,
}

#[derive(Deserialize)]
struct ChatChoice {
    message: Option<ChatMessage>,
}

#[derive(Deserialize)]
struct ChatMessage {
    content: Option<String>,
}

#[derive(Deserialize)]
struct ChatUsage {
    prompt_tokens: Option<u64>,
    completion_tokens: Option<u64>,
}

pub async fn generate_text(
    state: &ServerState,
    user_id: &str,
    system: Option<&str>,
    prompt: &str,
    max_tokens: u64,
    temperature: f64,
) -> ApiResult<String> {
    state.require_budget(user_id).await?;

    let mut messages = Vec::with_capacity(2);
    if let Some(system) = system {
        messages.push(json!({ "role": "system", "content": system }));
    }
    messages.push(json!({ "role": "user", "content": prompt }));

    let body = json!({
        "model": config::UTILITY_MODEL,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": temperature,
    });

    let key_index = AtomicUsize::new(state.utility_keys.current_index());
    let policy = ExponentialBuilder::default()
        .with_min_delay(Duration::from_millis(300))
        .with_max_times(2)
        .with_jitter();

    let result = (|| async {
        let idx = key_index.load(Ordering::Relaxed);
        match send_attempt(state, idx, &body).await {
            Ok(resp) if resp.status() == StatusCode::TOO_MANY_REQUESTS => {
                key_index.store(state.utility_keys.advance_index(), Ordering::Relaxed);
                Err(UtilityAttemptErr::RetryableStatus(resp))
            }
            Ok(resp) if resp.status().is_server_error() => {
                Err(UtilityAttemptErr::RetryableStatus(resp))
            }
            Ok(resp) => Ok(resp),
            Err(err) => {
                let retryable = matches!(
                    err.status,
                    StatusCode::BAD_GATEWAY | StatusCode::GATEWAY_TIMEOUT
                );
                Err(UtilityAttemptErr::Api { err, retryable })
            }
        }
    })
    .retry(policy)
    .sleep(tokio::time::sleep)
    .when(|e| match e {
        UtilityAttemptErr::RetryableStatus(_) => true,
        UtilityAttemptErr::Api { retryable, .. } => *retryable,
    })
    .await;

    let response = match result {
        Ok(resp) => resp,
        Err(UtilityAttemptErr::RetryableStatus(resp)) => resp,
        Err(UtilityAttemptErr::Api { err, .. }) => return Err(err),
    };

    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(ApiError::upstream_failure(SERVICE, status.as_u16(), &detail));
    }

    let parsed: ChatCompletionResponse = response
        .json()
        .await
        .map_err(|error| ApiError::unreachable(SERVICE, error))?;

    if let Some(usage) = parsed.usage {
        let cost = UTILITY_RATES.cost_usd(
            usage.prompt_tokens.unwrap_or(0),
            usage.completion_tokens.unwrap_or(0),
        );
        let bg_state = state.clone();
        let bg_user = user_id.to_string();
        tokio::spawn(async move {
            bg_state.record_cost(&bg_user, cost).await;
        });
    }

    let text = parsed
        .choices
        .into_iter()
        .next()
        .and_then(|choice| choice.message)
        .and_then(|msg| msg.content)
        .unwrap_or_default();
    if text.trim().is_empty() {
        return Err(ApiError::bad_gateway(format!("{SERVICE} returned no text")));
    }
    Ok(text)
}

pub async fn generate_title(
    state: &ServerState,
    user_id: &str,
    prompt: &str,
) -> ApiResult<String> {
    let excerpt: String = prompt
        .chars()
        .take(config::TITLE_PROMPT_MAX_CHARS)
        .collect();
    let raw = generate_text(
        state,
        user_id,
        None,
        &format!("{}{excerpt}", config::TITLE_PROMPT),
        config::TITLE_MAX_OUTPUT_TOKENS,
        0.3,
    )
    .await?;
    Ok(raw.trim().trim_matches(['"', '\'']).to_string())
}

#[derive(Deserialize, utoipa::ToSchema)]
pub struct TitleRequest {
    pub prompt: String,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct TitleResponse {
    pub title: String,
}

#[utoipa::path(
    post,
    path = "/title",
    request_body = TitleRequest,
    responses((status = 200, body = TitleResponse))
)]
pub async fn handle_title(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiJson(request): ApiJson<TitleRequest>,
) -> ApiResult<Json<TitleResponse>> {
    if request.prompt.trim().is_empty() {
        return Err(ApiError::bad_request("prompt is required"));
    }
    let title = generate_title(&state, &user.id, &request.prompt).await?;
    Ok(Json(TitleResponse { title }))
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SummarizeRequest {
    pub prompt: String,
    pub system: Option<String>,
    pub max_tokens: Option<u64>,
}

#[derive(Serialize, utoipa::ToSchema)]
pub struct SummarizeResponse {
    pub text: String,
}

#[utoipa::path(
    post,
    path = "/summarize",
    request_body = SummarizeRequest,
    responses((status = 200, body = SummarizeResponse))
)]
pub async fn handle_summarize(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiJson(request): ApiJson<SummarizeRequest>,
) -> ApiResult<Json<SummarizeResponse>> {
    if request.prompt.trim().is_empty() {
        return Err(ApiError::bad_request("prompt is required"));
    }
    let system = request
        .system
        .as_deref()
        .filter(|system| !system.trim().is_empty());
    let max_tokens = request
        .max_tokens
        .unwrap_or(config::SUMMARIZE_DEFAULT_MAX_TOKENS)
        .clamp(512, 16_000);
    let text = generate_text(&state, &user.id, system, &request.prompt, max_tokens, 0.2).await?;
    Ok(Json(SummarizeResponse {
        text: text.trim().to_string(),
    }))
}

#[derive(Clone)]
pub struct InProcessSummarizerBackend {
    pub state: ServerState,
    pub user_id: String,
}

#[async_trait]
impl SummarizerBackend for InProcessSummarizerBackend {
    async fn summarize(&self, system: &str, prompt: &str, max_tokens: u64) -> AppResult<String> {
        let sys = (!system.trim().is_empty()).then_some(system);
        generate_text(
            &self.state,
            &self.user_id,
            sys,
            prompt,
            max_tokens.clamp(512, 16_000),
            0.2,
        )
        .await
        .map(|t| t.trim().to_string())
        .map_err(|e| AppError::Gateway {
            status: e.status.as_u16(),
            body: e.message().to_string(),
        })
    }
}
