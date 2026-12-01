use std::collections::HashSet;
use std::future::Future;
use std::sync::Arc;

use orch_client_core::error::{ClientError, ClientResult};
use orch_client_core::http::OrchHttpClient;
use orch_protocol::events::{
    BlobRef, SessionPageRequest, SessionPageResponse, SessionStreamEvent, UserEvent,
};
use orch_protocol::models::{
    BootstrapResponse, BudgetDto, CloudChatStreamRequest, CloudDirListing, CloudFileContent,
    CloudFileListResponse, CloudProjectDto, ConnectorDto,
};
use orch_protocol::views::{AttachmentView, SessionPatch};
use parking_lot::Mutex;
use serde::Serialize;
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};
use tokio_util::sync::CancellationToken;

use crate::state::AppState;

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

async fn with_target<T, F, Fut>(state: &AppState, target: &str, mut op: F) -> Result<T, String>
where
    F: FnMut(OrchHttpClient, String) -> Fut,
    Fut: Future<Output = ClientResult<T>>,
{
    if target == "local" {
        op(state.local_core.clone(), state.local_server.token.clone())
            .await
            .map_err(fmt_err)
    } else {
        with_cloud(state, op).await
    }
}

fn token_fetcher(
    app: AppHandle,
    target: &str,
    local_token: String,
) -> impl Fn() -> std::pin::Pin<Box<dyn Future<Output = ClientResult<String>> + Send>> + Send + Sync
{
    let is_local = target == "local";
    move || {
        let app = app.clone();
        let lt = local_token.clone();
        Box::pin(async move {
            if is_local {
                return Ok(lt);
            }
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
    loop {
        match std::str::from_utf8(pending) {
            Ok(s) => {
                out.push_str(s);
                pending.clear();
                break;
            }
            Err(err) => {
                let valid = err.valid_up_to();
                if valid > 0 {
                    out.push_str(&String::from_utf8_lossy(&pending[..valid]));
                    pending.drain(..valid);
                }
                if let Some(len) = err.error_len() {
                    out.push('\u{FFFD}');
                    pending.drain(..len);
                } else {
                    break;
                }
            }
        }
    }
    out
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
    with_cloud(&state, |http, tok| async move {
        tokio::try_join!(http.composio_catalog(&tok), http.composio_accounts(&tok))
    })
    .await
    .map(|(catalog, accounts)| {
        let active: HashSet<String> = accounts
            .into_iter()
            .filter(|a| a.status.is_empty() || a.status.eq_ignore_ascii_case("ACTIVE"))
            .map(|a| a.toolkit.to_ascii_lowercase())
            .collect();
        catalog
            .into_iter()
            .map(|c| ConnectorDto {
                connected: active.contains(&c.id.to_ascii_lowercase()),
                id: c.id,
                name: c.name,
                description: c.description,
                category: c.category,
                icon_url: c.icon_url,
                tool_count: c.tool_count,
            })
            .collect()
    })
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
        async move {
            let accounts = http.composio_accounts(&tok).await?;
            for acc in accounts
                .into_iter()
                .filter(|a| a.toolkit.eq_ignore_ascii_case(&tk))
            {
                http.composio_disconnect(&tok, &acc.id).await?;
            }
            Ok(())
        }
    })
    .await
}

#[tauri::command]
pub async fn orch_projects_list(
    state: State<'_, AppState>,
    target: String,
) -> Result<Vec<CloudProjectDto>, String> {
    with_target(&state, &target, |http, tok| async move {
        http.cloud_projects(&tok).await
    })
    .await
}

#[tauri::command]
pub async fn orch_project_create(
    state: State<'_, AppState>,
    target: String,
    name: String,
    path: Option<String>,
    repo_url: Option<String>,
) -> Result<CloudProjectDto, String> {
    with_target(&state, &target, |http, tok| {
        let n = name.clone();
        let p = path.clone();
        let r = repo_url.clone();
        async move { http.create_cloud_project(&tok, &n, p, r).await }
    })
    .await
}

#[tauri::command]
pub async fn orch_project_delete(
    state: State<'_, AppState>,
    target: String,
    project_id: String,
) -> Result<(), String> {
    with_target(&state, &target, |http, tok| {
        let pid = project_id.clone();
        async move { http.delete_cloud_project(&tok, &pid).await }
    })
    .await
}

#[tauri::command]
pub async fn orch_sessions_list(
    state: State<'_, AppState>,
    target: String,
    workspace: Option<String>,
    limit: Option<u32>,
    cursor: Option<String>,
) -> Result<SessionPageResponse, String> {
    with_target(&state, &target, |http, tok| {
        let req = SessionPageRequest {
            workspace: workspace.clone(),
            limit: limit.map(|v| v as usize),
            cursor: cursor.clone(),
        };
        async move { http.cloud_sessions(&tok, &req).await }
    })
    .await
}

#[tauri::command]
pub async fn orch_session_delete(
    state: State<'_, AppState>,
    target: String,
    session_id: String,
) -> Result<(), String> {
    with_target(&state, &target, |http, tok| {
        let sid = session_id.clone();
        async move { http.delete_cloud_session(&tok, &sid).await }
    })
    .await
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
    let page = with_target(&state, &target, |http, tok| {
        let sid = session_id.clone();
        async move { http.cloud_session_history(&tok, &sid, limit as usize, None).await }
    })
    .await?;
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
    let page = with_target(&state, &target, |http, tok| {
        let sid = session_id.clone();
        async move {
            http.cloud_session_history(&tok, &sid, limit as usize, Some(before))
                .await
        }
    })
    .await?;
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
    with_target(&state, &target, |http, tok| {
        let sid = session_id.clone();
        async move { http.cancel_cloud_chat(&tok, &sid).await }
    })
    .await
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
    let after_seq = state.session_state.lock().last_seq;
    let http = if target == "local" {
        state.local_core.clone()
    } else {
        state.core.clone()
    };
    let get_token = token_fetcher(app, &target, state.local_server.token.clone());
    let mut outcome = http
        .start_cloud_chat(&get_token, &request, after_seq, cancel.clone(), |ev| {
            handle_stream_event(&state, epoch, ev, &on_event)
        })
        .await;
    if matches!(&outcome, Err(err) if err.status == Some(401))
        && target != "local"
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
    let http = if target == "local" {
        state.local_core.clone()
    } else {
        state.core.clone()
    };
    let get_token = token_fetcher(app, &target, state.local_server.token.clone());
    let mut outcome = http
        .follow_cloud_session(&get_token, &session_id, after_seq, cancel.clone(), |ev| {
            handle_stream_event(&state, epoch, ev, &on_event)
        })
        .await;
    if matches!(&outcome, Err(err) if err.status == Some(401))
        && target != "local"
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
    let (http, slot) = if target == "local" {
        (state.local_core.clone(), &state.local_events_cancel)
    } else {
        (state.core.clone(), &state.cloud_events_cancel)
    };
    *slot.lock() = Some(cancel.clone());
    let get_token = token_fetcher(app, &target, state.local_server.token.clone());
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
    with_target(&state, &target, |http, tok| {
        let ws = workspace.clone();
        let q = query.clone();
        async move { http.cloud_files_list(&tok, &ws, &q, limit as usize).await }
    })
    .await
}

#[tauri::command]
pub async fn orch_files_tree(
    state: State<'_, AppState>,
    target: String,
    workspace: String,
    path: String,
) -> Result<CloudDirListing, String> {
    with_target(&state, &target, |http, tok| {
        let ws = workspace.clone();
        let p = path.clone();
        async move { http.cloud_files_tree(&tok, &ws, &p).await }
    })
    .await
}

#[tauri::command]
pub async fn orch_file_read_text(
    state: State<'_, AppState>,
    target: String,
    workspace: String,
    path: String,
) -> Result<CloudFileContent, String> {
    with_target(&state, &target, |http, tok| {
        let ws = workspace.clone();
        let p = path.clone();
        async move { http.cloud_file_text(&tok, &ws, &p).await }
    })
    .await
}

#[tauri::command]
pub async fn orch_file_read_binary(
    state: State<'_, AppState>,
    target: String,
    workspace: String,
    path: String,
) -> Result<Response, String> {
    let bytes = with_target(&state, &target, |http, tok| {
        let ws = workspace.clone();
        let p = path.clone();
        async move { http.cloud_file_binary(&tok, &ws, &p).await }
    })
    .await?;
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
    with_target(&state, &target, |http, tok| {
        let data = bytes.clone();
        let mime = mime_type.clone();
        let fname = name.clone();
        async move { http.upload_blob_bytes(&tok, data, &mime, &fname).await }
    })
    .await
}

#[tauri::command]
pub async fn orch_blob_download(
    state: State<'_, AppState>,
    target: String,
    blob_id: String,
) -> Result<Response, String> {
    let bytes = with_target(&state, &target, |http, tok| {
        let bid = blob_id.clone();
        async move { http.download_blob_bytes(&tok, &bid).await }
    })
    .await?;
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
    with_target(&state, &target, |http, tok| {
        let term_id = id.clone();
        let ws = workspace.clone();
        let ch_data = on_event.clone();
        let ch_exit = on_event.clone();
        let ch_err = on_event.clone();
        let pending_data = Arc::new(Mutex::new(Vec::<u8>::new()));
        let pending_exit = pending_data.clone();
        async move {
            state
                .terminals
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
pub fn orch_terminal_write(
    state: State<'_, AppState>,
    id: String,
    data: String,
) -> Result<(), String> {
    state
        .terminals
        .write(&id, data.into_bytes())
        .map_err(|e| e.message)
}

#[tauri::command]
pub fn orch_terminal_resize(
    state: State<'_, AppState>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state
        .terminals
        .resize(&id, cols, rows)
        .map_err(|e| e.message)
}

#[tauri::command]
pub fn orch_terminal_close(state: State<'_, AppState>, id: String) {
    state.terminals.close(&id);
}
