use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use backon::{ExponentialBuilder, Retryable};
use bytes::Bytes;
use eventsource_stream::Eventsource;
use futures::StreamExt;
use http::header::{HeaderName, HeaderValue};
use http::Method;
use orch_engine::error::AppError;
use orch_protocol::events::{SessionStreamEvent, UserEvent};
use orchd::{OrchBackend, OrchUser};
use parking_lot::Mutex;
use secrecy::ExposeSecret;
use serde::Serialize;
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::{AppHandle, State};
use tokio::sync::broadcast::error::RecvError;
use tokio_util::sync::CancellationToken;
use tower::ServiceExt;

use crate::auth::{self, user_display_from_profile};
use crate::dictation;
use crate::state::AppState;
use crate::types::{DictationEvent, LocalFileBytes, MacOsUpdateInfo, UserDisplay};

const MAX_LOCAL_RESPONSE_BYTES: usize = 128 * 1024 * 1024;
const STREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(65);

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

async fn cloud_token(state: &AppState) -> Result<String, String> {
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    state.require_token_str().map_err(|e| e.to_string())
}

async fn cached_display(state: &AppState) -> Option<UserDisplay> {
    let profile = auth::load_cached_user_async(state.data_dir.clone()).await?;
    state.set_authenticated_user(&profile.id);
    Some(user_display_from_profile(&profile))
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
    let target = header_val("x-orch-target").unwrap_or_else(|| "cloud".to_string());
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

    if target == "local" {
        let _ = state.ensure_fresh_token().await;
        let local_path = if path.starts_with("/cloud/") || path == "/cloud" {
            path
        } else {
            format!("/cloud{path}")
        };
        let mut builder = axum::http::Request::builder()
            .method(method.clone())
            .uri(&local_path);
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
        let resp = state
            .local_router
            .clone()
            .oneshot(axum_req)
            .await
            .map_err(|err| format!("local router error: {err}"))?;
        let status = resp.status().as_u16();
        let mut resp_headers = HashMap::new();
        for (k, v) in resp.headers() {
            if let Ok(val_str) = v.to_str() {
                resp_headers.insert(k.as_str().to_string(), val_str.to_string());
            }
        }
        let out_bytes = axum::body::to_bytes(resp.into_body(), MAX_LOCAL_RESPONSE_BYTES)
            .await
            .map_err(|e| format!("failed to read local response body: {e}"))?;
        return pack_fetch_response(status, resp_headers, &out_bytes);
    }

    let url = format!("{}{}", state.gateway_url, path);
    let mut token = cloud_token(&state).await?;
    for attempt in 0..2 {
        let mut builder = state.http.request(method.clone(), &url).bearer_auth(&token);
        for (k, v) in &forwarded_headers {
            let lower = k.to_ascii_lowercase();
            if matches!(lower.as_str(), "host" | "content-length" | "authorization") {
                continue;
            }
            builder = builder.header(k.as_str(), v.as_str());
        }
        if !body_bytes.is_empty() && !matches!(method, Method::GET | Method::HEAD) {
            builder = builder.body(body_bytes.clone());
        }
        let resp = builder
            .send()
            .await
            .map_err(|e| format!("cloud request failed: {e}"))?;
        if resp.status() == reqwest::StatusCode::UNAUTHORIZED && attempt == 0 {
            state.set_token(None);
            token = cloud_token(&state).await?;
            continue;
        }
        let status = resp.status().as_u16();
        let mut resp_headers = HashMap::new();
        for (k, v) in resp.headers() {
            if let Ok(val_str) = v.to_str() {
                resp_headers.insert(k.as_str().to_string(), val_str.to_string());
            }
        }
        let out_bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("failed to read cloud response body: {e}"))?;
        return pack_fetch_response(status, resp_headers, &out_bytes);
    }

    Err("Cloud request failed after auth refresh".to_string())
}

