use std::collections::HashMap;
use std::convert::Infallible;
use std::future::Future;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::HeaderName;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use backon::{ExponentialBuilder, Retryable};
use dashmap::DashMap;
use eventsource_stream::Eventsource;
use futures::StreamExt;
use http::{
    header as http_header, HeaderMap, HeaderValue, Request, StatusCode as HttpStatusCode,
};
use moka::future::Cache;
use moka::Expiry;
use orch_engine::error::{AppError, AppResult};
use orch_engine::models::{
    resolve_static_model, vertex_models_dto, ModelInfo, ModelRates, StaticModelInfo,
};
use orch_engine::traits::SummarizerBackend;
use reqwest::{header, StatusCode};
use rig_http::http_client::{
    BoxedStream, Error as RigHttpError, HttpClientExt, LazyBody, MultipartForm,
    Result as RigHttpResult, StreamingResponse,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;

use crate::shared::auth::VerifiedUser;
use crate::shared::config::{self, AntigravityConfig};
use crate::shared::error::{ApiError, ApiResult};
use crate::shared::extract::{ApiJson, ApiPath, ApiQuery};
use crate::state::ServerState;

const SERVICE: &str = "The model provider";
const TOKEN_REFRESH_TIMEOUT_SECS: u64 = 15;
const TOKEN_EXPIRY_MARGIN_SECS: u64 = 300;
const TOKEN_MIN_TTL_SECS: u64 = 60;
const STREAM_CHANNEL_CAPACITY: usize = 128;

const UTILITY_RATES: ModelRates = ModelRates {
    input_per_mtok: config::UTILITY_INPUT_PER_MTOK_USD,
    output_per_mtok: config::UTILITY_OUTPUT_PER_MTOK_USD,
};

fn cost_usd(usage: &orch_engine::llm::Usage, rates: ModelRates) -> f64 {
    rates.cost_usd(
        usage.input_tokens.unwrap_or(0),
        usage.output_tokens.unwrap_or(0),
    )
}

#[derive(Clone)]
struct CachedToken {
    access_token: String,
    ttl: Duration,
}

struct TokenExpiry;

impl Expiry<String, CachedToken> for TokenExpiry {
    fn expire_after_create(
        &self,
        _key: &String,
        value: &CachedToken,
        _created_at: Instant,
    ) -> Option<Duration> {
        Some(value.ttl)
    }
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: u64,
}

#[derive(Clone)]
pub struct VertexTokenPool {
    refresh_tokens: Arc<[String]>,
    index: Arc<AtomicUsize>,
    cache: Cache<String, CachedToken>,
    unhealthy_until: Arc<DashMap<usize, Instant>>,
    http: reqwest::Client,
    client_id: Arc<str>,
    client_secret: Arc<str>,
}

impl VertexTokenPool {
    pub fn new(config: &AntigravityConfig, http: reqwest::Client) -> Self {
        Self {
            refresh_tokens: config.refresh_tokens.clone().into(),
            index: Arc::new(AtomicUsize::new(0)),
            cache: Cache::builder()
                .max_capacity(config.refresh_tokens.len() as u64)
                .expire_after(TokenExpiry)
                .build(),
            unhealthy_until: Arc::new(DashMap::new()),
            http,
            client_id: config.client_id.as_str().into(),
            client_secret: config.client_secret.as_str().into(),
        }
    }

    fn current_index(&self) -> usize {
        let start = self.index.load(Ordering::Relaxed) % self.refresh_tokens.len();
        (0..self.refresh_tokens.len())
            .map(|offset| (start + offset) % self.refresh_tokens.len())
            .find(|index| {
                self.unhealthy_until
                    .get(index)
                    .is_none_or(|until| *until <= Instant::now())
            })
            .unwrap_or(start)
    }

    fn advance_index(&self) -> usize {
        self.index.fetch_add(1, Ordering::Relaxed) + 1
    }

    fn mark_unhealthy(&self, index: usize) {
        self.unhealthy_until.insert(
            index % self.refresh_tokens.len(),
            Instant::now() + Duration::from_secs(30),
        );
    }

    async fn refresh(&self, refresh_token: &str) -> Result<CachedToken, String> {
        let response = self
            .http
            .post(config::GOOGLE_TOKEN_URL)
            .form(&[
                ("client_id", &*self.client_id),
                ("client_secret", &*self.client_secret),
                ("grant_type", "refresh_token"),
                ("refresh_token", refresh_token),
            ])
            .timeout(Duration::from_secs(TOKEN_REFRESH_TIMEOUT_SECS))
            .send()
            .await
            .map_err(|error| format!("token refresh request failed: {}", error.without_url()))?;
        let status = response.status();
        if !status.is_success() {
            let detail = response.text().await.unwrap_or_default();
            return Err(format!("token refresh failed with HTTP {status}: {detail}"));
        }
        let token: TokenResponse = response
            .json()
            .await
            .map_err(|error| format!("token refresh response was invalid: {}", error.without_url()))?;
        Ok(CachedToken {
            access_token: token.access_token,
            ttl: Duration::from_secs(
                token
                    .expires_in
                    .saturating_sub(TOKEN_EXPIRY_MARGIN_SECS)
                    .max(TOKEN_MIN_TTL_SECS),
            ),
        })
    }

    async fn access_token(&self, index: usize) -> ApiResult<String> {
        let refresh_token = &self.refresh_tokens[index % self.refresh_tokens.len()];
        self.cache
            .try_get_with(refresh_token.clone(), self.refresh(refresh_token))
            .await
            .map(|cached| cached.access_token)
            .map_err(|error| {
                tracing::error!(%error, "model provider authentication failed");
                ApiError::bad_gateway("Model provider authentication failed")
                    .with_code("UPSTREAM_AUTH")
            })
    }
}

#[utoipa::path(
    get,
    path = "/models",
    responses((status = 200, body = [ModelInfo]))
)]
pub async fn list_models() -> Json<Vec<ModelInfo>> {
    Json(vertex_models_dto())
}

