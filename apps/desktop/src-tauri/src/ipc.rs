use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use orch_client_core::error::ClientError;
use orch_client_core::reducer::{AttachmentView, SessionStateView};
use orch_protocol::events::SessionStreamEvent;
use orch_protocol::models::{
    BootstrapResponse, BudgetDto as Budget, CloudAttachment, CloudChatStreamRequest,
    CloudProjectDto, GithubAccountDto, GithubRepoDto, ModelInfo,
};
use orchharness::backend::local_fs::LocalWorkspaceOps;
use orchharness::backend::{SessionStore, SummarizerBackend, WebSearchBackend, WorkspaceOps};
use orchharness::error::AppError;
use orchharness::events::{ChatEvent, EventSink};
use orchharness::media::is_raster_extension;
use orchharness::skills::load_embedded_skills;
use orchharness::tools::ToolContext;
use orchharness::util::truncate_chars;
use secrecy::ExposeSecret;
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{Emitter, Manager, State};

use crate::auth::{self, UserDisplay};
use crate::config;
use crate::dictation;
use crate::ipc_types::{DictationEvent, TerminalEvent};
use crate::llm::{
    build_agent, build_user_message, parse_thinking_effort, run_chat, AgentInputs, AttachmentRef,
    ChatRun, CoreSummarizer, CoreWebSearch, RunOutcome, RunParams,
};
use crate::state::{map_core_err, AppState, TokenHandle};
use crate::terminal;
use crate::workspace::Workspace;

fn apply_and_emit(
    app: &tauri::AppHandle,
    channel: &Channel<SessionStateView>,
    epoch: u64,
    event: SessionStreamEvent,
) {
    let state = app.state::<AppState>();
    if !state.session_epoch.is_current(epoch) {
        return;
    }
    let file_written = match &event {
        SessionStreamEvent::Delta {
            event: ChatEvent::FileWritten { path },
            ..
        } => {
            state.invalidate_file_index();
            let _ = app.emit("file-written", serde_json::json!({ "path": path }));
            Some(path.clone())
        }
        _ => None,
    };
    let snapshot = {
        let mut s = state.session_state.lock();
        s.apply_stream_event(&event);
        s.snapshot(file_written)
    };
    let _ = channel.send(snapshot);
}

struct TauriEventSink {
    run_id: String,
    epoch: u64,
    channel: Channel<SessionStateView>,
    app: tauri::AppHandle,
}

impl EventSink for TauriEventSink {
    fn send(&self, event: ChatEvent) {
        apply_and_emit(
            &self.app,
            &self.channel,
            self.epoch,
            SessionStreamEvent::Delta {
                run_id: self.run_id.clone(),
                event,
            },
        );
    }
}

fn token_closure(
    token: TokenHandle,
) -> impl Fn() -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<String, ClientError>> + Send>>
{
    move || {
        let h = token.clone();
        Box::pin(async move {
            h.load_full()
                .map(|s| s.expose_secret().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| ClientError::other("not authenticated"))
        })
    }
}

fn to_attachment_views(attachments: &[AttachmentRef]) -> Vec<AttachmentView> {
    attachments
        .iter()
        .map(|att| {
            let ext = Path::new(&att.name)
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("");
            let is_image = is_raster_extension(ext);
            let data_url = if is_image {
                let mime = mime_guess::from_path(&att.name)
                    .first_or_octet_stream()
                    .essence_str()
                    .to_string();
                att.data_base64
                    .as_ref()
                    .map(|b64| format!("data:{mime};base64,{b64}"))
                    .or_else(|| {
                        att.raw_bytes.as_ref().map(|raw| {
                            format!(
                                "data:{mime};base64,{}",
                                base64::engine::general_purpose::STANDARD.encode(raw)
                            )
                        })
                    })
            } else {
                None
            };
            AttachmentView {
                name: att.name.clone(),
                path: (!att.path.is_empty()).then(|| att.path.clone()),
                data_url,
                is_image,
            }
        })
        .collect()
}

fn ensure_cloud_attachment_budget(total_bytes: usize, max_total_bytes: usize) -> Result<(), String> {
    if total_bytes > max_total_bytes {
        return Err(format!(
            "Attachments exceed the {} MB limit",
            max_total_bytes / (1024 * 1024)
        ));
    }
    Ok(())
}

fn canonical_string(path: &str) -> String {
    if crate::cloud::is_cloud_workspace(path) {
        return path.to_string();
    }
    dunce::canonicalize(PathBuf::from(path))
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| path.to_string())
}

fn ensure_owner(owner: Option<&str>, user_id: &str) -> Result<(), String> {
    match owner {
        Some(owner) if owner != user_id => {
            Err("session does not belong to the current user".to_string())
        }
        _ => Ok(()),
    }
}

async fn cached_display(state: &AppState) -> Option<UserDisplay> {
    let profile = auth::load_cached_user_async(state.data_dir.clone()).await?;
    state.set_authenticated_user(&profile.id);
    Some(UserDisplay::from_profile(&profile))
}

