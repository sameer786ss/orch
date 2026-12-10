use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;

use bytes::Bytes;
use http::header::{HeaderName, HeaderValue};
use http::Method;
use orch_core::error::AppError;
use orch_core::server::{OrchBackend, OrchUser};
use secrecy::ExposeSecret;
use serde::Serialize;
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::{AppHandle, State};
use tokio_util::sync::CancellationToken;
use tower::ServiceExt;

use crate::auth;
use crate::dictation;
use crate::state::AppState;
use crate::types::{AuthUser, DictationEvent, LocalFileBytes, MacOsUpdateInfo};

const MAX_LOCAL_RESPONSE_BYTES: usize = 128 * 1024 * 1024;

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TerminalChannelEvent {
    Data { data: String },
    Error { message: String },
    Exit,
}

#[derive(Serialize)]
struct FetchResponseMeta {
    status: u16,
    headers: HashMap<String, String>,
}

fn local_user() -> OrchUser {
    OrchUser {
        id: "local".to_string(),
    }
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn push_utf8_chunk(pending: &mut Vec<u8>, chunk: &[u8]) -> String {
    pending.extend_from_slice(chunk);
    let mut out = String::new();
    let mut consumed = 0;
    for utf8_chunk in pending.utf8_chunks() {
        out.push_str(utf8_chunk.valid());
        consumed += utf8_chunk.valid().len();
        let invalid = utf8_chunk.invalid();
        if !invalid.is_empty() {
            if consumed + invalid.len() < pending.len() {
                out.push('\u{FFFD}');
                consumed += invalid.len();
            } else {
                break;
            }
        }
    }
    if consumed > 0 {
        pending.drain(..consumed);
    }
    out
}

fn pack_fetch_response(
    status: u16,
    headers: HashMap<String, String>,
    body: &[u8],
) -> Result<Response, String> {
    let meta = serde_json::to_vec(&FetchResponseMeta { status, headers })
        .map_err(|e| format!("failed to encode response metadata: {e}"))?;
    let meta_len = u32::try_from(meta.len())
        .map_err(|_| "response metadata exceeded 4GB".to_string())?;
    let mut packed = Vec::with_capacity(4 + meta.len() + body.len());
    packed.extend_from_slice(&meta_len.to_le_bytes());
    packed.extend_from_slice(&meta);
    packed.extend_from_slice(body);
    Ok(Response::new(packed))
}

async fn cached_user(state: &AppState) -> Option<AuthUser> {
    let profile = auth::load_cached_user_async(state.data_dir.clone()).await?;
    state.set_authenticated_user(&profile.id);
    Some(profile)
}

fn span_status_for_http(status: u16) -> sentry::protocol::SpanStatus {
    match status {
        200..=299 => sentry::protocol::SpanStatus::Ok,
        401 => sentry::protocol::SpanStatus::Unauthenticated,
        403 => sentry::protocol::SpanStatus::PermissionDenied,
        404 => sentry::protocol::SpanStatus::NotFound,
        409 => sentry::protocol::SpanStatus::AlreadyExists,
        429 => sentry::protocol::SpanStatus::ResourceExhausted,
        400..=499 => sentry::protocol::SpanStatus::InvalidArgument,
        501 => sentry::protocol::SpanStatus::Unimplemented,
        503 => sentry::protocol::SpanStatus::Unavailable,
        504 => sentry::protocol::SpanStatus::DeadlineExceeded,
        500..=599 => sentry::protocol::SpanStatus::InternalError,
        _ => sentry::protocol::SpanStatus::UnknownError,
    }
}

#[tauri::command]
pub async fn orch_fetch(
    state: State<'_, AppState>,
    req: Request<'_>,
) -> Result<Response, String> {
    let header_val = |name: &str| {
        req.headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(percent_decode)
    };
    let target = header_val("x-orch-target").unwrap_or_else(|| "local".to_string());
    if target != "local" {
        return Err("Cloud HTTP requests must use direct fetch in the UI".to_string());
    }
    let method_str = header_val("x-orch-method").unwrap_or_else(|| "GET".to_string());
    let method = Method::from_bytes(method_str.trim().as_bytes())
        .map_err(|e| format!("invalid HTTP method: {e}"))?;
    let path = header_val("x-orch-path").ok_or_else(|| "missing x-orch-path".to_string())?;
    if !path.starts_with('/') {
        return Err("x-orch-path must begin with '/'".to_string());
    }

    let forwarded_headers: HashMap<String, String> = match header_val("x-orch-headers") {
        Some(raw) if !raw.trim().is_empty() => {
            serde_json::from_str(&raw).map_err(|e| format!("invalid x-orch-headers JSON: {e}"))?
        }
        _ => HashMap::new(),
    };

    let body_bytes: Bytes = match req.body() {
        InvokeBody::Raw(b) => Bytes::copy_from_slice(b),
        InvokeBody::Json(v) if v.is_null() => Bytes::new(),
        InvokeBody::Json(v) => Bytes::from(
            serde_json::to_vec(v).map_err(|e| format!("invalid JSON request body: {e}"))?,
        ),
    };

    let _ = state.ensure_fresh_token().await;
    let route_only = path.split('?').next().unwrap_or(&path).to_string();
    let tx_name = format!("{} {route_only}", method.as_str());
    let trace_headers: Vec<(String, String)> = forwarded_headers
        .iter()
        .filter_map(|(k, v)| {
            let lower = k.to_ascii_lowercase();
            if matches!(lower.as_str(), "sentry-trace" | "baggage") {
                Some((lower, v.clone()))
            } else {
                None
            }
        })
        .collect();
    let tx_ctx = sentry::TransactionContext::continue_from_headers(
        &tx_name,
        "ipc.local_router",
        trace_headers.iter().map(|(k, v)| (k.as_str(), v.as_str())),
    );

    let mut builder = axum::http::Request::builder()
        .method(method.clone())
        .uri(&path);
    for (k, v) in &forwarded_headers {
        let lower = k.to_ascii_lowercase();
        if matches!(lower.as_str(), "host" | "content-length" | "authorization") {
            continue;
        }
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(lower.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            builder = builder.header(name, val);
        }
    }
    let axum_req = builder
        .body(axum::body::Body::from(body_bytes))
        .map_err(|e| format!("failed to build local request: {e}"))?;

    let hub = std::sync::Arc::new(sentry::Hub::new_from_top(sentry::Hub::current()));
    let router = state.local_router.clone();
    let method_tag = method.as_str().to_string();

    sentry::SentryFutureExt::bind_hub(
        async move {
            let transaction = sentry::start_transaction(tx_ctx);
            sentry::configure_scope(|scope| {
                scope.set_span(Some(transaction.clone().into()));
                scope.set_tag("http.method", &method_tag);
                scope.set_tag("http.route", &route_only);
                scope.set_tag("service", "orch-desktop-local");
            });
            let resp = match router.oneshot(axum_req).await {
                Ok(resp) => resp,
                Err(err) => {
                    transaction.set_status(sentry::protocol::SpanStatus::InternalError);
                    transaction.finish();
                    return Err(format!("local router error: {err}"));
                }
            };
            let status = resp.status().as_u16();
            let mut resp_headers = HashMap::new();
            for (k, v) in resp.headers() {
                if let Ok(val_str) = v.to_str() {
                    resp_headers.insert(k.as_str().to_string(), val_str.to_string());
                }
            }
            let out_bytes = match axum::body::to_bytes(resp.into_body(), MAX_LOCAL_RESPONSE_BYTES).await {
                Ok(bytes) => bytes,
                Err(e) => {
                    transaction.set_status(sentry::protocol::SpanStatus::InternalError);
                    transaction.finish();
                    return Err(format!("failed to read local response body: {e}"));
                }
            };
            transaction.set_tag("http.status_code", status.to_string());
            transaction.set_status(span_status_for_http(status));
            transaction.finish();
            pack_fetch_response(status, resp_headers, &out_bytes)
        },
        hub,
    )
    .await
}

fn emit_stream_event(
    channel: &Channel<serde_json::Value>,
    event: &str,
    id: Option<String>,
    data: serde_json::Value,
) -> bool {
    channel
        .send(serde_json::json!({
            "kind": "event",
            "event": event,
            "id": id,
            "data": data,
        }))
        .is_ok()
}

fn emit_stream_error(channel: &Channel<serde_json::Value>, message: String, fatal: bool) {
    let _ = channel.send(serde_json::json!({
        "kind": "error",
        "message": message,
        "fatal": fatal,
    }));
}

fn emit_stream_closed(channel: &Channel<serde_json::Value>) {
    let _ = channel.send(serde_json::json!({ "kind": "closed" }));
}

fn dispatch_sse_block(
    on_event: &Channel<serde_json::Value>,
    event_name: &mut String,
    event_id: &mut String,
    data_lines: &mut Vec<String>,
) -> bool {
    if data_lines.is_empty() {
        *event_name = String::from("message");
        event_id.clear();
        return false;
    }
    let raw = data_lines.join("\n");
    let trimmed = raw.trim();
    let name = std::mem::replace(event_name, String::from("message"));
    let id = std::mem::take(event_id);
    data_lines.clear();
    if trimmed.is_empty() || name == "heartbeat" {
        return false;
    }
    let Ok(data) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return false;
    };
    if data.get("type").and_then(|v| v.as_str()) == Some("heartbeat") {
        return false;
    }
    let is_done = name == "done" || data.get("type").and_then(|v| v.as_str()) == Some("done");
    let sent = emit_stream_event(on_event, &name, (!id.is_empty()).then_some(id), data);
    !sent || is_done
}