fn unwrap_envelope(mut envelope: Value) -> Result<Value, String> {
    if let Some(response) = envelope.get_mut("response").map(Value::take) {
        return Ok(response);
    }
    if envelope.get("error").is_some() {
        return Ok(envelope);
    }
    Err("model provider event has no response".to_string())
}

fn read_usage(response: &Value, usage: &mut Option<orch_engine::llm::Usage>) {
    if let Some(meta) = response.get("usageMetadata") {
        *usage = Some(orch_engine::llm::gemini_usage_of(meta));
    }
}

fn transform_data(
    data: &str,
    usage: &mut Option<orch_engine::llm::Usage>,
) -> Result<Option<String>, String> {
    let trimmed = data.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let envelope: Value = serde_json::from_str(trimmed)
        .map_err(|error| format!("model provider event was not JSON: {error}"))?;
    let response = unwrap_envelope(envelope)?;
    read_usage(&response, usage);
    serde_json::to_string(&response)
        .map(Some)
        .map_err(|error| format!("failed to serialize model provider response: {error}"))
}

async fn send_attempt(
    state: &ServerState,
    token_index: usize,
    streaming: bool,
    verb: &str,
    params: &[(String, String)],
    envelope: &Value,
) -> ApiResult<reqwest::Response> {
    let token = state.vertex_pool.access_token(token_index).await?;
    let client = if streaming {
        &state.streaming_http
    } else {
        &state.http
    };
    let request = client
        .post(format!(
            "{}/v1internal:{verb}",
            state.config.antigravity.endpoint
        ))
        .query(params)
        .bearer_auth(token)
        .header(header::USER_AGENT, config::VERTEX_USER_AGENT)
        .header(
            header::ACCEPT,
            if streaming {
                "text/event-stream"
            } else {
                "application/json"
            },
        )
        .json(envelope)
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

enum UpstreamAttemptErr {
    RetryableStatus(reqwest::Response),
    Api { err: ApiError, retryable: bool },
}

async fn send_v1internal(
    state: &ServerState,
    streaming: bool,
    model_id: &str,
    verb: &str,
    params: &[(String, String)],
    request: Value,
) -> ApiResult<reqwest::Response> {
    let envelope = json!({
        "project": state.config.antigravity.project_id,
        "model": model_id,
        "request": request,
    });

    let token_index = AtomicUsize::new(state.vertex_pool.current_index());
    let policy = ExponentialBuilder::default()
        .with_min_delay(Duration::from_millis(300))
        .with_max_times(2)
        .with_jitter();

    let result = (|| async {
        let idx = token_index.load(Ordering::Relaxed);
        match send_attempt(state, idx, streaming, verb, params, &envelope).await {
            Ok(resp) if resp.status() == StatusCode::TOO_MANY_REQUESTS => {
                state.vertex_pool.mark_unhealthy(idx);
                token_index.store(state.vertex_pool.advance_index(), Ordering::Relaxed);
                Err(UpstreamAttemptErr::RetryableStatus(resp))
            }
            Ok(resp) if resp.status().is_server_error() => {
                Err(UpstreamAttemptErr::RetryableStatus(resp))
            }
            Ok(resp) => Ok(resp),
            Err(err) => {
                let retryable = matches!(
                    err.status,
                    StatusCode::BAD_GATEWAY | StatusCode::GATEWAY_TIMEOUT
                );
                Err(UpstreamAttemptErr::Api { err, retryable })
            }
        }
    })
    .retry(policy)
    .sleep(tokio::time::sleep)
    .when(|e| match e {
        UpstreamAttemptErr::RetryableStatus(_) => true,
        UpstreamAttemptErr::Api { retryable, .. } => *retryable,
    })
    .await;

    let response = match result {
        Ok(resp) => resp,
        Err(UpstreamAttemptErr::RetryableStatus(resp)) => resp,
        Err(UpstreamAttemptErr::Api { err, .. }) => return Err(err),
    };

    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        if status == StatusCode::BAD_REQUEST
            && let Some(msg) = extract_context_overflow_message(&detail)
        {
            tracing::warn!(
                service = SERVICE,
                status = status.as_u16(),
                detail,
                "upstream context overflow"
            );
            return Err(ApiError::bad_request(msg).with_code("CONTEXT_OVERFLOW"));
        }
        return Err(ApiError::upstream_failure(SERVICE, status.as_u16(), &detail));
    }
    Ok(response)
}