#[tauri::command]
pub async fn get_auth_user(state: State<'_, AppState>) -> Result<Option<UserDisplay>, String> {
    let client = auth::FirebaseAuthClient::new();
    if let Some(token) = state.access_token() {
        match client.get_user(token.expose_secret()).await {
            Ok(profile) => {
                state.set_authenticated_user(&profile.id);
                auth::save_cached_user_async(state.data_dir.clone(), profile.clone()).await;
                return Ok(Some(UserDisplay::from_profile(&profile)));
            }
            Err(error) if error.is_transient() => {
                if let Some(display) = cached_display(&state).await {
                    return Ok(Some(display));
                }
            }
            Err(_) => {
                state.set_token(None);
            }
        }
    }
    match state.ensure_fresh_token().await {
        Ok(()) => {
            let Some(token) = state.access_token() else {
                return Ok(None);
            };
            match client.get_user(token.expose_secret()).await {
                Ok(profile) => {
                    state.set_authenticated_user(&profile.id);
                    auth::save_cached_user_async(state.data_dir.clone(), profile.clone()).await;
                    Ok(Some(UserDisplay::from_profile(&profile)))
                }
                Err(error) if error.is_transient() => Ok(cached_display(&state).await),
                Err(error) => Err(error.to_string()),
            }
        }
        Err(AppError::NoToken) => {
            state.reset_session_memory();
            Ok(None)
        }
        Err(error) if error.is_fatal_auth() => {
            state.sign_out().await;
            Ok(None)
        }
        Err(error) => match cached_display(&state).await {
            Some(display) => Ok(Some(display)),
            None => Err(format!("Could not reach the sign-in service: {error}")),
        },
    }
}

#[tauri::command]
pub async fn get_oauth_url(state: State<'_, AppState>, redirect_to: Option<String>) -> Result<String, String> {
    let client = auth::FirebaseAuthClient::new();
    let target = redirect_to.unwrap_or_else(|| crate::config::AUTH_REDIRECT_URL.to_string());
    let start = client
        .get_google_oauth_url(&target)
        .await
        .map_err(|e| e.to_string())?;
    state.mark_sign_in_started(start.session_id);
    Ok(start.auth_uri)
}

#[tauri::command]
pub async fn sign_out_auth(state: State<'_, AppState>) -> Result<(), String> {
    state.sign_out().await;
    Ok(())
}

#[tauri::command]
pub async fn set_workspace(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let trimmed = path.trim();
    let resolved = dunce::canonicalize(PathBuf::from(trimmed))
        .map_err(|e| format!("cannot resolve path: {e}"))?;
    if !resolved.is_dir() {
        return Err(format!("not a directory: {path}"));
    }
    let display = resolved.to_string_lossy().to_string();
    state.set_workspace(Some(Workspace::Local(resolved)));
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
    let display = canonical.to_string_lossy().to_string();
    state.set_workspace(Some(Workspace::Local(canonical)));
    Ok(display)
}

#[tauri::command]
pub async fn activate_cloud_project(
    state: State<'_, AppState>,
    project: CloudProjectDto,
) -> Result<(), String> {
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    state.set_workspace(Some(Workspace::from_cloud_project(project)));
    Ok(())
}

#[tauri::command]
pub async fn list_cloud_projects(state: State<'_, AppState>) -> Result<Vec<CloudProjectDto>, String> {
    if state.current_user_id().is_none() {
        return Ok(Vec::new());
    }
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    let tok = state.require_token_str().map_err(|e| e.to_string())?;
    state
        .core
        .cloud_projects(&tok)
        .await
        .map_err(|e| map_core_err(e).to_string())
}

#[tauri::command]
pub async fn open_cloud_project(
    state: State<'_, AppState>,
    repo_url: String,
) -> Result<CloudProjectDto, String> {
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    let tok = state.require_token_str().map_err(|e| e.to_string())?;
    let project = state
        .core
        .open_cloud_project(&tok, &repo_url)
        .await
        .map_err(|e| map_core_err(e).to_string())?;
    state.set_workspace(Some(Workspace::from_cloud_project(project.clone())));
    Ok(project)
}

#[tauri::command]
pub async fn create_cloud_project(
    state: State<'_, AppState>,
    name: String,
    description: Option<String>,
    private: bool,
) -> Result<CloudProjectDto, String> {
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    let tok = state.require_token_str().map_err(|e| e.to_string())?;
    let project = state
        .core
        .create_cloud_project(&tok, &name, description, private)
        .await
        .map_err(|e| map_core_err(e).to_string())?;
    state.set_workspace(Some(Workspace::from_cloud_project(project.clone())));
    Ok(project)
}

#[tauri::command]
pub async fn delete_cloud_project(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    workspace_uri: String,
) -> Result<(), String> {
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    let tok = state.require_token_str().map_err(|e| e.to_string())?;
    let sessions = state.cancel_runs_for_key(&workspace_uri);
    state.wait_for_runs(&sessions, Duration::from_secs(10)).await;
    state
        .core
        .delete_cloud_project(&tok, &project_id)
        .await
        .map_err(|e| map_core_err(e).to_string())?;
    if state.workspace_key().as_deref() == Some(workspace_uri.as_str()) {
        state.set_workspace(None);
    }
    let _ = app.emit("sessions-updated", ());
    Ok(())
}