#[tauri::command]
pub async fn orch_stream(
    state: State<'_, AppState>,
    target: String,
    path: String,
    stream_key: String,
    after_seq: Option<i64>,
    on_event: Channel<serde_json::Value>,
) -> Result<(), String> {
    if target != "local" {
        return Err("Cloud SSE streams must use direct fetch in the UI".to_string());
    }
    if !path.starts_with('/') {
        return Err("stream path must begin with '/'".to_string());
    }
    let cancel = CancellationToken::new();
    if let Some(prev) = state.active_streams.lock().insert(stream_key.clone(), cancel.clone()) {
        prev.cancel();
    }

    let router = state.local_router.clone();
    let initial_seq = after_seq.unwrap_or(0).max(0);
    let hub = std::sync::Arc::new(sentry::Hub::new_from_top(sentry::Hub::current()));
    let stream_span = tracing::info_span!(
        "ipc.local_stream",
        path = %path,
        stream_key = %stream_key,
        after_seq = initial_seq
    );
    tauri::async_runtime::spawn(sentry::SentryFutureExt::bind_hub(
        tracing::Instrument::instrument(
            async move {
                let mut builder = axum::http::Request::builder()
                    .method(Method::GET)
                    .uri(&path)
                    .header(http::header::ACCEPT, "text/event-stream");
                if initial_seq > 0 {
                    builder = builder.header("last-event-id", initial_seq.to_string());
                }
                let Ok(axum_req) = builder.body(axum::body::Body::empty()) else {
                    emit_stream_error(&on_event, "Failed to build local stream request".to_string(), true);
                    emit_stream_closed(&on_event);
                    return;
                };
                let resp = match router.oneshot(axum_req).await {
                    Ok(r) => r,
                    Err(err) => {
                        emit_stream_error(&on_event, format!("Local stream error: {err}"), true);
                        emit_stream_closed(&on_event);
                        return;
                    }
                };
                if !resp.status().is_success() {
                    let status = resp.status();
                    let body = axum::body::to_bytes(resp.into_body(), 64 * 1024)
                        .await
                        .unwrap_or_default();
                    let text = String::from_utf8_lossy(&body);
                    let msg = serde_json::from_slice::<serde_json::Value>(&body)
                        .ok()
                        .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_string))
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| {
                            if text.trim().is_empty() {
                                format!("HTTP {status}")
                            } else {
                                text.trim().to_string()
                            }
                        });
                    emit_stream_error(&on_event, msg, true);
                    emit_stream_closed(&on_event);
                    return;
                }

                let mut stream = resp.into_body().into_data_stream();
                let mut pending = Vec::<u8>::new();
                let mut buffer = String::new();
                let mut event_name = String::from("message");
                let mut event_id = String::new();
                let mut data_lines: Vec<String> = Vec::new();
                let mut done = false;

                while !done {
                    tokio::select! {
                        biased;
                        _ = cancel.cancelled() => break,
                        chunk = futures::StreamExt::next(&mut stream) => match chunk {
                            Some(Ok(bytes)) => {
                                let text = push_utf8_chunk(&mut pending, &bytes);
                                buffer.push_str(&text);
                                while let Some(pos) = buffer.find('\n') {
                                    let mut line = buffer[..pos].to_string();
                                    buffer.drain(..=pos);
                                    if line.ends_with('\r') {
                                        line.pop();
                                    }
                                    if line.is_empty() {
                                        if dispatch_sse_block(
                                            &on_event,
                                            &mut event_name,
                                            &mut event_id,
                                            &mut data_lines,
                                        ) {
                                            done = true;
                                            break;
                                        }
                                    } else if line.starts_with(':') {
                                        continue;
                                    } else if let Some(rest) = line.strip_prefix("event:") {
                                        event_name = rest.trim().to_string();
                                    } else if let Some(rest) = line.strip_prefix("id:") {
                                        event_id = rest.trim().to_string();
                                    } else if let Some(rest) = line.strip_prefix("data:") {
                                        data_lines.push(rest.trim_start().to_string());
                                    }
                                }
                            }
                            Some(Err(err)) => {
                                emit_stream_error(&on_event, format!("Local stream read error: {err}"), false);
                                break;
                            }
                            None => {
                                let _ = dispatch_sse_block(
                                    &on_event,
                                    &mut event_name,
                                    &mut event_id,
                                    &mut data_lines,
                                );
                                break;
                            }
                        }
                    }
                }
                emit_stream_closed(&on_event);
            },
            stream_span,
        ),
        hub,
    ));

    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn orch_stream_stop(state: State<'_, AppState>, stream_key: String) {
    if let Some(cancel) = state.active_streams.lock().remove(&stream_key) {
        cancel.cancel();
    }
}