fn extract_context_overflow_message(detail: &str) -> Option<String> {
    let parsed: Value = serde_json::from_str(detail).ok()?;
    let msg = parsed
        .pointer("/error/message")
        .or_else(|| parsed.pointer("/0/error/message"))
        .and_then(Value::as_str)?
        .trim();
    let lower = msg.to_ascii_lowercase();
    let is_overflow = lower.contains("exceeds the maximum number of tokens")
        || lower.contains("context length")
        || lower.contains("too many tokens")
        || lower.contains("token count exceeds")
        || lower.contains("input token count");
    is_overflow.then(|| msg.to_string())
}

async fn relay_stream(
    state: ServerState,
    user_id: String,
    model: &'static StaticModelInfo,
    response: reqwest::Response,
    tx: mpsc::Sender<String>,
) {
    let mut stream = response.bytes_stream().eventsource();
    let mut usage: Option<orch_engine::llm::Usage> = None;
    let mut client_disconnected = false;
    let idle_limit = Duration::from_secs(config::STREAM_IDLE_TIMEOUT_SECS);

    let failure = 'stream: loop {
        tokio::select! {
            biased;
            _ = tx.closed() => {
                client_disconnected = true;
                break 'stream None;
            }
            next = tokio::time::timeout(idle_limit, stream.next()) => {
                match next {
                    Err(_) => break 'stream Some("The model provider stopped responding."),
                    Ok(None) => break 'stream None,
                    Ok(Some(Err(error))) => {
                        tracing::warn!(%error, "model provider stream interrupted");
                        break 'stream Some("The connection to the model provider was interrupted.");
                    }
                    Ok(Some(Ok(event))) => {
                        if event.data.len() > config::MAX_STREAM_BUFFER_BYTES {
                            break 'stream Some("The model provider sent an oversized event.");
                        }
                        match transform_data(&event.data, &mut usage) {
                            Ok(Some(output)) => {
                                if tx.send(output).await.is_err() {
                                    client_disconnected = true;
                                    break 'stream None;
                                }
                            }
                            Ok(None) => {}
                            Err(error) => {
                                tracing::error!(%error, "invalid model provider stream event");
                                break 'stream Some("The model provider sent an invalid event.");
                            }
                        }
                    }
                }
            }
        }
    };

    drop(stream);

    if let Some(message) = failure
        && !client_disconnected
    {
        let error = json!({ "error": { "code": 502, "message": message, "status": "UNAVAILABLE" } });
        let _ = tx.send(error.to_string()).await;
    }
    drop(tx);
    if let Some(usage) = usage {
        state
            .record_cost(&user_id, cost_usd(&usage, model.rates))
            .await;
    }
}

pub enum VertexOutput {
    Json(Value),
    Sse(mpsc::Receiver<String>),
}