#[tauri::command]
pub async fn delete_local_workspace(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    workspace_path: String,
) -> Result<(), String> {
    let user_id = state
        .current_user_id()
        .ok_or_else(|| "authentication required".to_string())?;
    let canonical = canonical_string(&workspace_path);
    let sessions = state.cancel_runs_for_key(&canonical);
    state.wait_for_runs(&sessions, Duration::from_secs(10)).await;
    state
        .memory
        .delete_sessions_for_workspace(&canonical, &user_id)
        .await
        .map_err(|e| e.to_string())?;
    if state.workspace_key().as_deref() == Some(canonical.as_str()) {
        state.set_workspace(None);
    }
    let _ = app.emit("sessions-updated", ());
    Ok(())
}

#[tauri::command]
pub async fn list_sessions_for_workspace(
    state: State<'_, AppState>,
    workspace_path: String,
) -> Result<Vec<crate::persistence::SessionSummary>, String> {
    let Some(user_id) = state.current_user_id() else {
        return Ok(Vec::new());
    };
    let canonical = canonical_string(&workspace_path);
    if crate::cloud::is_cloud_workspace(&canonical) {
        state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
        let tok = state.require_token_str().map_err(|e| e.to_string())?;
        return state
            .core
            .cloud_sessions(&tok, Some(&canonical))
            .await
            .map_err(|e| map_core_err(e).to_string());
    }
    state
        .memory
        .list_sessions_for_workspace(&canonical, &user_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_bootstrap(state: State<'_, AppState>) -> Result<BootstrapResponse, String> {
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    let tok = state.require_token_str().map_err(|e| e.to_string())?;
    let boot = state
        .core
        .bootstrap(&tok)
        .await
        .map_err(|e| map_core_err(e).to_string())?;
    state.set_bootstrap_cache(&boot);
    Ok(boot)
}

#[tauri::command]
pub async fn get_budget(state: State<'_, AppState>) -> Result<Budget, String> {
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    let tok = state.require_token_str().map_err(|e| e.to_string())?;
    state
        .core
        .budget(&tok)
        .await
        .map_err(|e| map_core_err(e).to_string())
}

#[tauri::command]
pub fn reset_session(state: State<'_, AppState>) -> SessionStateView {
    state.session_epoch.next();
    let mut s = state.session_state.lock();
    s.reset();
    s.snapshot(None)
}

#[tauri::command]
pub async fn load_session(
    state: State<'_, AppState>,
    session_id: String,
    limit: Option<usize>,
) -> Result<SessionStateView, String> {
    let user_id = state
        .current_user_id()
        .ok_or_else(|| "authentication required".to_string())?;
    let capped_limit = limit.unwrap_or(50).clamp(1, 200);
    let epoch = state.session_epoch.next();
    let page = if state.active_cloud_workspace().is_some() {
        state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
        let tok = state.require_token_str().map_err(|e| e.to_string())?;
        state
            .core
            .cloud_session_history(&tok, &session_id, capped_limit, None)
            .await
            .map_err(|e| map_core_err(e).to_string())?
    } else {
        let local_owner = state
            .memory
            .session_meta(&session_id)
            .await
            .map_err(|e| e.to_string())?
            .flatten();
        ensure_owner(local_owner.as_deref(), &user_id)?;
        state
            .memory
            .get_history(&session_id, capped_limit, None)
            .await
            .map_err(|e| e.to_string())?
    };
    let mut s = state.session_state.lock();
    if state.session_epoch.is_current(epoch) {
        s.reset();
        s.load_page(page.records, page.has_more, page.earliest_seq);
    }
    Ok(s.snapshot(None))
}

#[tauri::command]
pub async fn load_earlier_session(
    state: State<'_, AppState>,
    session_id: String,
    limit: Option<usize>,
) -> Result<SessionStateView, String> {
    let user_id = state
        .current_user_id()
        .ok_or_else(|| "authentication required".to_string())?;
    let capped_limit = limit.unwrap_or(50).clamp(1, 200);
    let epoch = state.session_epoch.current();
    let before = state.session_state.lock().earliest_seq;
    let Some(before_seq) = before else {
        return Ok(state.session_state.lock().snapshot(None));
    };
    let page = if state.active_cloud_workspace().is_some() {
        state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
        let tok = state.require_token_str().map_err(|e| e.to_string())?;
        state
            .core
            .cloud_session_history(&tok, &session_id, capped_limit, Some(before_seq))
            .await
            .map_err(|e| map_core_err(e).to_string())?
    } else {
        let local_owner = state
            .memory
            .session_meta(&session_id)
            .await
            .map_err(|e| e.to_string())?
            .flatten();
        ensure_owner(local_owner.as_deref(), &user_id)?;
        state
            .memory
            .get_history(&session_id, capped_limit, Some(before_seq))
            .await
            .map_err(|e| e.to_string())?
    };
    let mut s = state.session_state.lock();
    if state.session_epoch.is_current(epoch) {
        s.prepend_page(page.records, page.has_more, page.earliest_seq);
    }
    Ok(s.snapshot(None))
}

struct Preflight {
    model_info: ModelInfo,
    client: crate::llm::ChatClient,
    user_id: String,
}

async fn preflight(state: &AppState, model: &str) -> Result<Preflight, String> {
    state.ensure_fresh_token().await.map_err(|error| match error {
        AppError::NoToken => "You are signed out. Sign in again to continue.".to_string(),
        other => other.to_string(),
    })?;
    let user_id = state
        .current_user_id()
        .ok_or_else(|| "You are signed out. Sign in again to continue.".to_string())?;
    let catalog = state.catalog().await.map_err(|error| error.to_string())?;
    let model_info = catalog
        .resolve(model)
        .cloned()
        .ok_or_else(|| format!("Model not found: {model}. Pick another model and try again."))?;
    let client = state.chat_client().map_err(|error| error.to_string())?;
    Ok(Preflight {
        model_info,
        client,
        user_id,
    })
}

fn abort_optimistic(state: &AppState, epoch: u64, on_event: &Channel<SessionStateView>) {
    if !state.session_epoch.is_current(epoch) {
        return;
    }
    let snap = {
        let mut s = state.session_state.lock();
        s.abort_optimistic_turn();
        s.snapshot(None)
    };
    let _ = on_event.send(snap);
}

#[tauri::command]
pub async fn start_chat(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    model: String,
    prompt: String,
    attachments: Vec<AttachmentRef>,
    active_connectors: Vec<String>,
    thinking_effort: String,
    on_event: Channel<SessionStateView>,
) -> Result<(), String> {
    if session_id.trim().is_empty() {
        return Err("session id must not be empty".to_string());
    }
    if !orchharness::session::is_safe_session_id(&session_id) {
        return Err("invalid session id".to_string());
    }
    if model.trim().is_empty() {
        return Err("Select a model before sending a message".to_string());
    }
    if prompt.trim().is_empty() && attachments.is_empty() {
        return Err("a prompt or at least one attachment is required".to_string());
    }
    let limits = state.limits().await.map_err(|e| e.to_string())?;
    let max_attachment_bytes = limits.max_attachment_file_bytes;
    let max_total_bytes = limits.max_attachment_total_bytes as usize;
    let mut attachments = attachments;
    for att in &mut attachments {
        if att.raw_bytes.is_none() && att.data_base64.is_none() {
            if let Ok(meta) = tokio::fs::metadata(&att.path).await {
                if meta.is_file() {
                    if meta.len() > max_attachment_bytes {
                        return Err(format!(
                            "{} exceeds the {} MB limit",
                            att.name,
                            max_attachment_bytes / (1024 * 1024)
                        ));
                    }
                    if let Ok(bytes) = tokio::fs::read(&att.path).await {
                        att.raw_bytes = Some(bytes);
                    }
                }
            }
        }
    }
    let current = state
        .current_workspace()
        .ok_or_else(|| "Open a workspace folder before starting a chat".to_string())?;
    let run_owner = state
        .current_user_id()
        .ok_or_else(|| "authentication required".to_string())?;
    let workspace_string = current.key();
    let (run_guard, cancel) = state
        .start_run(&session_id, Some(current.as_ref().clone()), run_owner.clone())
        .map_err(|error| error.to_string())?;
    let run_id = run_guard.run_id().to_string();
    let epoch = state.session_epoch.current();
    let optimistic_attachments = to_attachment_views(&attachments);
    let (after_seq, initial_snap) = {
        let mut s = state.session_state.lock();
        s.begin_optimistic_turn(run_id.clone(), &prompt, optimistic_attachments);
        (s.last_seq, s.snapshot(None))
    };
    let _ = on_event.send(initial_snap);

    let workspace = match current.as_ref() {
        Workspace::Local(path) => path.clone(),
        Workspace::Cloud(_) => {
            if let Err(e) = state.ensure_fresh_token().await {
                abort_optimistic(&state, epoch, &on_event);
                return Err(e.to_string());
            }
            let mut cloud_attachments = Vec::with_capacity(attachments.len());
            let mut total_bytes = 0usize;
            for att in &attachments {
                let encoded = if let Some(raw) = &att.raw_bytes {
                    total_bytes += raw.len();
                    if let Err(err) = ensure_cloud_attachment_budget(total_bytes, max_total_bytes) {
                        abort_optimistic(&state, epoch, &on_event);
                        return Err(err);
                    }
                    Some(base64::engine::general_purpose::STANDARD.encode(raw))
                } else if let Some(data_base64) = &att.data_base64 {
                    total_bytes += data_base64.len() / 4 * 3;
                    if let Err(err) = ensure_cloud_attachment_budget(total_bytes, max_total_bytes) {
                        abort_optimistic(&state, epoch, &on_event);
                        return Err(err);
                    }
                    Some(data_base64.clone())
                } else {
                    None
                };
                match encoded {
                    Some(data_base64) => {
                        cloud_attachments.push(CloudAttachment {
                            name: att.name.clone(),
                            data_base64,
                        });
                    }
                    None => {
                        apply_and_emit(
                            &app,
                            &on_event,
                            epoch,
                            SessionStreamEvent::Delta {
                                run_id: run_id.clone(),
                                event: ChatEvent::notice(format!(
                                    "{} could not be read and was not attached",
                                    att.name
                                )),
                            },
                        );
                    }
                }
            }
            let req = CloudChatStreamRequest {
                session_id: session_id.clone(),
                prompt: prompt.clone(),
                model: model.clone(),
                workspace: workspace_string.clone(),
                attachments: cloud_attachments,
                active_connectors,
                thinking_effort,
            };
            let _ = app.emit("sessions-updated", ());
            let stream_res = state
                .core
                .start_cloud_chat(
                    token_closure(state.token.clone()),
                    &req,
                    after_seq,
                    cancel.clone(),
                    |ev| apply_and_emit(&app, &on_event, epoch, ev),
                )
                .await
                .map_err(map_core_err);
            drop(run_guard);
            let _ = app.emit("sessions-updated", ());
            if let Err(error) = stream_res {
                let message = error.to_string();
                sentry::capture_message(&format!("cloud chat run failed: {message}"), sentry::Level::Error);
                if state.session_epoch.is_current(epoch) {
                    let snap = {
                        let mut s = state.session_state.lock();
                        s.set_tail_error(message);
                        let last = s.last_seq;
                        s.apply_stream_event(&SessionStreamEvent::Done { last_seq: last, running: false });
                        s.snapshot(None)
                    };
                    let _ = on_event.send(snap);
                }
            }
            return Ok(());
        }
    };

    let ready = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err("cancelled".to_string()),
        result = preflight(&state, &model) => result,
    };
    let Preflight {
        model_info,
        client,
        user_id,
    } = match ready {
        Ok(ready) => ready,
        Err(error) => {
            abort_optimistic(&state, epoch, &on_event);
            sentry::capture_message(&format!("chat preflight failed: {error}"), sentry::Level::Error);
            return Err(error);
        }
    };
    let parsed_effort = match parse_thinking_effort(&thinking_effort, &model_info) {
        Ok(effort) => effort,
        Err(error) => {
            abort_optimistic(&state, epoch, &on_event);
            return Err(error);
        }
    };
    let stored_owner = match state.memory.session_owner(&session_id).await {
        Ok(owner) => owner,
        Err(e) => {
            abort_optimistic(&state, epoch, &on_event);
            return Err(e.to_string());
        }
    };
    if let Err(error) = ensure_owner(Some(stored_owner.as_deref().unwrap_or(run_owner.as_str())), &user_id) {
        abort_optimistic(&state, epoch, &on_event);
        return Err(error);
    }
    let prepared = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err("cancelled".to_string()),
        result = state.connector_manager.prepare(&active_connectors) => result.map_err(|error| error.to_string()),
    };
    let (connectors, connector_tools) = match prepared {
        Ok(c) => (c.connectors, c.tools),
        Err(error) => {
            abort_optimistic(&state, epoch, &on_event);
            sentry::capture_message(&format!("connectors prepare failed: {error}"), sentry::Level::Error);
            return Err(error);
        }
    };
    let ops: Arc<dyn WorkspaceOps> = Arc::new(LocalWorkspaceOps {
        workspace: Some(workspace.clone()),
        command_manager: (*state.command_manager).clone(),
    });
    let built = match build_user_message(&*ops, &prompt, &attachments, model_info.supports_images()).await {
        Ok(built) => built,
        Err(error) => {
            abort_optimistic(&state, epoch, &on_event);
            sentry::capture_message(&format!("build_user_message failed: {error}"), sentry::Level::Error);
            return Err(error);
        }
    };
    if !built.notes.is_empty() {
        apply_and_emit(
            &app,
            &on_event,
            epoch,
            SessionStreamEvent::Delta {
                run_id: run_id.clone(),
                event: ChatEvent::notice(built.notes.join("\n")),
            },
        );
    }
    if let Err(error) = state.memory.touch_session(&session_id, &workspace_string, &user_id).await {
        abort_optimistic(&state, epoch, &on_event);
        sentry::capture_error(&error);
        return Err(format!("failed to save the chat request: {error}"));
    }
    let _ = app.emit("sessions-updated", ());
    if !state.memory.session_has_title(&session_id).await.unwrap_or(false) {
        spawn_title_generation(&app, &state, &session_id, &prompt);
    }
    let event_sink: Arc<dyn EventSink> = Arc::new(TauriEventSink {
        run_id: run_id.clone(),
        epoch,
        channel: on_event.clone(),
        app: app.clone(),
    });
    let summarizer: Arc<dyn SummarizerBackend> = Arc::new(CoreSummarizer {
        core: state.core.clone(),
        token: state.token.clone(),
    });
    let store: Arc<dyn SessionStore> = Arc::new(state.memory.clone());
    let chat = match ChatRun::begin(RunParams {
        session_id: &session_id,
        store,
        summarizer,
        event_sink: event_sink.clone(),
        model: &model_info,
        cancel: cancel.clone(),
    })
    .await
    {
        Ok(chat) => chat,
        Err(error) => {
            abort_optimistic(&state, epoch, &on_event);
            sentry::capture_error(&error);
            return Err(format!("failed to open the conversation: {error}"));
        }
    };
    let web_search: Arc<dyn WebSearchBackend> = Arc::new(CoreWebSearch {
        core: state.core.clone(),
        token: state.token.clone(),
    });
    let tool_context = ToolContext {
        ops: ops.clone(),
        web_search,
        event_sink: event_sink.clone(),
        run_id: run_id.clone(),
        supports_images: model_info.supports_images(),
    };
    let skills = load_embedded_skills();
    let agent = build_agent(AgentInputs {
        client: &client,
        model: &model_info,
        tools: &tool_context,
        workspace: Some(workspace_string.as_str()),
        environment_note: None,
        connectors,
        connector_tools,
        thinking_effort: parsed_effort,
        skills,
    })
    .await;
    let result = run_chat(agent, &chat, built.message.clone()).await;
    ops.cleanup_foreground_commands(&run_id).await;
    if let Err(error) = chat.finish(&built.message, &result).await {
        tracing::error!(error = %error, "failed to save conversation");
        sentry::capture_error(&error);
    }
    drop(run_guard);
    let _ = app.emit("sessions-updated", ());
    let reload_limit = state.session_state.lock().committed.len().max(50) + 20;
    let reloaded = state.memory.get_history(&session_id, reload_limit, None).await;
    if state.session_epoch.is_current(epoch) {
        let snap = {
            let mut s = state.session_state.lock();
            match reloaded {
                Ok(page) => s.load_page(page.records, page.has_more, page.earliest_seq),
                Err(_) => {
                    let last = s.last_seq;
                    s.apply_stream_event(&SessionStreamEvent::Done { last_seq: last, running: false });
                }
            }
            if let RunOutcome::Failed(message) = result.outcome {
                sentry::capture_message(&format!("chat run failed: {message}"), sentry::Level::Error);
                s.set_tail_error(message);
            }
            s.snapshot(None)
        };
        let _ = on_event.send(snap);
    }
    Ok(())
}

