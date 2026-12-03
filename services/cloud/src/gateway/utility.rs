use std::future::Future;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Path as AxumPath, State};
use axum::response::{IntoResponse, Response};
use axum::Extension;
use backon::{ExponentialBuilder, Retryable};
use http::{header as http_header, Request, StatusCode as HttpStatusCode};
use reqwest::StatusCode;
use rig_http::http_client::{
    BoxedStream, Error as RigHttpError, HttpClientExt, LazyBody, MultipartForm,
    Result as RigHttpResult, StreamingResponse,
};
use serde_json::Value;

use crate::shared::auth::VerifiedUser;
use crate::shared::config::{self, UtilityConfig};
use crate::shared::error::{ApiError, ApiResult};
use crate::state::ServerState;

const SERVICE: &str = "The model provider";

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

    fn endpoint(&self, suffix: &str) -> String {
        let base = self.base_url.trim_end_matches('/');
        let path = suffix.trim_start_matches('/');
        if path.is_empty() {
            format!("{base}/chat/completions")
        } else {
            format!("{base}/{path}")
        }
    }
}

enum UtilityAttemptErr {
    RetryableStatus(reqwest::Response),
    Api { err: ApiError, retryable: bool },
}

async fn send_attempt(
    state: &ServerState,
    key_index: usize,
    url: &str,
    body: &Value,
) -> ApiResult<reqwest::Response> {
    let pool = &state.utility_keys;
    let request = state
        .http
        .post(url)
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

async fn forward_chat_completions(
    state: &ServerState,
    path: &str,
    mut body: Value,
) -> ApiResult<Bytes> {
    let Some(obj) = body.as_object_mut() else {
        return Err(ApiError::bad_request("Request body must be a JSON object"));
    };
    obj.insert("model".to_string(), Value::String(config::UTILITY_MODEL.to_string()));
    obj.insert("stream".to_string(), Value::Bool(false));

    let suffix = path.strip_prefix("/utility").unwrap_or(path);
    let url = state.utility_keys.endpoint(suffix);
    let key_index = AtomicUsize::new(state.utility_keys.current_index());
    let policy = ExponentialBuilder::default()
        .with_min_delay(Duration::from_millis(300))
        .with_max_times(2)
        .with_jitter();

    let result = (|| async {
        let idx = key_index.load(Ordering::Relaxed);
        match send_attempt(state, idx, &url, &body).await {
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
    let bytes = response
        .bytes()
        .await
        .map_err(|error| ApiError::unreachable(SERVICE, error))?;
    if !status.is_success() {
        let detail = String::from_utf8_lossy(&bytes);
        return Err(ApiError::upstream_failure(SERVICE, status.as_u16(), &detail));
    }

    Ok(bytes)
}

pub async fn handle_proxy(
    State(state): State<ServerState>,
    Extension(_user): Extension<VerifiedUser>,
    AxumPath(path): AxumPath<String>,
    body_bytes: Bytes,
) -> ApiResult<Response> {
    let body: Value = serde_json::from_slice(&body_bytes)
        .map_err(|_| ApiError::bad_request("Request body must be valid JSON"))?;
    let bytes = forward_chat_completions(&state, &path, body).await?;
    Ok(([(http_header::CONTENT_TYPE, "application/json")], bytes).into_response())
}

#[derive(Clone)]
pub struct UtilityHttp {
    pub state: ServerState,
}

impl HttpClientExt for UtilityHttp {
    fn send(
        &self,
        req: Request<Bytes>,
    ) -> impl Future<Output = RigHttpResult<http::Response<LazyBody>>> + Send + 'static {
        let state = self.state.clone();
        let (parts, body_bytes) = req.into_parts();
        async move {
            let body: Value = serde_json::from_slice(&body_bytes)
                .map_err(|e| RigHttpError::permanent(std::io::Error::other(e)))?;
            match forward_chat_completions(&state, parts.uri.path(), body).await {
                Ok(bytes) => {
                    let lazy: LazyBody = Box::pin(async move { Ok(bytes) });
                    http::Response::builder()
                        .status(HttpStatusCode::OK)
                        .header(http_header::CONTENT_TYPE, "application/json")
                        .body(lazy)
                        .map_err(RigHttpError::Protocol)
                }
                Err(api_err) => Err(RigHttpError::permanent(std::io::Error::other(
                    api_err.message().to_string(),
                ))),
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
        let (parts, body_bytes) = req.into_parts();
        async move {
            let body: Value = serde_json::from_slice(&body_bytes)
                .map_err(|e| RigHttpError::permanent(std::io::Error::other(e)))?;
            match forward_chat_completions(&state, parts.uri.path(), body).await {
                Ok(bytes) => {
                    let stream: BoxedStream =
                        Box::pin(futures::stream::once(async move { Ok(bytes) }));
                    http::Response::builder()
                        .status(HttpStatusCode::OK)
                        .header(http_header::CONTENT_TYPE, "application/json")
                        .body(stream)
                        .map_err(RigHttpError::Protocol)
                }
                Err(api_err) => Err(RigHttpError::permanent(std::io::Error::other(
                    api_err.message().to_string(),
                ))),
            }
        }
    }
}