pub async fn dispatch_chat(
    state: &ServerState,
    user_id: &str,
    path: &str,
    query: HashMap<String, String>,
    body: Value,
) -> ApiResult<VertexOutput> {
    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    let [.., "models", target] = segments.as_slice() else {
        return Err(
            ApiError::bad_request("Expected models/{model}:{method}").with_code("BAD_REQUEST")
        );
    };
    let (model_id, verb) = target.split_once(':').ok_or_else(|| {
        ApiError::bad_request("Expected models/{model}:{method}").with_code("BAD_REQUEST")
    })?;
    let model = resolve_static_model(model_id).ok_or_else(|| {
        ApiError::bad_request(format!("Unsupported model: {model_id}")).with_code("BAD_REQUEST")
    })?;
    let streaming = match verb {
        "generateContent" => false,
        "streamGenerateContent" => true,
        _ => {
            return Err(
                ApiError::bad_request(format!("Unsupported method: {verb}"))
                    .with_code("BAD_REQUEST"),
            );
        }
    };
    state.require_budget(user_id).await?;

    let mut params: Vec<(String, String)> =
        query.into_iter().filter(|(key, _)| key != "key").collect();
    if streaming && !params.iter().any(|(key, _)| key == "alt") {
        params.push(("alt".to_string(), "sse".to_string()));
    }

    let response = send_v1internal(state, streaming, model.id, verb, &params, body).await?;

    if !streaming {
        let envelope: Value = response
            .json()
            .await
            .map_err(|error| ApiError::unreachable(SERVICE, error))?;
        let reply = unwrap_envelope(envelope).map_err(ApiError::bad_gateway)?;
        let mut usage = None;
        read_usage(&reply, &mut usage);
        if let Some(usage) = usage {
            let cost = cost_usd(&usage, model.rates);
            let bg_state = state.clone();
            let bg_user = user_id.to_string();
            tokio::spawn(async move {
                bg_state.record_cost(&bg_user, cost).await;
            });
        }
        return Ok(VertexOutput::Json(reply));
    }

    let (tx, rx) = mpsc::channel(STREAM_CHANNEL_CAPACITY);
    tokio::spawn(relay_stream(
        state.clone(),
        user_id.to_string(),
        model,
        response,
        tx,
    ));
    Ok(VertexOutput::Sse(rx))
}

pub async fn generate(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiPath(path): ApiPath<String>,
    ApiQuery(query): ApiQuery<HashMap<String, String>>,
    ApiJson(body): ApiJson<Value>,
) -> ApiResult<Response> {
    match dispatch_chat(&state, &user.id, &path, query, body).await? {
        VertexOutput::Json(reply) => Ok(Json(reply).into_response()),
        VertexOutput::Sse(rx) => {
            let stream = ReceiverStream::new(rx)
                .map(|data| Ok::<_, Infallible>(Event::default().data(data)));
            let sse = Sse::new(stream).keep_alive(
                KeepAlive::new()
                    .interval(Duration::from_secs(15))
                    .text("heartbeat"),
            );
            Ok(([(HeaderName::from_static("x-accel-buffering"), "no")], sse).into_response())
        }
    }
}