#[tauri::command]
pub async fn stream_cloud_session(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    on_event: Channel<SessionStateView>,
) -> Result<(), String> {
    if !orchharness::session::is_safe_session_id(&session_id) {
        return Err("invalid session id".to_string());
    }
    let current = state
        .current_workspace()
        .ok_or_else(|| "Open a workspace folder before streaming a chat".to_string())?;
    if current.cloud().is_none() {
        return Err("Only cloud sessions support streaming".to_string());
    }
    let run_owner = state
        .current_user_id()
        .ok_or_else(|| "authentication required".to_string())?;
    let (run_guard, cancel) = state
        .start_run(&session_id, Some(current.as_ref().clone()), run_owner)
        .map_err(|error| error.to_string())?;
    state.ensure_fresh_token().await.map_err(|error| error.to_string())?;
    let epoch = state.session_epoch.current();
    let after_seq = state.session_state.lock().last_seq;
    let result = state
        .core
        .follow_cloud_session(
            token_closure(state.token.clone()),
            &session_id,
            after_seq,
            cancel,
            |ev| apply_and_emit(&app, &on_event, epoch, ev),
        )
        .await
        .map_err(map_core_err);
    drop(run_guard);
    let _ = app.emit("sessions-updated", ());
    if let Err(error) = result {
        if state.session_epoch.is_current(epoch) {
            let snap = {
                let mut s = state.session_state.lock();
                s.set_tail_error(error.to_string());
                let last = s.last_seq;
                s.apply_stream_event(&SessionStreamEvent::Done { last_seq: last, running: false });
                s.snapshot(None)
            };
            let _ = on_event.send(snap);
        }
    }
    Ok(())
}

