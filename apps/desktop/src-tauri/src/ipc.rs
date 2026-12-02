use std::future::Future;
use std::path::PathBuf;
use std::sync::Arc;

use orch_client_core::error::{ClientError, ClientResult};
use orch_client_core::http::OrchHttpClient;
use orch_engine::error::AppError;
use orch_protocol::events::{
    BlobRef, SessionPageRequest, SessionPageResponse, SessionStreamEvent, UserEvent,
};
use orch_protocol::models::{
    BootstrapResponse, BudgetDto, CloudChatStreamRequest, CloudDirListing, CloudFileContent,
    CloudFileListResponse, CloudProjectDto, ConnectorDto, CreateProjectRequest,
};
use orch_protocol::views::{AttachmentView, SessionPatch};
use orchd::{OrchBackend, OrchUser};
use parking_lot::Mutex;
use secrecy::ExposeSecret;
use serde::Serialize;
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};
use tokio_util::sync::CancellationToken;

use crate::auth::{self, user_display_from_profile};
use crate::dictation;
use crate::state::AppState;
use crate::types::{DictationEvent, LocalFileBytes, MacOsUpdateInfo, UserDisplay};

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum StreamChannelEvent {
    Patch { patch: SessionPatch },
    Error { message: String },
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TerminalChannelEvent {
    Data { data: String },
    Error { message: String },
    Exit,
}

fn local_user() -> OrchUser {
    OrchUser {
        id: "local".to_string(),
    }
}

fn fmt_err(err: ClientError) -> String {
    let msg = err.message;
    if err.status == Some(401)
        && !msg.contains("401")
        && !msg.to_ascii_lowercase().contains("unauthorized")
    {
        format!("HTTP 401: {msg}")
    } else {
        msg
    }
}

async fn cloud_token(state: &AppState) -> Result<String, String> {
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    state.require_token_str().map_err(|e| e.to_string())
}

async fn with_cloud<T, F, Fut>(state: &AppState, mut op: F) -> Result<T, String>
where
    F: FnMut(OrchHttpClient, String) -> Fut,
    Fut: Future<Output = ClientResult<T>>,
{
    let token = cloud_token(state).await?;
    match op(state.core.clone(), token).await {
        Ok(val) => Ok(val),
        Err(err) if err.status == Some(401) => {
            state.set_token(None);
            let fresh = cloud_token(state).await?;
            op(state.core.clone(), fresh).await.map_err(fmt_err)
        }
        Err(err) => Err(fmt_err(err)),
    }
}

fn cloud_token_fetcher(
    app: AppHandle,
) -> impl Fn() -> std::pin::Pin<Box<dyn Future<Output = ClientResult<String>> + Send>> + Send + Sync
{
    move || {
        let app = app.clone();
        Box::pin(async move {
            let st = app.state::<AppState>();
            st.ensure_fresh_token()
                .await
                .map_err(|e| ClientError::other(e.to_string()))?;
            st.require_token_str()
                .map_err(|e| ClientError::other(e.to_string()))
        })
    }
}

fn handle_stream_event(
    state: &AppState,
    epoch: u64,
    ev: SessionStreamEvent,
    on_event: &Channel<StreamChannelEvent>,
) -> bool {
    if !state.session_epoch.is_current(epoch) {
        return false;
    }
    let outcome = state.session_state.lock().apply_stream_event(&ev);
    for patch in outcome.patches {
        let _ = on_event.send(StreamChannelEvent::Patch { patch });
    }
    outcome.needs_resync
}

async fn drain_local_rx<B: AsRef<[u8]>>(
    state: &AppState,
    epoch: u64,
    mut rx: tokio::sync::mpsc::Receiver<B>,
    cancel: &CancellationToken,
    on_event: &Channel<StreamChannelEvent>,
) -> bool {
    loop {
        let chunk = tokio::select! {
            biased;
            _ = cancel.cancelled() => return true,
            item = rx.recv() => match item {
                Some(b) => b,
                None => return false,
            },
        };
        let Ok(text) = std::str::from_utf8(chunk.as_ref()) else {
            continue;
        };
        for line in text.lines() {
            let Some(data) = line.strip_prefix("data:") else {
                continue;
            };
            let trimmed = data.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(parsed) = serde_json::from_str::<SessionStreamEvent>(trimmed) else {
                continue;
            };
            if matches!(parsed, SessionStreamEvent::Heartbeat) {
                continue;
            }
            let is_done = matches!(parsed, SessionStreamEvent::Done { .. });
            let needs_resync = handle_stream_event(state, epoch, parsed, on_event);
            if is_done {
                return true;
            }
            if needs_resync {
                return false;
            }
        }
    }
}

async fn run_local_stream<B: AsRef<[u8]>>(
    state: &AppState,
    epoch: u64,
    session_id: &str,
    initial_rx: tokio::sync::mpsc::Receiver<B>,
    cancel: CancellationToken,
    on_event: &Channel<StreamChannelEvent>,
) -> Result<(), String> {
    if drain_local_rx(state, epoch, initial_rx, &cancel, on_event).await {
        return Ok(());
    }
    while !cancel.is_cancelled() && state.session_epoch.is_current(epoch) {
        let cursor = state.session_state.lock().last_seq;
        let rx = state
            .local_backend
            .stream_session(&local_user(), session_id, cursor)
            .await
            .map_err(|e| e.to_string())?;
        if drain_local_rx(state, epoch, rx, &cancel, on_event).await {
            break;
        }
    }
    Ok(())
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

async fn cached_display(state: &AppState) -> Option<UserDisplay> {
    let profile = auth::load_cached_user_async(state.data_dir.clone()).await?;
    state.set_authenticated_user(&profile.id);
    Some(user_display_from_profile(&profile))
}

#[tauri::command]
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
pub async fn get_oauth_url(state: State<'_, AppState>) -> Result<String, String> {
    let (auth_uri, pkce) = auth::start_pkce_signin().map_err(|e| e.to_string())?;
    state.mark_sign_in_started(pkce);
    Ok(auth_uri)
}

#[tauri::command]
pub async fn sign_out_auth(state: State<'_, AppState>) -> Result<(), String> {
    state.sign_out().await;
    Ok(())
}

#[tauri::command]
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
    let handle = dictation::start(state.core.clone(), state.token.clone(), on_event)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(prev) = state.dictation.lock().replace(handle) {
        prev.cancel();
    }
    Ok(())
}

#[tauri::command]
pub async fn stop_dictation(state: State<'_, AppState>) -> Result<(), String> {
    if let Some(handle) = state.dictation.lock().take() {
        handle.stop();
    }
    Ok(())
}

#[tauri::command]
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
pub async fn check_macos_update(app: AppHandle) -> Result<Option<MacOsUpdateInfo>, String> {
    const MANIFEST_URL: &str =
        "https://github.com/sameer786ss/orch/releases/latest/download/code-latest.json";
    let current = app.package_info().version.to_string();
    let Some(current_tuple) = parse_version_tuple(&current) else {
        return Ok(None);
    };
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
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
pub async fn orch_bootstrap(state: State<'_, AppState>) -> Result<BootstrapResponse, String> {
    with_cloud(&state, |http, tok| async move { http.bootstrap(&tok).await }).await
}

#[tauri::command]
pub async fn orch_budget(state: State<'_, AppState>) -> Result<BudgetDto, String> {
    with_cloud(&state, |http, tok| async move { http.budget(&tok).await }).await
}

#[tauri::command]
pub async fn orch_connectors_list(state: State<'_, AppState>) -> Result<Vec<ConnectorDto>, String> {
    with_cloud(&state, |http, tok| async move { http.connectors_list(&tok).await }).await
}

#[tauri::command]
pub async fn orch_connector_connect(
    state: State<'_, AppState>,
    toolkit: String,
    platform: String,
) -> Result<String, String> {
    with_cloud(&state, |http, tok| {
        let tk = toolkit.clone();
        let pf = platform.clone();
        async move { http.composio_connect(&tok, &tk, &pf).await }
    })
    .await
}

#[tauri::command]
pub async fn orch_connector_disconnect(
    state: State<'_, AppState>,
    toolkit: String,
) -> Result<(), String> {
    with_cloud(&state, |http, tok| {
        let tk = toolkit.clone();
        async move { http.connector_disconnect(&tok, &tk).await }
    })
    .await
}

#[tauri::command]
pub async fn orch_projects_list(
    state: State<'_, AppState>,
    target: String,
) -> Result<Vec<CloudProjectDto>, String> {
    if target == "local" {
        state
            .local_backend
            .list_projects(&local_user())
            .await
            .map_err(|e| e.to_string())
    } else {
        with_cloud(&state, |http, tok| async move {
            http.cloud_projects(&tok).await
        })
        .await
    }
}

#[tauri::command]
pub async fn orch_project_create(
    state: State<'_, AppState>,
    target: String,
    name: String,
    path: Option<String>,
    repo_url: Option<String>,
) -> Result<CloudProjectDto, String> {
    if target == "local" {
        state
            .local_backend
            .create_project(&local_user(), CreateProjectRequest { name, path, repo_url })
            .await
            .map_err(|e| e.to_string())
    } else {
        with_cloud(&state, |http, tok| {
            let n = name.clone();
            let p = path.clone();
            let r = repo_url.clone();
            async move { http.create_cloud_project(&tok, &n, p, r).await }
        })
        .await
    }
}

#[tauri::command]
pub async fn orch_project_delete(
    state: State<'_, AppState>,
    target: String,
    project_id: String,
) -> Result<(), String> {
    if target == "local" {
        state
            .local_backend
            .delete_project(&local_user(), &project_id)
            .await
            .map_err(|e| e.to_string())
    } else {
        with_cloud(&state, |http, tok| {
            let pid = project_id.clone();
            async move { http.delete_cloud_project(&tok, &pid).await }
        })
        .await
    }
}

#[tauri::command]
pub async fn orch_sessions_list(
    state: State<'_, AppState>,
    target: String,
    workspace: Option<String>,
    limit: Option<u32>,
    cursor: Option<String>,
) -> Result<SessionPageResponse, String> {
    let req = SessionPageRequest {
        workspace,
        limit: limit.map(|v| v as usize),
        cursor,
    };
    if target == "local" {
        state
            .local_backend
            .list_sessions(&local_user(), req)
            .await
            .map_err(|e| e.to_string())
    } else {
        with_cloud(&state, |http, tok| {
            let r = req.clone();
            async move { http.cloud_sessions(&tok, &r).await }
        })
        .await
    }
}

#[tauri::command]
pub async fn orch_session_delete(
    state: State<'_, AppState>,
    target: String,
    session_id: String,
) -> Result<(), String> {
    if target == "local" {
        state
            .local_backend
            .delete_session(&local_user(), &session_id)
            .await
            .map_err(|e| e.to_string())
    } else {
        with_cloud(&state, |http, tok| {
            let sid = session_id.clone();
            async move { http.delete_cloud_session(&tok, &sid).await }
        })
        .await
    }
}

#[tauri::command]
pub fn orch_session_reset(state: State<'_, AppState>) -> SessionPatch {
    state.session_epoch.next();
    if let Some(cancel) = state.stream_cancel.lock().take() {
        cancel.cancel();
    }
    state.session_state.lock().reset()
}

#[tauri::command]
pub async fn orch_session_load(
    state: State<'_, AppState>,
    target: String,
    session_id: String,
    limit: u32,
) -> Result<SessionPatch, String> {
    let epoch = state.session_epoch.next();
    if let Some(cancel) = state.stream_cancel.lock().take() {
        cancel.cancel();
    }
    let page = if target == "local" {
        state
            .local_backend
            .session_history(&local_user(), &session_id, limit as usize, None)
            .await
            .map_err(|e| e.to_string())?
    } else {
        with_cloud(&state, |http, tok| {
            let sid = session_id.clone();
            async move { http.cloud_session_history(&tok, &sid, limit as usize, None).await }
        })
        .await?
    };
    let mut st = state.session_state.lock();
    if !state.session_epoch.is_current(epoch) {
        return Ok(st.reset_patch());
    }
    Ok(st.load_page(session_id, page.records, page.has_more, page.earliest_seq))
}

#[tauri::command]
pub async fn orch_session_load_earlier(
    state: State<'_, AppState>,
    target: String,
    session_id: String,
    limit: u32,
) -> Result<SessionPatch, String> {
    let epoch = state.session_epoch.current();
    let Some(before) = state.session_state.lock().earliest_seq else {
        return Ok(SessionPatch::HistoryPrepended {
            messages: Vec::new(),
            has_more: false,
            earliest_seq: None,
        });
    };
    let page = if target == "local" {
        state
            .local_backend
            .session_history(&local_user(), &session_id, limit as usize, Some(before))
            .await
            .map_err(|e| e.to_string())?
    } else {
        with_cloud(&state, |http, tok| {
            let sid = session_id.clone();
            async move {
                http.cloud_session_history(&tok, &sid, limit as usize, Some(before))
                    .await
            }
        })
        .await?
    };
    let mut st = state.session_state.lock();
    if !state.session_epoch.is_current(epoch) {
        return Ok(SessionPatch::HistoryPrepended {
            messages: Vec::new(),
            has_more: st.has_more,
            earliest_seq: st.earliest_seq,
        });
    }
    Ok(st.prepend_page(page.records, page.has_more, page.earliest_seq))
}

#[tauri::command]
pub fn orch_begin_optimistic_turn(
    state: State<'_, AppState>,
    run_id: String,
    text: String,
    attachments: Vec<AttachmentView>,
) -> Vec<SessionPatch> {
    state
        .session_state
        .lock()
        .begin_optimistic_turn(run_id, &text, attachments)
}

#[tauri::command]
pub fn orch_set_tail_error(state: State<'_, AppState>, message: String) -> SessionPatch {
    state.session_state.lock().set_tail_error(message)
}

#[tauri::command]
pub fn orch_stop_session_stream(state: State<'_, AppState>) {
    if let Some(cancel) = state.stream_cancel.lock().take() {
        cancel.cancel();
    }
}

#[tauri::command]
pub async fn orch_chat_cancel(
    state: State<'_, AppState>,
    target: String,
    session_id: String,
) -> Result<(), String> {
    if target == "local" {
        state
            .local_backend
            .cancel_chat(&local_user(), &session_id)
            .await
            .map_err(|e| e.to_string())
    } else {
        with_cloud(&state, |http, tok| {
            let sid = session_id.clone();
            async move { http.cancel_cloud_chat(&tok, &sid).await }
        })
        .await
    }
}

#[tauri::command]
pub async fn orch_chat_send(
    app: AppHandle,
    state: State<'_, AppState>,
    target: String,
    request: CloudChatStreamRequest,
    on_event: Channel<StreamChannelEvent>,
) -> Result<(), String> {
    let epoch = state.session_epoch.current();
    let cancel = CancellationToken::new();
    if let Some(prev) = state.stream_cancel.lock().replace(cancel.clone()) {
        prev.cancel();
    }
    if target == "local" {
        let _ = state.ensure_fresh_token().await;
        let sid = request.session_id.clone();
        let outcome = match state.local_backend.start_chat(&local_user(), request).await {
            Ok(rx) => run_local_stream(&state, epoch, &sid, rx, cancel, &on_event).await,
            Err(err) => Err(err.to_string()),
        };
        if let Err(msg) = outcome {
            if state.session_epoch.is_current(epoch) {
                let _ = on_event.send(StreamChannelEvent::Error {
                    message: msg.clone(),
                });
            }
            return Err(msg);
        }
        return Ok(());
    }
    let after_seq = state.session_state.lock().last_seq;
    let http = state.core.clone();
    let get_token = cloud_token_fetcher(app);
    let mut outcome = http
        .start_cloud_chat(&get_token, &request, after_seq, cancel.clone(), |ev| {
            handle_stream_event(&state, epoch, ev, &on_event)
        })
        .await;
    if matches!(&outcome, Err(err) if err.status == Some(401))
        && state.session_epoch.is_current(epoch)
        && !cancel.is_cancelled()
    {
        state.set_token(None);
        outcome = http
            .start_cloud_chat(&get_token, &request, after_seq, cancel, |ev| {
                handle_stream_event(&state, epoch, ev, &on_event)
            })
            .await;
    }
    if let Err(err) = outcome {
        if err.status == Some(401) {
            state.set_token(None);
        }
        let msg = fmt_err(err);
        if state.session_epoch.is_current(epoch) {
            let _ = on_event.send(StreamChannelEvent::Error {
                message: msg.clone(),
            });
        }
        return Err(msg);
    }
    Ok(())
}

#[tauri::command]
pub async fn orch_chat_follow(
    app: AppHandle,
    state: State<'_, AppState>,
    target: String,
    session_id: String,
    on_event: Channel<StreamChannelEvent>,
) -> Result<(), String> {
    let epoch = state.session_epoch.current();
    let cancel = CancellationToken::new();
    if let Some(prev) = state.stream_cancel.lock().replace(cancel.clone()) {
        prev.cancel();
    }
    let after_seq = state.session_state.lock().last_seq;
    if target == "local" {
        let outcome = match state
            .local_backend
            .stream_session(&local_user(), &session_id, after_seq)
            .await
        {
            Ok(rx) => run_local_stream(&state, epoch, &session_id, rx, cancel, &on_event).await,
            Err(err) => Err(err.to_string()),
        };
        if let Err(msg) = outcome {
            if state.session_epoch.is_current(epoch) {
                let _ = on_event.send(StreamChannelEvent::Error {
                    message: msg.clone(),
                });
            }
            return Err(msg);
        }
        return Ok(());
    }
    let http = state.core.clone();
    let get_token = cloud_token_fetcher(app);
    let mut outcome = http
        .follow_cloud_session(&get_token, &session_id, after_seq, cancel.clone(), |ev| {
            handle_stream_event(&state, epoch, ev, &on_event)
        })
        .await;
    if matches!(&outcome, Err(err) if err.status == Some(401))
        && state.session_epoch.is_current(epoch)
        && !cancel.is_cancelled()
    {
        state.set_token(None);
        outcome = http
            .follow_cloud_session(&get_token, &session_id, after_seq, cancel, |ev| {
                handle_stream_event(&state, epoch, ev, &on_event)
            })
            .await;
    }
    if let Err(err) = outcome {
        if err.status == Some(401) {
            state.set_token(None);
        }
        let msg = fmt_err(err);
        if state.session_epoch.is_current(epoch) {
            let _ = on_event.send(StreamChannelEvent::Error {
                message: msg.clone(),
            });
        }
        return Err(msg);
    }
    Ok(())
}

#[tauri::command]
pub fn orch_user_events_start(
    app: AppHandle,
    state: State<'_, AppState>,
    target: String,
    on_event: Channel<UserEvent>,
) {
    orch_user_events_stop(state.clone(), target.clone());
    let cancel = CancellationToken::new();
    if target == "local" {
        *state.local_events_cancel.lock() = Some(cancel.clone());
        let hub = state.local_backend.user_events().clone();
        let mut rx = hub.subscribe("local");
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    _ = cancel.cancelled() => break,
                    msg = rx.recv() => match msg {
                        Ok(event) => {
                            if !matches!(event, UserEvent::Heartbeat) {
                                let _ = on_event.send(event);
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                            let _ = on_event.send(UserEvent::ResyncRequired {
                                seq: hub.next_seq(),
                                reason: "event stream lagged".to_string(),
                            });
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            }
            hub.cleanup_if_empty("local");
        });
        return;
    }
    *state.cloud_events_cancel.lock() = Some(cancel.clone());
    let http = state.core.clone();
    let get_token = cloud_token_fetcher(app);
    tauri::async_runtime::spawn(async move {
        http.run_user_events_loop(get_token, cancel, move |event| {
            if !matches!(event, UserEvent::Heartbeat) {
                let _ = on_event.send(event);
            }
        })
        .await;
    });
}

#[tauri::command]
pub fn orch_user_events_stop(state: State<'_, AppState>, target: String) {
    let slot = if target == "local" {
        &state.local_events_cancel
    } else {
        &state.cloud_events_cancel
    };
    if let Some(cancel) = slot.lock().take() {
        cancel.cancel();
    }
}

#[tauri::command]
pub async fn orch_files_list(
    state: State<'_, AppState>,
    target: String,
    workspace: String,
    query: String,
    limit: u32,
) -> Result<CloudFileListResponse, String> {
    if target == "local" {
        state
            .local_backend
            .list_files(&local_user(), &workspace, Some(&query), limit as usize)
            .await
            .map_err(|e| e.to_string())
    } else {
        with_cloud(&state, |http, tok| {
            let ws = workspace.clone();
            let q = query.clone();
            async move { http.cloud_files_list(&tok, &ws, &q, limit as usize).await }
        })
        .await
    }
}

#[tauri::command]
pub async fn orch_files_tree(
    state: State<'_, AppState>,
    target: String,
    workspace: String,
    path: String,
) -> Result<CloudDirListing, String> {
    if target == "local" {
        state
            .local_backend
            .list_tree(
                &local_user(),
                &workspace,
                (!path.is_empty()).then_some(path.as_str()),
            )
            .await
            .map_err(|e| e.to_string())
    } else {
        with_cloud(&state, |http, tok| {
            let ws = workspace.clone();
            let p = path.clone();
            async move { http.cloud_files_tree(&tok, &ws, &p).await }
        })
        .await
    }
}

#[tauri::command]
pub async fn orch_file_read_text(
    state: State<'_, AppState>,
    target: String,
    workspace: String,
    path: String,
) -> Result<CloudFileContent, String> {
    if target == "local" {
        state
            .local_backend
            .read_text(&local_user(), &workspace, &path)
            .await
            .map_err(|e| e.to_string())
    } else {
        with_cloud(&state, |http, tok| {
            let ws = workspace.clone();
            let p = path.clone();
            async move { http.cloud_file_text(&tok, &ws, &p).await }
        })
        .await
    }
}

#[tauri::command]
pub async fn orch_file_read_binary(
    state: State<'_, AppState>,
    target: String,
    workspace: String,
    path: String,
) -> Result<Response, String> {
    let bytes = if target == "local" {
        let trimmed = workspace.trim();
        let dir = PathBuf::from(trimmed);
        if !dir.is_dir() {
            return Err(format!("Workspace directory not found: {trimmed}"));
        }
        orch_runtime_local::read_binary_preview(&dir, &path)
            .await
            .map(|(b, _)| b)
            .map_err(|e| e.to_string())?
    } else {
        with_cloud(&state, |http, tok| {
            let ws = workspace.clone();
            let p = path.clone();
            async move { http.cloud_file_binary(&tok, &ws, &p).await }
        })
        .await?
    };
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn orch_blob_upload(
    state: State<'_, AppState>,
    req: Request<'_>,
) -> Result<BlobRef, String> {
    let header_val = |name: &str| {
        req.headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(percent_decode)
    };
    let target = header_val("x-orch-target").unwrap_or_else(|| "cloud".to_string());
    let mime_type =
        header_val("x-orch-mime").unwrap_or_else(|| "application/octet-stream".to_string());
    let name = header_val("x-orch-name").unwrap_or_else(|| "file".to_string());
    let bytes = match req.body() {
        InvokeBody::Raw(b) => b.clone(),
        InvokeBody::Json(v) => v
            .get("bytes")
            .and_then(|b| serde_json::from_value::<Vec<u8>>(b.clone()).ok())
            .ok_or_else(|| "Invalid upload payload".to_string())?,
    };
    if target == "local" {
        let clean_name = name.trim();
        let final_name = if clean_name.is_empty() {
            "attachment.bin"
        } else {
            clean_name
        };
        let clean_mime = mime_type.split(';').next().unwrap_or(&mime_type).trim();
        let final_mime = if clean_mime.is_empty() {
            "application/octet-stream"
        } else {
            clean_mime
        };
        state
            .local_backend
            .blobs
            .put_blob(final_name, final_mime, &bytes)
            .await
            .map_err(|e| e.to_string())
    } else {
        with_cloud(&state, |http, tok| {
            let data = bytes.clone();
            let mime = mime_type.clone();
            let fname = name.clone();
            async move { http.upload_blob_bytes(&tok, data, &mime, &fname).await }
        })
        .await
    }
}

#[tauri::command]
pub async fn orch_blob_download(
    state: State<'_, AppState>,
    target: String,
    blob_id: String,
) -> Result<Response, String> {
    let bytes = if target == "local" {
        state
            .local_backend
            .blobs
            .get_blob(&blob_id)
            .await
            .map(|(b, _, _)| b.to_vec())
            .map_err(|e| e.to_string())?
    } else {
        with_cloud(&state, |http, tok| {
            let bid = blob_id.clone();
            async move { http.download_blob_bytes(&tok, &bid).await }
        })
        .await?
    };
    Ok(Response::new(bytes))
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
    let terminals = state.terminals.clone();
    with_cloud(&state, |http, tok| {
        let terminals = terminals.clone();
        let term_id = id.clone();
        let ws = workspace.clone();
        let ch_data = on_event.clone();
        let ch_exit = on_event.clone();
        let ch_err = on_event.clone();
        let pending_data = Arc::new(Mutex::new(Vec::<u8>::new()));
        let pending_exit = pending_data.clone();
        async move {
            terminals
                .open(
                    &http,
                    &tok,
                    term_id,
                    &ws,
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
        }
    })
    .await
}

#[tauri::command]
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
pub fn orch_terminal_close(state: State<'_, AppState>, id: String) {
    if let Some(session) = state.local_terminals.lock().remove(&id) {
        session.kill();
    }
    state.terminals.close(&id);
}
