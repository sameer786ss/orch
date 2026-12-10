use std::collections::HashMap;
use std::convert::Infallible;
use std::future::Future;
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::HeaderName;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use backon::{ExponentialBuilder, Retryable};
use eventsource_stream::Eventsource;
use futures::StreamExt;
use http::{
    header as http_header, HeaderMap, HeaderValue, Request, StatusCode as HttpStatusCode,
};
use moka::future::Cache;
use moka::Expiry;
use orch_core::llm::Usage;
use orch_core::models::ModelInfo;
use crate::models::{resolve_server_model, server_models_dto, ModelProvider, ModelRates, ServerModelInfo};
use reqwest::{header, StatusCode};
use rig_http::http_client::{
    BoxedStream, Error as RigHttpError, HttpClientExt, LazyBody, MultipartForm,
    Result as RigHttpResult, StreamingResponse,
};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;

use crate::shared::auth::VerifiedUser;
use crate::shared::config::{self, VertexConfig};
use crate::shared::error::{ApiError, ApiResult};
use crate::shared::extract::{ApiJson, ApiPath, ApiQuery};
use crate::state::ServerState;

const SERVICE: &str = "The model provider";
const TOKEN_TIMEOUT_SECS: u64 = 10;
const TOKEN_EXPIRY_MARGIN_SECS: u64 = 300;
const TOKEN_MIN_TTL_SECS: u64 = 60;
const STREAM_CHANNEL_CAPACITY: usize = 128;