fn spawn_title_generation(app: &tauri::AppHandle, state: &AppState, session_id: &str, prompt: &str) {
    let memory = state.memory.clone();
    let session_id = session_id.to_string();
    let prompt = prompt.to_string();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let Ok(title) = state.generate_title(&prompt).await else {
            return;
        };
        let title = title.trim();
        if title.is_empty() {
            return;
        }
        let title = truncate_chars(title, 120).to_string();
        if let Ok(true) = memory.set_session_title(&session_id, &title).await {
            let _ = app.emit("sessions-updated", ());
        }
    });
}

#[tauri::command]
pub async fn cancel_chat(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    let user_id = state
        .current_user_id()
        .ok_or_else(|| "authentication required".to_string())?;
    if state.active_cloud_workspace().is_some() {
        ensure_owner(state.run_owner(&session_id).as_deref(), &user_id)?;
        state.cancel_run(&session_id);
        state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
        let tok = state.require_token_str().map_err(|e| e.to_string())?;
        state
            .core
            .cancel_cloud_chat(&tok, &session_id)
            .await
            .map_err(|e| map_core_err(e).to_string())?;
        return Ok(());
    }
    let mut owner = state
        .memory
        .session_owner(&session_id)
        .await
        .map_err(|e| e.to_string())?;
    if owner.is_none() {
        owner = state.run_owner(&session_id);
    }
    ensure_owner(owner.as_deref(), &user_id)?;
    state.cancel_run(&session_id);
    Ok(())
}

