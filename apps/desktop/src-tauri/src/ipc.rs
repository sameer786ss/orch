use std::path::PathBuf;

use orch_engine::error::AppError;
use secrecy::ExposeSecret;
use tauri::ipc::Channel;
use tauri::State;

use crate::auth::{self, user_display_from_profile};
use crate::dictation;
use crate::state::AppState;
use crate::types::{DictationEvent, LocalFileBytes, LocalOrchdInfo, UserDisplay};

async fn cached_display(state: &AppState) -> Option<UserDisplay> {
    let profile = auth::load_cached_user_async(state.data_dir.clone()).await?;
    state.set_authenticated_user(&profile.id);
    Some(user_display_from_profile(&profile))
}

#[tauri::command]
pub fn get_local_orchd(state: State<'_, AppState>) -> LocalOrchdInfo {
    state.local_orchd_info()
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
            Err(_) => state.set_token(None),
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
pub async fn get_oauth_url(
    state: State<'_, AppState>,
    redirect_to: Option<String>,
) -> Result<String, String> {
    let target = redirect_to.unwrap_or_else(|| crate::config::AUTH_REDIRECT_URL.to_string());
    let start = auth::FirebaseAuthClient::new()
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
    let target = PathBuf::from(path.trim());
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