fn cost_usd(usage: &Usage, rates: ModelRates) -> f64 {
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

impl Expiry<(), CachedToken> for TokenExpiry {
    fn expire_after_create(&self, _key: &(), value: &CachedToken, _created_at: Instant) -> Option<Duration> {
        Some(value.ttl)
    }
}

#[derive(Deserialize)]
struct MetadataTokenResponse {
    access_token: String,
    expires_in: u64,
}

#[derive(Clone)]
pub struct VertexTokenProvider {
    cache: Cache<(), CachedToken>,
    http: reqwest::Client,
}

impl VertexTokenProvider {
    pub fn new(http: reqwest::Client) -> Self {
        Self {
            cache: Cache::builder()
                .max_capacity(1)
                .expire_after(TokenExpiry)
                .build(),
            http,
        }
    }

    async fn fetch_metadata_token(&self) -> Result<CachedToken, String> {
        let response = self
            .http
            .get(config::GCP_METADATA_TOKEN_URL)
            .header("Metadata-Flavor", "Google")
            .timeout(Duration::from_secs(TOKEN_TIMEOUT_SECS))
            .send()
            .await
            .map_err(|error| format!("metadata token request failed: {}", error.without_url()))?;
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(format!("metadata token request returned {status}: {body}"));
        }
        let token: MetadataTokenResponse = response
            .json()
            .await
            .map_err(|error| format!("metadata token response was invalid: {}", error.without_url()))?;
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

    async fn access_token(&self) -> ApiResult<String> {
        self.cache
            .try_get_with((), self.fetch_metadata_token())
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
    Json(server_models_dto())
}

fn parse_usage(obj: &Value) -> Option<Usage> {
    let input_tokens = obj.get("prompt_tokens").and_then(Value::as_u64);
    let output_tokens = obj.get("completion_tokens").and_then(Value::as_u64);
    if input_tokens.is_none() && output_tokens.is_none() {
        return None;
    }
    let cached_input_tokens = obj
        .pointer("/prompt_tokens_details/cached_tokens")
        .and_then(Value::as_u64);
    let reasoning_tokens = obj
        .pointer("/completion_tokens_details/reasoning_tokens")
        .and_then(Value::as_u64);
    Some(
        Usage::new()
            .input_tokens(input_tokens)
            .output_tokens(output_tokens)
            .cached_input_tokens(cached_input_tokens)
            .reasoning_tokens(reasoning_tokens),
    )
}

fn read_usage(payload: &Value, usage: &mut Option<Usage>) {
    if let Some(obj) = payload.get("usage")
        && let Some(parsed) = parse_usage(obj)
    {
        *usage = Some(parsed);
    }
}

fn vertex_upstream_url(config: &VertexConfig, path: &str) -> String {
    let trimmed = path.trim_start_matches('/');
    format!(
        "https://aiplatform.googleapis.com/v1/projects/{}/locations/global/endpoints/openapi/{trimmed}",
        config.project_id
    )
}

fn nvidia_upstream_url(path: &str) -> String {
    let trimmed = path.trim_start_matches('/');
    format!("{}/{trimmed}", config::NVIDIA_OPENAI_BASE)
}

async fn upstream_target(
    state: &ServerState,
    provider: ModelProvider,
    path: &str,
) -> ApiResult<(String, String)> {
    match provider {
        ModelProvider::Vertex => {
            let token = state.vertex_tokens.access_token().await?;
            Ok((vertex_upstream_url(&state.config.vertex, path), token))
        }
        ModelProvider::Nvidia => Ok((
            nvidia_upstream_url(path),
            state.config.nvidia.api_key.clone(),
        )),
    }
}

async fn send_attempt(
    state: &ServerState,
    url: &str,
    token: &str,
    streaming: bool,
    params: &[(String, String)],
    body: &Value,
) -> ApiResult<reqwest::Response> {
    let client = if streaming {
        &state.streaming_http
    } else {
        &state.http
    };
    let request = client
        .post(url)
        .query(params)
        .bearer_auth(token)
        .header(
            header::ACCEPT,
            if streaming {
                "text/event-stream"
            } else {
                "application/json"
            },
        )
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

enum UpstreamAttemptErr {
    RetryableStatus(reqwest::Response),
    Api { err: ApiError, retryable: bool },
}

async fn send_upstream_openai(
    state: &ServerState,
    provider: ModelProvider,
    path: &str,
    streaming: bool,
    params: &[(String, String)],
    body: &Value,
) -> ApiResult<reqwest::Response> {
    let (url, token) = upstream_target(state, provider, path).await?;
    let policy = ExponentialBuilder::default()
        .with_min_delay(Duration::from_millis(300))
        .with_max_times(2)
        .with_jitter();

    let result = (|| async {
        match send_attempt(state, &url, &token, streaming, params, body).await {
            Ok(resp) if resp.status() == StatusCode::TOO_MANY_REQUESTS || resp.status().is_server_error() => {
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

pub struct SseFrame {
    pub event: Option<String>,
    pub data: String,
}

impl SseFrame {
    fn to_wire_bytes(&self) -> Bytes {
        let mut out = String::new();
        if let Some(ref name) = self.event {
            out.push_str("event: ");
            out.push_str(name);
            out.push('\n');
        }
        out.push_str("data: ");
        out.push_str(&self.data);
        out.push_str("\n\n");
        Bytes::from(out)
    }
}

async fn relay_stream(
    state: ServerState,
    user_id: String,
    model: &'static ServerModelInfo,
    response: reqwest::Response,
    tx: mpsc::Sender<SseFrame>,
) {
    let mut stream = response.bytes_stream().eventsource();
    let mut usage: Option<Usage> = None;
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
                        let trimmed = event.data.trim();
                        if !trimmed.is_empty() && trimmed != "[DONE]" {
                            if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                                read_usage(&parsed, &mut usage);
                            }
                        }
                        let frame = SseFrame {
                            event: (!event.event.is_empty()).then_some(event.event),
                            data: event.data,
                        };
                        if tx.send(frame).await.is_err() {
                            client_disconnected = true;
                            break 'stream None;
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
        let _ = tx
            .send(SseFrame {
                event: Some("error".to_string()),
                data: error.to_string(),
            })
            .await;
    }
    drop(tx);
    if let Some(usage) = usage {
        state
            .record_cost(&user_id, cost_usd(&usage, model.rates))
            .await;
    }
}

pub enum OpenAiOutput {
    Json(Value),
    Sse(mpsc::Receiver<SseFrame>),
}

#[tracing::instrument(
    name = "llm.dispatch_chat",
    skip(state, query, body),
    fields(user_id = %user_id, path = %path, model = tracing::field::Empty, provider = tracing::field::Empty, streaming = tracing::field::Empty)
)]
pub async fn dispatch_chat(
    state: &ServerState,
    user_id: &str,
    path: &str,
    query: HashMap<String, String>,
    body: Value,
) -> ApiResult<OpenAiOutput> {
    let trimmed_path = path.trim_start_matches('/');
    if trimmed_path.is_empty() {
        return Err(ApiError::bad_request("Missing model endpoint path").with_code("BAD_REQUEST"));
    }
    if trimmed_path == "responses" || trimmed_path.starts_with("responses/") {
        return Err(
            ApiError::bad_request("Only Chat Completions (/chat/completions) is supported")
                .with_code("BAD_REQUEST"),
        );
    }
    let model_id = body
        .get("model")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::bad_request("Missing model in request body").with_code("BAD_REQUEST"))?;
    let model = resolve_server_model(model_id).ok_or_else(|| {
        ApiError::bad_request(format!("Unsupported model: {model_id}")).with_code("BAD_REQUEST")
    })?;
    let streaming = body
        .get("stream")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let span = tracing::Span::current();
    span.record("model", model.id);
    span.record("provider", tracing::field::debug(&model.provider));
    span.record("streaming", streaming);

    sentry::configure_scope(|scope| {
        scope.set_tag("llm.model", model.id);
        scope.set_tag("llm.streaming", streaming.to_string());
    });

    state.require_budget(user_id).await?;

    let params: Vec<(String, String)> = query.into_iter().collect();
    let response = send_upstream_openai(
        state,
        model.provider,
        trimmed_path,
        streaming,
        &params,
        &body,
    )
    .await?;

    if !streaming {
        let reply: Value = response
            .json()
            .await
            .map_err(|error| ApiError::unreachable(SERVICE, error))?;
        let mut usage = None;
        read_usage(&reply, &mut usage);
        if let Some(usage) = usage {
            let cost = cost_usd(&usage, model.rates);
            let bg_state = state.clone();
            let bg_user = user_id.to_string();
            let hub = std::sync::Arc::new(sentry::Hub::new_from_top(sentry::Hub::current()));
            tokio::spawn(
                sentry::SentryFutureExt::bind_hub(
                    async move {
                        bg_state.record_cost(&bg_user, cost).await;
                    },
                    hub,
                ),
            );
        }
        return Ok(OpenAiOutput::Json(reply));
    }

    let (tx, rx) = mpsc::channel(STREAM_CHANNEL_CAPACITY);
    let hub = std::sync::Arc::new(sentry::Hub::new_from_top(sentry::Hub::current()));
    let stream_span = tracing::info_span!(
        "llm.stream_relay",
        user_id = %user_id,
        model = %model.id
    );
    tokio::spawn(sentry::SentryFutureExt::bind_hub(
        tracing::Instrument::instrument(
            relay_stream(
                state.clone(),
                user_id.to_string(),
                model,
                response,
                tx,
            ),
            stream_span,
        ),
        hub,
    ));
    Ok(OpenAiOutput::Sse(rx))
}

pub async fn generate(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiPath(path): ApiPath<String>,
    ApiQuery(query): ApiQuery<HashMap<String, String>>,
    ApiJson(body): ApiJson<Value>,
) -> ApiResult<Response> {
    match dispatch_chat(&state, &user.id, &path, query, body).await? {
        OpenAiOutput::Json(reply) => Ok(Json(reply).into_response()),
        OpenAiOutput::Sse(rx) => {
            let stream = ReceiverStream::new(rx).map(|frame| {
                let mut event = Event::default().data(frame.data);
                if let Some(name) = frame.event {
                    event = event.event(name);
                }
                Ok::<_, Infallible>(event)
            });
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
pub struct OpenAiHttp {
    pub state: ServerState,
    pub user_id: String,
}

impl HttpClientExt for OpenAiHttp {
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
                Ok(OpenAiOutput::Json(reply)) => {
                    let bytes = Bytes::from(serde_json::to_vec(&reply).unwrap_or_default());
                    let lazy: LazyBody = Box::pin(async move { Ok(bytes) });
                    http::Response::builder()
                        .status(HttpStatusCode::OK)
                        .header(http_header::CONTENT_TYPE, "application/json")
                        .body(lazy)
                        .map_err(RigHttpError::Protocol)
                }
                Ok(OpenAiOutput::Sse(mut rx)) => {
                    let mut buf = Vec::new();
                    while let Some(frame) = rx.recv().await {
                        buf.extend_from_slice(&frame.to_wire_bytes());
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
                Ok(OpenAiOutput::Sse(rx)) => {
                    let stream: BoxedStream =
                        Box::pin(ReceiverStream::new(rx).map(|frame| Ok(frame.to_wire_bytes())));
                    http::Response::builder()
                        .status(HttpStatusCode::OK)
                        .header(http_header::CONTENT_TYPE, "text/event-stream")
                        .body(stream)
                        .map_err(RigHttpError::Protocol)
                }
                Ok(OpenAiOutput::Json(reply)) => {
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