#[tauri::command]
pub async fn clear_session(app: tauri::AppHandle, state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    let user_id = state
        .current_user_id()
        .ok_or_else(|| "authentication required".to_string())?;
    if state.active_cloud_workspace().is_some() {
        state.cancel_run(&session_id);
        state
            .wait_for_runs(std::slice::from_ref(&session_id), Duration::from_secs(10))
            .await;
        state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
        let tok = state.require_token_str().map_err(|e| e.to_string())?;
        state
            .core
            .delete_cloud_session(&tok, &session_id)
            .await
            .map_err(|e| {
                let err = map_core_err(e);
                sentry::capture_error(&err);
                err.to_string()
            })?;
        let _ = app.emit("sessions-updated", ());
        return Ok(());
    }
    let local_meta = state.memory.session_meta(&session_id).await.map_err(|e| e.to_string())?;
    let local_exists = local_meta.is_some();
    let local_owner = local_meta.flatten();
    ensure_owner(local_owner.as_deref(), &user_id)?;
    state.cancel_run(&session_id);
    state
        .wait_for_runs(std::slice::from_ref(&session_id), Duration::from_secs(10))
        .await;
    if local_exists {
        state
            .memory
            .delete_session(&session_id)
            .await
            .map_err(|e| {
                sentry::capture_error(&e);
                e.to_string()
            })?;
    }
    let _ = app.emit("sessions-updated", ());
    Ok(())
}