fn parse_local_session_stream_path(path: &str) -> Option<(String, i64)> {
    let (route_path, query_str) = path.split_once('?').unwrap_or((path, ""));
    let stripped = route_path
        .strip_prefix("/cloud/sessions/")
        .or_else(|| route_path.strip_prefix("/sessions/"))?;
    let session_id = stripped.strip_suffix("/stream")?.trim().to_string();
    if session_id.is_empty() {
        return None;
    }
    let query_seq = query_str
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .find(|(k, _)| *k == "afterSeq" || *k == "after_seq")
        .and_then(|(_, v)| v.parse::<i64>().ok())
        .unwrap_or(0);
    Some((session_id, query_seq.max(0)))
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

#[tauri::command]
pub async fn orch_stream(
    app: AppHandle,
    state: State<'_, AppState>,
    target: String,
    path: String,
    stream_key: String,
    after_seq: Option<i64>,
    on_event: Channel<serde_json::Value>,
) -> Result<(), String> {
    let cancel = CancellationToken::new();
    if let Some(prev) = state.active_streams.lock().insert(stream_key.clone(), cancel.clone()) {
        prev.cancel();
    }

    if target == "local" {
        let is_user_events = path == "/cloud/events" || path == "/events";
        if is_user_events {
            let hub = state.local_backend.user_events().clone();
            let mut rx = hub.subscribe("local");
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::select! {
                        biased;
                        _ = cancel.cancelled() => break,
                        msg = rx.recv() => match msg {
                            Ok(event) => {
                                if matches!(event, UserEvent::Heartbeat) {
                                    continue;
                                }
                                let seq = event.seq().map(|s| s.to_string());
                                let name = event.event_name();
                                if let Ok(data) = serde_json::to_value(&event) {
                                    if !emit_stream_event(&on_event, name, seq, data) {
                                        break;
                                    }
                                }
                            }
                            Err(RecvError::Lagged(_)) => {
                                let resync = UserEvent::ResyncRequired {
                                    seq: hub.next_seq(),
                                    reason: "event stream lagged".to_string(),
                                };
                                if let Ok(data) = serde_json::to_value(&resync) {
                                    let _ = emit_stream_event(
                                        &on_event,
                                        resync.event_name(),
                                        resync.seq().map(|s| s.to_string()),
                                        data,
                                    );
                                }
                            }
                            Err(RecvError::Closed) => break,
                        }
                    }
                }
                hub.cleanup_if_empty("local");
                emit_stream_closed(&on_event);
            });
            return Ok(());
        }

        let Some((session_id, query_seq)) = parse_local_session_stream_path(&path) else {
            return Err(format!("Unsupported local stream path: {path}"));
        };
        let initial_cursor = after_seq.unwrap_or(query_seq).max(0);
        let backend = state.local_backend.clone();
        tauri::async_runtime::spawn(async move {
            let mut cursor = initial_cursor;
            loop {
                if cancel.is_cancelled() {
                    break;
                }
                let mut rx = match backend.stream_session(&local_user(), &session_id, cursor).await {
                    Ok(rx) => rx,
                    Err(err) => {
                        emit_stream_error(&on_event, err.to_string(), true);
                        break;
                    }
                };
                let mut terminal_done = false;
                loop {
                    tokio::select! {
                        biased;
                        _ = cancel.cancelled() => {
                            terminal_done = true;
                            break;
                        }
                        item = rx.recv() => match item {
                            Some(ev) => {
                                if matches!(ev, SessionStreamEvent::Heartbeat) {
                                    continue;
                                }
                                if let Some(seq) = ev.seq() {
                                    cursor = cursor.max(seq);
                                }
                                let is_done = matches!(ev, SessionStreamEvent::Done { .. });
                                let name = ev.event_name();
                                let id = ev.seq().map(|s| s.to_string());
                                if let Ok(data) = serde_json::to_value(&ev) {
                                    if !emit_stream_event(&on_event, name, id, data) {
                                        terminal_done = true;
                                        break;
                                    }
                                }
                                if is_done {
                                    terminal_done = true;
                                    break;
                                }
                            }
                            None => break,
                        }
                    }
                }
                if terminal_done {
                    break;
                }
            }
            emit_stream_closed(&on_event);
        });
        return Ok(());
    }

    let gateway_url = state.gateway_url.clone();
    let http = state.streaming_http.clone();
    let initial_cursor = after_seq.unwrap_or(0).max(0);
    let is_session_stream = path.contains("/sessions/") && path.contains("/stream");

    tauri::async_runtime::spawn(async move {
        use tauri::Manager;
        let mut cursor = initial_cursor;
        let mut attempts: u32 = 0;

        while !cancel.is_cancelled() {
            let st = app.state::<AppState>();
            if let Err(err) = st.ensure_fresh_token().await {
                if err.is_fatal_auth() {
                    emit_stream_error(&on_event, err.to_string(), true);
                    break;
                }
                attempts = attempts.saturating_add(1);
                if is_session_stream && attempts > 6 {
                    emit_stream_error(&on_event, err.to_string(), true);
                    break;
                }
                tokio::select! {
                    _ = cancel.cancelled() => break,
                    _ = tokio::time::sleep(Duration::from_millis(500 * attempts.min(8) as u64)) => continue,
                }
            }
            let Ok(tok) = st.require_token_str() else {
                break;
            };

            let url = format!("{gateway_url}{path}");
            let connect = || async {
                let mut req = http
                    .get(&url)
                    .bearer_auth(&tok)
                    .header("accept", "text/event-stream");
                if cursor > 0 {
                    req = req.header("last-event-id", cursor.to_string());
                }
                req.send().await
            };

            let resp = match connect
                .retry(
                    ExponentialBuilder::default()
                        .with_min_delay(Duration::from_millis(250))
                        .with_max_delay(Duration::from_secs(4))
                        .with_max_times(3),
                )
                .when(|_| !cancel.is_cancelled())
                .await
            {
                Ok(r) => r,
                Err(err) => {
                    attempts = attempts.saturating_add(1);
                    if is_session_stream && attempts > 6 {
                        emit_stream_error(&on_event, format!("stream connection failed: {err}"), true);
                        break;
                    }
                    tokio::select! {
                        _ = cancel.cancelled() => break,
                        _ = tokio::time::sleep(Duration::from_millis(400 * attempts.min(8) as u64)) => continue,
                    }
                }
            };

            let status = resp.status();
            if status == reqwest::StatusCode::UNAUTHORIZED {
                st.set_token(None);
                attempts = attempts.saturating_add(1);
                if attempts > 3 {
                    emit_stream_error(&on_event, "HTTP 401: Unauthorized".to_string(), true);
                    break;
                }
                continue;
            }
            if !status.is_success() {
                let body = resp.text().await.unwrap_or_default();
                let msg = if body.is_empty() {
                    format!("HTTP {status}")
                } else {
                    format!("HTTP {status}: {body}")
                };
                emit_stream_error(&on_event, msg, status.is_client_error());
                if status.is_client_error() {
                    break;
                }
                attempts = attempts.saturating_add(1);
                if is_session_stream && attempts > 6 {
                    break;
                }
                tokio::select! {
                    _ = cancel.cancelled() => break,
                    _ = tokio::time::sleep(Duration::from_secs(1)) => continue,
                }
            }

            attempts = 0;
            let mut stream = resp.bytes_stream().eventsource();
            let mut finished = false;
            loop {
                tokio::select! {
                    biased;
                    _ = cancel.cancelled() => {
                        finished = true;
                        break;
                    }
                    _ = tokio::time::sleep(STREAM_IDLE_TIMEOUT) => {
                        break;
                    }
                    item = stream.next() => match item {
                        Some(Ok(sse)) => {
                            let trimmed = sse.data.trim();
                            if trimmed.is_empty() || sse.event == "heartbeat" {
                                continue;
                            }
                            if let Ok(id_num) = sse.id.trim().parse::<i64>() {
                                cursor = cursor.max(id_num);
                            }
                            let Ok(data) = serde_json::from_str::<serde_json::Value>(trimmed) else {
                                continue;
                            };
                            if data.get("type").and_then(|v| v.as_str()) == Some("heartbeat") {
                                continue;
                            }
                            if let Some(seq_num) = data.get("seq").and_then(|v| v.as_i64()) {
                                cursor = cursor.max(seq_num);
                            }
                            let is_done = data.get("type").and_then(|v| v.as_str()) == Some("done");
                            if !emit_stream_event(
                                &on_event,
                                &sse.event,
                                (!sse.id.is_empty()).then_some(sse.id),
                                data,
                            ) {
                                finished = true;
                                break;
                            }
                            if is_done {
                                finished = true;
                                break;
                            }
                        }
                        Some(Err(_)) | None => break,
                    }
                }
            }
            if finished {
                break;
            }
        }
        emit_stream_closed(&on_event);
    });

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
pub async fn get_auth_user(state: State<'_, AppState>) -> Result<Option<UserDisplay>, String> {
    if let Some(token) = state.access_token() {
        match auth::get_user(token.expose_secret()).await {
            Ok(profile) => {
                state.set_authenticated_user(&profile.id);
                auth::save_cached_user_async(state.data_dir.clone(), profile.clone()).await;
                return Ok(Some(user_display_from_profile(&profile)));
            }
            Err(error) if error.is_transient() => {
                if let Some(display) = cached_display(&state).await {
                    return Ok(Some(display));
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
                    Ok(Some(user_display_from_profile(&profile)))
                }
                Err(error) if error.is_transient() => Ok(cached_display(&state).await),
                Err(error) => Err(error.to_string()),
            }
        }
        Err(AppError::NoToken) => Ok(None),
        Err(error) if error.is_fatal_auth() => {
            state.sign_out().await;
            Ok(None)
        }
        Err(error) => cached_display(&state)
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
    sentry::capture_message(&format!("[{label}] {message}"), sentry::Level::Error);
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
    let arch_key = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
    let default_dmg = if cfg!(target_arch = "aarch64") {
        "Orch-macOS-arm64.dmg"
    } else {
        "Orch-macOS-x64.dmg"
    };
    let download_url = body
        .get("macos")
        .and_then(|m| m.get(arch_key))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| {
            format!("https://github.com/sameer786ss/orch/releases/download/{tag}/{default_dmg}")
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
    target: String,
    id: String,
    workspace: String,
    cols: u16,
    rows: u16,
    on_event: Channel<TerminalChannelEvent>,
) -> Result<(), String> {
    if let Some(prev) = state.local_terminals.lock().remove(&id) {
        prev.kill();
    }
    state.terminals.close(&id);
    if target == "local" {
        let opened = state
            .local_backend
            .open_terminal(&local_user(), &workspace, cols, rows)
            .await
            .map_err(|e| e.to_string())?;
        state.local_terminals.lock().insert(id.clone(), opened.session);
        let local_terms = state.local_terminals.clone();
        let mut output_rx = opened.output_rx;
        tauri::async_runtime::spawn(async move {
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
        });
        return Ok(());
    }

    let token = cloud_token(&state).await?;
    let ch_data = on_event.clone();
    let ch_exit = on_event.clone();
    let ch_err = on_event;
    let pending_data = Arc::new(Mutex::new(Vec::<u8>::new()));
    let pending_exit = pending_data.clone();
    state
        .terminals
        .open(
            &state.http,
            &state.gateway_url,
            &token,
            id,
            &workspace,
            cols,
            rows,
            || {},
            move |chunk| {
                let data = push_utf8_chunk(&mut pending_data.lock(), &chunk);
                if !data.is_empty() {
                    let _ = ch_data.send(TerminalChannelEvent::Data { data });
                }
            },
            move || {
                let tail = {
                    let mut buf = pending_exit.lock();
                    let s = String::from_utf8_lossy(&buf).into_owned();
                    buf.clear();
                    s
                };
                if !tail.is_empty() {
                    let _ = ch_exit.send(TerminalChannelEvent::Data { data: tail });
                }
                let _ = ch_exit.send(TerminalChannelEvent::Exit);
            },
            move |message| {
                let _ = ch_err.send(TerminalChannelEvent::Error { message });
            },
        )
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
#[specta::specta]
pub async fn orch_terminal_write(
    state: State<'_, AppState>,
    id: String,
    data: String,
) -> Result<(), String> {
    let local = state.local_terminals.lock().get(&id).cloned();
    if let Some(session) = local {
        session
            .write(data.into_bytes())
            .await
            .map_err(|e| e.to_string())
    } else {
        state
            .terminals
            .write(&id, data.into_bytes())
            .map_err(|e| e.message)
    }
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
    if let Some(session) = local {
        session
            .resize(cols, rows)
            .await
            .map_err(|e| e.to_string())
    } else {
        state
            .terminals
            .resize(&id, cols, rows)
            .map_err(|e| e.message)
    }
}

#[tauri::command]
#[specta::specta]
pub fn orch_terminal_close(state: State<'_, AppState>, id: String) {
    if let Some(session) = state.local_terminals.lock().remove(&id) {
        session.kill();
    }
    state.terminals.close(&id);
}
