use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use orch_client_core::error::ClientError;
use orch_client_core::reducer::{AttachmentView, SessionPatch};
use orch_protocol::desktop::{
    ConnectorDto, DesktopAttachmentInput, DictationEvent, TerminalEvent, UserDisplay,
};
use orch_protocol::events::{
    BlobRef, SessionPageRequest, SessionPageResponse, SessionStreamEvent,
};
use orch_protocol::models::{
    BootstrapResponse, BudgetDto as Budget, CloudChatStreamRequest, CloudProjectDto,
    GithubAccountDto, GithubReposPageResponse, ModelInfo,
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
use tauri::ipc::Channel;
use tauri::{Emitter, Manager, State};

use crate::auth::{self, user_display_from_profile};
use crate::dictation;
use crate::fsapi::file_mime;
use crate::llm::{
    build_agent, build_user_message, parse_thinking_effort, run_chat, AgentInputs, AttachmentRef,
    ChatRun, CoreSummarizer, CoreWebSearch, RunOutcome, RunParams,
};
use crate::state::{map_core_err, AppState, TokenHandle};
use crate::terminal;
use crate::workspace::Workspace;

fn send_patches(channel: &Channel<SessionPatch>, patches: Vec<SessionPatch>) {
    for patch in patches {
        let _ = channel.send(patch);
    }
}

fn apply_and_emit(
    app: &tauri::AppHandle,
    channel: &Channel<SessionPatch>,
    epoch: u64,
    event: SessionStreamEvent,
) -> bool {
    let state = app.state::<AppState>();
    if !state.session_epoch.is_current(epoch) {
        return false;
    }
    if let SessionStreamEvent::Delta {
        event: ChatEvent::FileWritten { path },
        ..
    } = &event
    {
        state.invalidate_file_index();
        let _ = app.emit("file-written", serde_json::json!({ "path": path }));
    }
    let outcome = {
        let mut s = state.session_state.lock();
        s.apply_stream_event(&event)
    };
    send_patches(channel, outcome.patches);
    outcome.needs_resync
}

struct TauriEventSink {
    run_id: String,
    rev: AtomicU64,
    base_seq: i64,
    epoch: u64,
    channel: Channel<SessionPatch>,
    app: tauri::AppHandle,
}

impl EventSink for TauriEventSink {
    fn send(&self, event: ChatEvent) {
        let rev = self.rev.fetch_add(1, Ordering::SeqCst) + 1;
        let _ = apply_and_emit(
            &self.app,
            &self.channel,
            self.epoch,
            SessionStreamEvent::Delta {
                run_id: self.run_id.clone(),
                rev,
                base_seq: self.base_seq,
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

fn attachment_views_from_refs(attachments: &[AttachmentRef]) -> Vec<AttachmentView> {
    attachments
        .iter()
        .map(|att| AttachmentView {
            name: att.name.clone(),
            path: (!att.path.is_empty()).then(|| att.path.clone()),
            blob_id: att.blob_id.clone(),
            mime_type: att.mime_type.clone(),
            size_bytes: att.size_bytes,
            width: att.width,
            height: att.height,
            line_range: None,
            is_image: att.is_image,
        })
        .collect()
}

fn attachment_views_from_blobs(blobs: &[BlobRef]) -> Vec<AttachmentView> {
    blobs
        .iter()
        .map(|blob| AttachmentView {
            name: blob.name.clone(),
            path: None,
            blob_id: Some(blob.blob_id.clone()),
            mime_type: Some(blob.mime_type.clone()),
            size_bytes: Some(blob.size_bytes),
            width: blob.width,
            height: blob.height,
            line_range: None,
            is_image: blob.mime_type.starts_with("image/"),
        })
        .collect()
}

fn ensure_attachment_budget(total_bytes: u64, max_total_bytes: u64) -> Result<(), String> {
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
    Some(user_display_from_profile(&profile))
}

#[tauri::command]
pub async fn get_auth_user(state: State<'_, AppState>) -> Result<Option<UserDisplay>, String> {
    let client = auth::FirebaseAuthClient::new();
    if let Some(token) = state.access_token() {
        match client.get_user(token.expose_secret()).await {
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
                    Ok(Some(user_display_from_profile(&profile)))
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
    limit: Option<usize>,
    cursor: Option<String>,
) -> Result<SessionPageResponse, String> {
    let Some(user_id) = state.current_user_id() else {
        return Ok(SessionPageResponse {
            items: Vec::new(),
            next_cursor: None,
        });
    };
    let canonical = canonical_string(&workspace_path);
    let capped_limit = limit.unwrap_or(50).clamp(1, 100);
    if crate::cloud::is_cloud_workspace(&canonical) {
        state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
        let tok = state.require_token_str().map_err(|e| e.to_string())?;
        return state
            .core
            .cloud_sessions(
                &tok,
                &SessionPageRequest {
                    workspace: Some(canonical),
                    limit: Some(capped_limit),
                    cursor,
                },
            )
            .await
            .map_err(|e| map_core_err(e).to_string());
    }
    state
        .memory
        .list_sessions_page(&canonical, &user_id, capped_limit, cursor.as_deref())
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
pub fn reset_session(state: State<'_, AppState>) -> SessionPatch {
    state.session_epoch.next();
    state.session_state.lock().reset()
}

#[tauri::command]
pub async fn load_session(
    state: State<'_, AppState>,
    session_id: String,
    limit: Option<usize>,
) -> Result<SessionPatch, String> {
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
        Ok(s.load_page(&session_id, page.records, page.has_more, page.earliest_seq))
    } else {
        Ok(s.reset_patch())
    }
}

#[tauri::command]
pub async fn load_earlier_session(
    state: State<'_, AppState>,
    session_id: String,
    limit: Option<usize>,
) -> Result<SessionPatch, String> {
    let user_id = state
        .current_user_id()
        .ok_or_else(|| "authentication required".to_string())?;
    let capped_limit = limit.unwrap_or(50).clamp(1, 200);
    let epoch = state.session_epoch.current();
    let before = state.session_state.lock().earliest_seq;
    let Some(before_seq) = before else {
        return Ok(SessionPatch::HistoryPrepended {
            messages: Vec::new(),
            has_more: false,
            earliest_seq: None,
        });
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
        Ok(s.prepend_page(page.records, page.has_more, page.earliest_seq))
    } else {
        Ok(SessionPatch::HistoryPrepended {
            messages: Vec::new(),
            has_more: s.has_more,
            earliest_seq: s.earliest_seq,
        })
    }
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

fn abort_optimistic(state: &AppState, epoch: u64, on_event: &Channel<SessionPatch>) {
    if !state.session_epoch.is_current(epoch) {
        return;
    }
    let patches = state.session_state.lock().abort_optimistic_turn();
    send_patches(on_event, patches);
}

#[tauri::command]
pub async fn start_chat(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    model: String,
    prompt: String,
    attachments: Vec<DesktopAttachmentInput>,
    thinking_effort: String,
    on_event: Channel<SessionPatch>,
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
    let max_total_bytes = limits.max_attachment_total_bytes;

    // Validate all local attachment file sizes up-front without buffering base64 across IPC.
    let mut total_bytes = 0u64;
    for att in &attachments {
        let meta = tokio::fs::metadata(&att.path)
            .await
            .map_err(|e| format!("cannot read {}: {e}", att.name))?;
        if !meta.is_file() {
            return Err(format!("{} is not a file", att.name));
        }
        if meta.len() > max_attachment_bytes {
            return Err(format!(
                "{} exceeds the {} MB limit",
                att.name,
                max_attachment_bytes / (1024 * 1024)
            ));
        }
        total_bytes = total_bytes.saturating_add(meta.len());
        ensure_attachment_budget(total_bytes, max_total_bytes)?;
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

    let workspace = match current.as_ref() {
        Workspace::Local(path) => path.clone(),
        Workspace::Cloud(_) => {
            if let Err(e) = state.ensure_fresh_token().await {
                return Err(e.to_string());
            }
            let tok = state.require_token_str().map_err(|e| e.to_string())?;
            let mut uploaded_blobs: Vec<BlobRef> = Vec::with_capacity(attachments.len());
            for att in &attachments {
                let path = Path::new(&att.path);
                let mime = file_mime(path);
                let blob = state
                    .core
                    .upload_blob_file(&tok, path, &mime, &att.name)
                    .await
                    .map_err(|e| format!("failed to upload {}: {}", att.name, map_core_err(e)))?;
                // Also cache uploaded image blobs locally so orch-media://blob/{id} renders instantly.
                if let Some(local_cache_path) = state.blob_path(&blob.blob_id) {
                    if !local_cache_path.exists() {
                        let _ = tokio::fs::copy(path, &local_cache_path).await;
                        if let Some(mp) = state.blob_mime_path(&blob.blob_id) {
                            let _ = tokio::fs::write(mp, blob.mime_type.as_bytes()).await;
                        }
                    }
                }
                uploaded_blobs.push(blob);
            }

            let optimistic_views = attachment_views_from_blobs(&uploaded_blobs);
            let (after_seq, initial_patches) = {
                let mut s = state.session_state.lock();
                let patches = s.begin_optimistic_turn(run_id.clone(), &prompt, optimistic_views);
                (s.last_seq, patches)
            };
            send_patches(&on_event, initial_patches);

            let req = CloudChatStreamRequest {
                session_id: session_id.clone(),
                prompt: prompt.clone(),
                model: model.clone(),
                workspace: workspace_string.clone(),
                attachments: uploaded_blobs,
                thinking_effort,
                idempotency_key: Some(run_id.clone()),
                platform: Some("desktop".to_string()),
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
                    let mut patches = Vec::new();
                    {
                        let mut s = state.session_state.lock();
                        patches.push(s.set_tail_error(message));
                        let last = s.last_seq;
                        let out = s.apply_stream_event(&SessionStreamEvent::Done {
                            last_seq: last,
                            running: false,
                        });
                        patches.extend(out.patches);
                    }
                    send_patches(&on_event, patches);
                }
            }
            return Ok(());
        }
    };

    // Prepare local attachments: hash & store in local content-addressed blob cache.
    let mut local_attachments: Vec<AttachmentRef> = Vec::with_capacity(attachments.len());
    for att in &attachments {
        let path = Path::new(&att.path);
        let bytes = tokio::fs::read(path)
            .await
            .map_err(|e| format!("cannot read {}: {e}", att.name))?;
        let mime = file_mime(path);
        let ext = Path::new(&att.name)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("");
        let is_image = att.is_image || is_raster_extension(ext) || mime.starts_with("image/");
        let (blob_id, sha256) = state
            .store_local_blob_bytes(&bytes, &mime)
            .await
            .map_err(|e| e.to_string())?;
        let size_bytes = bytes.len() as u64;
        local_attachments.push(AttachmentRef {
            path: att.path.clone(),
            name: att.name.clone(),
            is_image,
            blob_id: Some(blob_id),
            sha256: Some(sha256),
            mime_type: Some(mime),
            size_bytes: Some(size_bytes),
            width: None,
            height: None,
            raw_bytes: Some(bytes),
        });
    }

    let optimistic_attachments = attachment_views_from_refs(&local_attachments);
    let (base_seq, initial_patches) = {
        let mut s = state.session_state.lock();
        let patches = s.begin_optimistic_turn(run_id.clone(), &prompt, optimistic_attachments);
        (s.last_seq, patches)
    };
    send_patches(&on_event, initial_patches);

    let setup_res = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err("cancelled".to_string()),
        res = async {
            tokio::try_join!(
                async {
                    preflight(&state, &model).await.map_err(|error| {
                        sentry::capture_message(
                            &format!("chat preflight failed: {error}"),
                            sentry::Level::Error,
                        );
                        error
                    })
                },
                async {
                    state
                        .memory
                        .session_owner(&session_id)
                        .await
                        .map_err(|e| e.to_string())
                },
                async {
                    state
                        .connector_manager
                        .prepare_session(Some("desktop"))
                        .await
                        .map_err(|error| {
                            let msg = error.to_string();
                            sentry::capture_message(
                                &format!("connectors prepare failed: {msg}"),
                                sentry::Level::Error,
                            );
                            msg
                        })
                },
                async {
                    Ok::<bool, String>(
                        state
                            .memory
                            .session_has_title(&session_id)
                            .await
                            .unwrap_or(false),
                    )
                },
            )
        } => res,
    };
    let (
        Preflight {
            model_info,
            client,
            user_id,
        },
        stored_owner,
        connector_tools,
        has_title,
    ) = match setup_res {
        Ok(tuple) => tuple,
        Err(error) => {
            abort_optimistic(&state, epoch, &on_event);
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
    if let Err(error) = ensure_owner(
        Some(stored_owner.as_deref().unwrap_or(run_owner.as_str())),
        &user_id,
    ) {
        abort_optimistic(&state, epoch, &on_event);
        return Err(error);
    }
    let ops: Arc<dyn WorkspaceOps> = Arc::new(LocalWorkspaceOps {
        workspace: Some(workspace.clone()),
        command_manager: (*state.command_manager).clone(),
    });
    let built = match build_user_message(
        &*ops,
        &prompt,
        &local_attachments,
        model_info.supports_images(),
    )
    .await
    {
        Ok(built) => built,
        Err(error) => {
            abort_optimistic(&state, epoch, &on_event);
            sentry::capture_message(&format!("build_user_message failed: {error}"), sentry::Level::Error);
            return Err(error);
        }
    };
    let sink = Arc::new(TauriEventSink {
        run_id: run_id.clone(),
        rev: AtomicU64::new(0),
        base_seq,
        epoch,
        channel: on_event.clone(),
        app: app.clone(),
    });
    if !built.notes.is_empty() {
        sink.send(ChatEvent::notice(built.notes.join("\n")));
    }
    if let Err(error) = state
        .memory
        .touch_session(&session_id, &workspace_string, &user_id)
        .await
    {
        abort_optimistic(&state, epoch, &on_event);
        sentry::capture_error(&error);
        return Err(format!("failed to save the chat request: {error}"));
    }
    let _ = app.emit("sessions-updated", ());
    if !has_title {
        spawn_title_generation(&app, &state, &session_id, &prompt);
    }
    let event_sink: Arc<dyn EventSink> = sink;
    let summarizer: Arc<dyn SummarizerBackend> = Arc::new(CoreSummarizer {
        core: state.core.clone(),
        token: state.token.clone(),
    });
    let store: Arc<dyn SessionStore> = Arc::new(state.memory.clone());
    let chat = match ChatRun::begin(RunParams {
        session_id: &session_id,
        run_id: &run_id,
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
        connector_tools,
        thinking_effort: parsed_effort,
        skills,
    })
    .await;
    let prompt_msg = built.message.clone();
    let result = run_chat(agent, &chat, built).await;
    let failed_message = match &result.outcome {
        RunOutcome::Failed(message) => Some(message.clone()),
        _ => None,
    };
    ops.cleanup_foreground_commands(&run_id).await;
    if let Err(error) = chat.finish(&prompt_msg, result).await {
        tracing::error!(error = %error, "failed to save conversation");
        sentry::capture_error(&error);
    }
    drop(run_guard);
    let _ = app.emit("sessions-updated", ());

    let reload_limit = state.session_state.lock().committed_messages.len().max(50) + 20;
    let reloaded = state.memory.get_history(&session_id, reload_limit, None).await;
    if state.session_epoch.is_current(epoch) {
        let mut patches = Vec::new();
        {
            let mut s = state.session_state.lock();
            match reloaded {
                Ok(page) => {
                    patches.push(s.load_page(
                        &session_id,
                        page.records,
                        page.has_more,
                        page.earliest_seq,
                    ));
                }
                Err(error) => {
                    tracing::error!(error = %error, "failed to reload session history");
                    sentry::capture_error(&error);
                    let last = s.last_seq;
                    let out = s.apply_stream_event(&SessionStreamEvent::Done {
                        last_seq: last,
                        running: false,
                    });
                    patches.extend(out.patches);
                    patches.push(s.set_tail_error(format!("Failed to reload session history: {error}")));
                }
            }
            if let Some(message) = failed_message {
                sentry::capture_message(&format!("chat run failed: {message}"), sentry::Level::Error);
                patches.push(s.set_tail_error(message));
            }
        }
        send_patches(&on_event, patches);
    }
    Ok(())
}

#[tauri::command]
pub async fn stream_cloud_session(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    on_event: Channel<SessionPatch>,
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
    state
        .ensure_fresh_token()
        .await
        .map_err(|error| error.to_string())?;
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
            let mut patches = Vec::new();
            {
                let mut s = state.session_state.lock();
                patches.push(s.set_tail_error(error.to_string()));
                let last = s.last_seq;
                let out = s.apply_stream_event(&SessionStreamEvent::Done {
                    last_seq: last,
                    running: false,
                });
                patches.extend(out.patches);
            }
            send_patches(&on_event, patches);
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
        let workspace = state
            .workspace()
            .ok_or_else(|| "Open a workspace folder before opening a terminal".to_string())?;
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
    cursor: Option<String>,
) -> Result<GithubReposPageResponse, String> {
    state.ensure_fresh_token().await.map_err(|e| e.to_string())?;
    let tok = state.require_token_str().map_err(|e| e.to_string())?;
    state
        .core
        .github_repos(&tok, &query, cursor.as_deref())
        .await
        .map_err(|e| {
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