fn prefs_key(state: &AppState, key: &str, scoped: bool) -> Result<String, String> {
    if !scoped {
        if key.starts_with("user:") {
            return Err("user-scoped preference keys are reserved".to_string());
        }
        return Ok(key.to_string());
    }
    let user = state
        .current_user_id()
        .ok_or_else(|| "authentication required for scoped preference".to_string())?;
    Ok(format!("user:{user}:{key}"))
}

#[tauri::command]
pub async fn get_user_pref(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    key: String,
    scoped: Option<bool>,
) -> Result<Option<String>, String> {
    use tauri_plugin_store::StoreExt;
    let full_key = prefs_key(&state, &key, scoped.unwrap_or(false))?;
    tokio::task::spawn_blocking(move || {
        let store = app.store("prefs.json").map_err(|e| e.to_string())?;
        Ok(store
            .get(&full_key)
            .and_then(|v| v.as_str().map(|s| s.to_string())))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn set_user_pref(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    key: String,
    value: String,
    scoped: Option<bool>,
) -> Result<(), String> {
    use tauri_plugin_store::StoreExt;
    let _guard = state
        .prefs_save_lock
        .acquire()
        .await
        .map_err(|e| e.to_string())?;
    let full_key = prefs_key(&state, &key, scoped.unwrap_or(false))?;
    tokio::task::spawn_blocking(move || {
        let store = app.store("prefs.json").map_err(|e| e.to_string())?;
        store.set(full_key, serde_json::Value::String(value));
        store.save().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn start_dictation(state: State<'_, AppState>, on_event: Channel<DictationEvent>) -> Result<(), String> {
    if !state.has_token() {
        return Err("not authenticated".to_string());
    }
    let mut guard = state.dictation.lock();
    if let Some(existing) = guard.take() {
        existing.cancel();
    }
    let handle = dictation::start(state.core.clone(), state.token.clone(), on_event).map_err(|e| {
        sentry::capture_error(&e);
        e.to_string()
    })?;
    *guard = Some(handle);
    Ok(())
}

#[tauri::command]
pub fn stop_dictation(state: State<'_, AppState>) -> Result<(), String> {
    let handle = state.dictation.lock().take();
    if let Some(h) = handle {
        h.stop();
    }
    Ok(())
}

#[tauri::command]
pub async fn terminal_open(
    state: State<'_, AppState>,
    id: String,
    cols: u16,
    rows: u16,
    on_event: Channel<TerminalEvent>,
) -> Result<(), String> {
    let terminals = state.terminals.clone();
    let id_cleanup = id.clone();
    let instance_id = uuid::Uuid::new_v4();
    let session = if let Some(cloud) = state.active_cloud_workspace() {
        state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
        let token = state.require_token().map_err(|e| e.to_string())?;
        terminal::open_cloud(
            &cloud.workspace_uri,
            token,
            cols.max(1),
            rows.max(1),
            on_event,
            instance_id,
            Box::new(move |exited_id| {
                let mut guard = terminals.lock();
                if let Some(entry) = guard.get(&id_cleanup) {
                    if entry.instance_id() == exited_id {
                        guard.remove(&id_cleanup);
                    }
                }
            }),
        )
        .await
        .map_err(|e| {
            sentry::capture_error(&e);
            e.to_string()
        })?
    } else {
        let workspace = state.workspace().unwrap_or_else(|| {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(PathBuf::from)
                .unwrap_or_else(|| state.data_dir.clone())
        });
        tokio::task::spawn_blocking(move || {
            terminal::open(
                Path::new(&workspace),
                cols.max(1),
                rows.max(1),
                on_event,
                instance_id,
                Box::new(move |exited_id| {
                    let mut guard = terminals.lock();
                    if let Some(entry) = guard.get(&id_cleanup) {
                        if entry.instance_id() == exited_id {
                            guard.remove(&id_cleanup);
                        }
                    }
                }),
            )
        })
        .await
        .map_err(|e| {
            sentry::capture_message(&format!("terminal spawn task failed: {e}"), sentry::Level::Error);
            e.to_string()
        })?
        .map_err(|e| {
            sentry::capture_error(&e);
            e.to_string()
        })?
    };
    let previous = {
        let mut guard = state.terminals.lock();
        guard.insert(id, session)
    };
    if let Some(mut old) = previous {
        old.kill();
    }
    Ok(())
}

#[tauri::command]
pub async fn terminal_write(state: State<'_, AppState>, id: String, data: String) -> Result<(), String> {
    let writer = {
        let guard = state.terminals.lock();
        guard.get(&id).map(terminal::TerminalSession::writer)
    };
    let Some(writer) = writer else {
        return Err(format!("no terminal session: {id}"));
    };
    if writer.write(data).await {
        Ok(())
    } else {
        Err(format!("terminal session closed: {id}"))
    }
}

#[tauri::command]
pub async fn terminal_resize(state: State<'_, AppState>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    let guard = state.terminals.lock();
    match guard.get(&id) {
        Some(s) => {
            s.resize(cols.max(1), rows.max(1));
            Ok(())
        }
        None => Err(format!("no terminal session: {id}")),
    }
}

#[tauri::command]
pub async fn terminal_close(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let session = {
        let mut guard = state.terminals.lock();
        guard.remove(&id)
    };
    if let Some(mut session) = session {
        session.kill();
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub icon_url: Option<String>,
    pub connected: bool,
    pub tool_count: usize,
}

#[tauri::command]
pub async fn list_connectors(state: State<'_, AppState>) -> Result<Vec<ConnectorDto>, String> {
    state.ensure_fresh_token().await.map_err(|e| {
        sentry::capture_error(&e);
        e.to_string()
    })?;
    let (catalog, connected) = tokio::try_join!(
        state.connector_manager.catalog(),
        state.connector_manager.connected_ids(),
    )
    .map_err(|e| {
        sentry::capture_error(&e);
        e.to_string()
    })?;
    Ok(catalog
        .into_iter()
        .map(|entry| ConnectorDto {
            connected: connected.iter().any(|id| id.eq_ignore_ascii_case(&entry.id)),
            id: entry.id,
            name: entry.name,
            description: entry.description,
            category: entry.category,
            icon_url: entry.icon_url,
            tool_count: entry.tool_count,
        })
        .collect())
}

#[tauri::command]
pub async fn get_github_account(state: State<'_, AppState>) -> Result<Option<GithubAccountDto>, String> {
    if state.current_user_id().is_none() {
        return Ok(None);
    }
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    let tok = state.require_token_str().map_err(|e| e.to_string())?;
    state.core.github_account(&tok).await.map_err(|e| {
        let err = map_core_err(e);
        sentry::capture_error(&err);
        err.to_string()
    })
}

#[tauri::command]
pub async fn get_github_connect_url(state: State<'_, AppState>) -> Result<String, String> {
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    let tok = state.require_token_str().map_err(|e| e.to_string())?;
    state.core.github_connect(&tok, "desktop").await.map_err(|e| {
        let err = map_core_err(e);
        sentry::capture_error(&err);
        err.to_string()
    })
}

#[tauri::command]
pub async fn disconnect_github_account(state: State<'_, AppState>) -> Result<(), String> {
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    let tok = state.require_token_str().map_err(|e| e.to_string())?;
    state.core.github_disconnect(&tok).await.map_err(|e| {
        let err = map_core_err(e);
        sentry::capture_error(&err);
        err.to_string()
    })
}

#[tauri::command]
pub async fn list_github_repos(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<GithubRepoDto>, String> {
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    let tok = state.require_token_str().map_err(|e| e.to_string())?;
    state.core.github_repos(&tok, &query).await.map_err(|e| {
        let err = map_core_err(e);
        sentry::capture_error(&err);
        err.to_string()
    })
}

#[tauri::command]
pub async fn get_connector_auth_url(state: State<'_, AppState>, connector_id: String) -> Result<String, String> {
    state.ensure_fresh_token().await.map_err(|e| {
        sentry::capture_error(&e);
        e.to_string()
    })?;
    state
        .connector_manager
        .begin_connect(&connector_id)
        .await
        .map_err(|e| {
            sentry::capture_error(&e);
            e.to_string()
        })
}

#[tauri::command]
pub async fn disconnect_connector(state: State<'_, AppState>, connector_id: String) -> Result<(), String> {
    state.ensure_fresh_token().await.map_err(|e| {
        sentry::capture_error(&e);
        e.to_string()
    })?;
    state
        .connector_manager
        .disconnect(&connector_id)
        .await
        .map_err(|e| {
            sentry::capture_error(&e);
            e.to_string()
        })
}

#[derive(Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LatestReleaseInfo {
    pub version: String,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default, alias = "pub_date")]
    pub pub_date: Option<String>,
}

#[tauri::command]
pub async fn check_latest_release() -> Result<LatestReleaseInfo, String> {
    let resp = orchharness::util::http_client()
        .get(config::LATEST_RELEASE_URL)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("failed to check latest release: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "release check failed with HTTP {}",
            resp.status().as_u16()
        ));
    }
    resp.json::<LatestReleaseInfo>()
        .await
        .map_err(|e| format!("invalid release manifest: {e}"))
}

#[tauri::command]
pub fn report_error(message: String, kind: Option<String>) {
    let truncated = truncate_chars(&message, 2000).to_string();
    let ty = kind
        .as_deref()
        .map(|k| truncate_chars(k, 120).to_string())
        .filter(|k| !k.is_empty())
        .unwrap_or_else(|| "FrontendError".to_string());
    let mut event = sentry::protocol::Event::new();
    event.level = sentry::Level::Error;
    event.exception = vec![sentry::protocol::Exception {
        ty,
        value: Some(truncated),
        ..Default::default()
    }]
    .into();
    sentry::capture_event(event);
}