fn non_success_rig_error(err: ApiError) -> RigHttpError {
    let mut headers = HeaderMap::new();
    headers.insert(
        http_header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    let body = serde_json::to_string(&Value::Object(err.body)).unwrap_or_default();
    let status = HttpStatusCode::from_u16(err.status.as_u16()).unwrap_or(HttpStatusCode::BAD_GATEWAY);
    RigHttpError::non_success_with_details(status, headers, body)
}

fn parse_query_pairs(uri: &http::Uri) -> HashMap<String, String> {
    let Some(raw) = uri.query() else {
        return HashMap::new();
    };
    reqwest::Url::parse(&format!("http://local/?{raw}"))
        .map(|url| {
            url.query_pairs()
                .map(|(k, v)| (k.into_owned(), v.into_owned()))
                .collect()
        })
        .unwrap_or_default()
}

fn parse_request_body(bytes: &[u8]) -> RigHttpResult<Value> {
    if bytes.is_empty() {
        Ok(Value::Null)
    } else {
        serde_json::from_slice(bytes).map_err(RigHttpError::permanent)
    }
}

#[derive(Clone)]
pub struct V1InternalHttp {
    pub state: ServerState,
    pub user_id: String,
}

impl HttpClientExt for V1InternalHttp {
    fn send(
        &self,
        req: Request<Bytes>,
    ) -> impl Future<Output = RigHttpResult<http::Response<LazyBody>>> + Send + 'static {
        let state = self.state.clone();
        let user_id = self.user_id.clone();
        let (parts, body_bytes) = req.into_parts();

        async move {
            let body = parse_request_body(&body_bytes)?;
            let query = parse_query_pairs(&parts.uri);
            match dispatch_chat(&state, &user_id, parts.uri.path(), query, body).await {
                Ok(VertexOutput::Json(reply)) => {
                    let bytes = Bytes::from(serde_json::to_vec(&reply).unwrap_or_default());
                    let lazy: LazyBody = Box::pin(async move { Ok(bytes) });
                    http::Response::builder()
                        .status(HttpStatusCode::OK)
                        .header(http_header::CONTENT_TYPE, "application/json")
                        .body(lazy)
                        .map_err(RigHttpError::Protocol)
                }
                Ok(VertexOutput::Sse(mut rx)) => {
                    let mut buf = Vec::new();
                    while let Some(data) = rx.recv().await {
                        buf.extend_from_slice(format!("data: {data}\n\n").as_bytes());
                    }
                    let bytes = Bytes::from(buf);
                    let lazy: LazyBody = Box::pin(async move { Ok(bytes) });
                    http::Response::builder()
                        .status(HttpStatusCode::OK)
                        .header(http_header::CONTENT_TYPE, "text/event-stream")
                        .body(lazy)
                        .map_err(RigHttpError::Protocol)
                }
                Err(api_err) => Err(non_success_rig_error(api_err)),
            }
        }
    }

    fn send_multipart(
        &self,
        _req: Request<MultipartForm>,
    ) -> impl Future<Output = RigHttpResult<http::Response<LazyBody>>> + Send + 'static {
        async move {
            Err(RigHttpError::permanent(std::io::Error::other(
                "multipart requests are not supported",
            )))
        }
    }

    fn send_streaming(
        &self,
        req: Request<Bytes>,
    ) -> impl Future<Output = RigHttpResult<StreamingResponse>> + Send {
        let state = self.state.clone();
        let user_id = self.user_id.clone();
        let (parts, body_bytes) = req.into_parts();

        async move {
            let body = parse_request_body(&body_bytes)?;
            let query = parse_query_pairs(&parts.uri);
            match dispatch_chat(&state, &user_id, parts.uri.path(), query, body).await {
                Ok(VertexOutput::Sse(rx)) => {
                    let stream: BoxedStream = Box::pin(
                        ReceiverStream::new(rx)
                            .map(|data| Ok(Bytes::from(format!("data: {data}\n\n")))),
                    );
                    http::Response::builder()
                        .status(HttpStatusCode::OK)
                        .header(http_header::CONTENT_TYPE, "text/event-stream")
                        .body(stream)
                        .map_err(RigHttpError::Protocol)
                }
                Ok(VertexOutput::Json(reply)) => {
                    let bytes = Bytes::from(serde_json::to_vec(&reply).unwrap_or_default());
                    let stream: BoxedStream =
                        Box::pin(futures::stream::once(async move { Ok(bytes) }));
                    http::Response::builder()
                        .status(HttpStatusCode::OK)
                        .header(http_header::CONTENT_TYPE, "application/json")
                        .body(stream)
                        .map_err(RigHttpError::Protocol)
                }
                Err(api_err) => Err(non_success_rig_error(api_err)),
            }
        }
    }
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

    let mut body = json!({
        "contents": [{ "role": "user", "parts": [{ "text": prompt }] }],
        "generationConfig": { "maxOutputTokens": max_tokens, "temperature": temperature },
    });
    if let Some(system) = system {
        body["systemInstruction"] = json!({ "parts": [{ "text": system }] });
    }

    let response = send_v1internal(
        state,
        false,
        config::UTILITY_MODEL,
        "generateContent",
        &[],
        body,
    )
    .await?;

    let envelope: Value = response
        .json()
        .await
        .map_err(|error| ApiError::unreachable(SERVICE, error))?;
    let parsed = unwrap_envelope(envelope).map_err(ApiError::bad_gateway)?;

    let mut usage = None;
    read_usage(&parsed, &mut usage);
    if let Some(usage) = usage {
        let cost = cost_usd(&usage, UTILITY_RATES);
        let bg_state = state.clone();
        let bg_user = user_id.to_string();
        tokio::spawn(async move {
            bg_state.record_cost(&bg_user, cost).await;
        });
    }

    let text: String = parsed
        .pointer("/candidates/0/content/parts")
        .and_then(Value::as_array)
        .map(|parts| {
            parts
                .iter()
                .filter(|part| part.get("thought").and_then(Value::as_bool) != Some(true))
                .filter_map(|part| part.get("text").and_then(Value::as_str))
                .collect()
        })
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