#[tauri::command]
#[specta::specta]
pub async fn get_auth_user(state: State<'_, AppState>) -> Result<Option<AuthUser>, String> {
    if let Some(token) = state.access_token() {
        match auth::get_user(token.expose_secret()).await {
            Ok(profile) => {
                state.set_authenticated_user(&profile.id);
                auth::save_cached_user_async(state.data_dir.clone(), profile.clone()).await;
                return Ok(Some(profile));
            }
            Err(error) if error.is_transient() => {
                if let Some(user) = cached_user(&state).await {
                    return Ok(Some(user));
                }
            }
            Err(_) => state.set_token(None),
        }
    }
    match state.ensure_fresh_token().await {
        Ok(()) => {
            let Some(token) = state.access_token() else {
                return Ok(None);
            };
            match auth::get_user(token.expose_secret()).await {
                Ok(profile) => {
                    state.set_authenticated_user(&profile.id);
                    auth::save_cached_user_async(state.data_dir.clone(), profile.clone()).await;
                    Ok(Some(profile))
                }
                Err(error) if error.is_transient() => Ok(cached_user(&state).await),
                Err(error) => Err(error.to_string()),
            }
        }
        Err(AppError::NoToken) => Ok(None),
        Err(error) if error.is_fatal_auth() => {
            state.sign_out().await;
            Ok(None)
        }
        Err(error) => cached_user(&state)
            .await
            .map(Some)
            .ok_or_else(|| format!("Could not reach the sign-in service: {error}")),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn get_auth_token(
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<String, String> {
    if force_refresh.unwrap_or(false) {
        state.set_token(None);
    }
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    state.require_token_str().map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn get_oauth_url(state: State<'_, AppState>) -> Result<String, String> {
    let (auth_uri, pkce) = auth::start_pkce_signin().map_err(|e| e.to_string())?;
    state.mark_sign_in_started(pkce);
    Ok(auth_uri)
}

#[tauri::command]
#[specta::specta]
pub async fn sign_out_auth(state: State<'_, AppState>) -> Result<(), String> {
    state.sign_out().await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn resolve_local_dir(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed == "local://scratch" || trimmed == "scratch" {
        let scratch = state.scratch_dir();
        let display = scratch.to_string_lossy().into_owned();
        state.watch_local_dir(Some(scratch));
        return Ok(display);
    }
    let resolved = dunce::canonicalize(PathBuf::from(trimmed))
        .map_err(|e| format!("cannot resolve path: {e}"))?;
    if !resolved.is_dir() {
        return Err(format!("not a directory: {path}"));
    }
    let display = resolved.to_string_lossy().into_owned();
    state.watch_local_dir(Some(resolved));
    Ok(display)
}

#[tauri::command]
#[specta::specta]
pub async fn create_local_workspace(
    state: State<'_, AppState>,
    parent_dir: String,
    folder_name: String,
    init_git: bool,
) -> Result<String, String> {
    let clean_name = folder_name.trim();
    if clean_name.is_empty()
        || clean_name == "."
        || clean_name == ".."
        || clean_name.contains('/')
        || clean_name.contains('\\')
    {
        return Err("Enter a valid folder name without path separators.".to_string());
    }
    let parent = dunce::canonicalize(PathBuf::from(parent_dir.trim()))
        .map_err(|e| format!("cannot open parent folder: {e}"))?;
    if !parent.is_dir() {
        return Err("Selected parent location is not a folder.".to_string());
    }
    let target = parent.join(clean_name);
    if target.exists() {
        return Err(format!("Folder '{}' already exists.", clean_name));
    }
    tokio::fs::create_dir(&target)
        .await
        .map_err(|e| format!("Could not create folder: {e}"))?;
    let canonical = dunce::canonicalize(&target)
        .map_err(|e| format!("cannot resolve created folder: {e}"))?;
    if init_git {
        let dir = canonical.clone();
        let output = tokio::task::spawn_blocking(move || {
            std::process::Command::new("git")
                .arg("init")
                .current_dir(&dir)
                .output()
        })
        .await
        .map_err(|e| format!("git init task failed: {e}"))?
        .map_err(|e| format!("git init failed: {e}"))?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(if err.is_empty() {
                "git init failed".to_string()
            } else {
                format!("git init failed: {err}")
            });
        }
    }
    let display = canonical.to_string_lossy().into_owned();
    state.watch_local_dir(Some(canonical));
    Ok(display)
}

#[tauri::command]
#[specta::specta]
pub async fn read_local_file_bytes(path: String) -> Result<LocalFileBytes, String> {
    const MAX_LOCAL_FILE_BYTES: u64 = 30 * 1024 * 1024;
    let target = PathBuf::from(path.trim());
    let meta = tokio::fs::metadata(&target)
        .await
        .map_err(|e| format!("failed to inspect file: {e}"))?;
    if !meta.is_file() {
        return Err("Selected path is not a regular file.".to_string());
    }
    if meta.len() > MAX_LOCAL_FILE_BYTES {
        return Err("File exceeds maximum attachment size of 30 MB.".to_string());
    }
    let bytes = tokio::fs::read(&target)
        .await
        .map_err(|e| format!("failed to read file: {e}"))?;
    let mime_type = mime_guess::from_path(&target)
        .first_raw()
        .unwrap_or("application/octet-stream")
        .to_string();
    Ok(LocalFileBytes { bytes, mime_type })
}

#[tauri::command]
pub async fn start_dictation(
    state: State<'_, AppState>,
    on_event: Channel<DictationEvent>,
) -> Result<(), String> {
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    let handle = dictation::start(
        state.http.clone(),
        state.gateway_url.clone(),
        state.token.clone(),
        on_event,
    )
    .await
    .map_err(|e| e.to_string())?;
    if let Some(prev) = state.dictation.lock().replace(handle) {
        prev.cancel();
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn stop_dictation(state: State<'_, AppState>) -> Result<(), String> {
    if let Some(handle) = state.dictation.lock().take() {
        handle.stop();
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn report_error(message: String, kind: Option<String>) {
    let label = kind.as_deref().unwrap_or("FrontendError");
    tracing::error!(kind = label, "frontend error: {message}");
    sentry::with_scope(
        |scope| {
            scope.set_tag("error.kind", label);
            scope.set_tag("error.source", "ipc.report_error");
        },
        || {
            sentry::capture_message(&format!("[{label}] {message}"), sentry::Level::Error);
        },
    );
}

fn parse_version_tuple(raw: &str) -> Option<(u64, u64, u64)> {
    let cleaned = raw.trim().trim_start_matches('v').trim_start_matches("code-v");
    let core = cleaned.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next().unwrap_or("0").parse().ok()?;
    let patch = parts.next().unwrap_or("0").parse().ok()?;
    Some((major, minor, patch))
}

#[tauri::command]
#[specta::specta]
pub async fn check_macos_update(app: AppHandle) -> Result<Option<MacOsUpdateInfo>, String> {
    const MANIFEST_URL: &str =
        "https://github.com/sameer786ss/orch/releases/latest/download/code-latest.json";
    let current = app.package_info().version.to_string();
    let Some(current_tuple) = parse_version_tuple(&current) else {
        return Ok(None);
    };
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(format!("Orch-Desktop/{current}"))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(MANIFEST_URL)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Update check failed (HTTP {})", resp.status()));
    }
    let body: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let Some(remote_version) = body.get("version").and_then(|v| v.as_str()).map(str::trim) else {
        return Ok(None);
    };
    let Some(remote_tuple) = parse_version_tuple(remote_version) else {
        return Ok(None);
    };
    if remote_tuple <= current_tuple {
        return Ok(None);
    }
    let clean_ver = remote_version
        .trim_start_matches('v')
        .trim_start_matches("code-v")
        .to_string();
    let tag = body
        .get("tag")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format!("code-v{clean_ver}"));
    let download_url = body
        .get("macos")
        .and_then(|m| m.get("universal"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| {
            format!("https://github.com/sameer786ss/orch/releases/download/{tag}/Orch-macOS.dmg")
        });
    Ok(Some(MacOsUpdateInfo {
        version: clean_ver,
        tag,
        download_url,
    }))
}

#[tauri::command]
pub async fn orch_terminal_open(
    state: State<'_, AppState>,
    id: String,
    workspace: String,
    cols: u16,
    rows: u16,
    on_event: Channel<TerminalChannelEvent>,
) -> Result<(), String> {
    if let Some(prev) = state.local_terminals.lock().remove(&id) {
        prev.kill();
    }
    let opened = state
        .local_backend
        .open_terminal(&local_user(), &workspace, cols, rows)
        .await
        .map_err(|e| e.to_string())?;
    state.local_terminals.lock().insert(id.clone(), opened.session);
    let local_terms = state.local_terminals.clone();
    let mut output_rx = opened.output_rx;
    let hub = std::sync::Arc::new(sentry::Hub::new_from_top(sentry::Hub::current()));
    let term_span = tracing::info_span!(
        "ipc.local_terminal",
        terminal_id = %id,
        workspace = %workspace,
        cols = cols,
        rows = rows
    );
    tauri::async_runtime::spawn(sentry::SentryFutureExt::bind_hub(
        tracing::Instrument::instrument(
            async move {
                let mut pending = Vec::<u8>::new();
                while let Some(chunk) = output_rx.recv().await {
                    if !chunk.is_empty() {
                        let data = push_utf8_chunk(&mut pending, chunk.as_ref());
                        if !data.is_empty() {
                            let _ = on_event.send(TerminalChannelEvent::Data { data });
                        }
                    }
                }
                if !pending.is_empty() {
                    let tail = String::from_utf8_lossy(&pending).into_owned();
                    let _ = on_event.send(TerminalChannelEvent::Data { data: tail });
                }
                local_terms.lock().remove(&id);
                let _ = on_event.send(TerminalChannelEvent::Exit);
            },
            term_span,
        ),
        hub,
    ));
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn orch_terminal_write(
    state: State<'_, AppState>,
    id: String,
    data: String,
) -> Result<(), String> {
    let local = state.local_terminals.lock().get(&id).cloned();
    let Some(session) = local else {
        return Err("Local terminal session not found".to_string());
    };
    session
        .write(data.into_bytes())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn orch_terminal_resize(
    state: State<'_, AppState>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let local = state.local_terminals.lock().get(&id).cloned();
    let Some(session) = local else {
        return Err("Local terminal session not found".to_string());
    };
    session
        .resize(cols, rows)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
pub fn orch_terminal_close(state: State<'_, AppState>, id: String) {
    if let Some(session) = state.local_terminals.lock().remove(&id) {
        session.kill();
    }
}
