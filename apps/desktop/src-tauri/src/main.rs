#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod auth;
mod local_server;

use std::sync::Arc;
use std::sync::atomic::Ordering;

use orch_protocol::{DesktopAuthTokens, InteractionDto, ORCH_VERSION};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
#[cfg(not(target_os = "macos"))]
use tauri_plugin_updater::UpdaterExt;
use tokio::sync::Mutex;
use url::Url;

use crate::auth::{DesktopAuthVault, LoopbackHandle, start_one_shot_loopback};
use crate::local_server::{StartedLocalServer, start_local_server};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdaterStatusPayload {
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    percent: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowStatePayload {
    maximized: bool,
    fullscreen: bool,
    focused: bool,
}

struct DesktopAppState {
    vault: Arc<DesktopAuthVault>,
    local: StartedLocalServer,
    connector_loopback: Arc<Mutex<Option<LoopbackHandle>>>,
}

#[tauri::command]
fn get_local_api_base_url(state: State<'_, DesktopAppState>) -> String {
    state.local.base_url.clone()
}

#[tauri::command]
fn get_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    }
}

#[tauri::command]
async fn get_auth_state(state: State<'_, DesktopAppState>) -> Result<Option<DesktopAuthTokens>, String> {
    Ok(state.vault.get_tokens().await)
}

#[tauri::command]
async fn open_sign_in(
    app: AppHandle,
    state: State<'_, DesktopAppState>,
) -> Result<bool, String> {
    let url = state
        .vault
        .start_sign_in_url()
        .await
        .map_err(|e| e.to_string())?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
async fn refresh_auth(state: State<'_, DesktopAppState>) -> Result<Option<DesktopAuthTokens>, String> {
    Ok(state.vault.refresh(true).await)
}

#[tauri::command]
async fn clear_auth(state: State<'_, DesktopAppState>) -> Result<bool, String> {
    state.vault.clear().await;
    Ok(true)
}

#[tauri::command]
async fn pick_directory(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .pick_folder(move |folder| {
            let path = folder.and_then(|fp| fp.into_path().ok()).map(|p| p.to_string_lossy().into_owned());
            let _ = tx.send(path);
        });
    Ok(rx.await.unwrap_or(None))
}

#[tauri::command]
async fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    let parsed = Url::parse(&url).map_err(|e| e.to_string())?;
    if matches!(parsed.scheme(), "http" | "https" | "mailto") {
        app.opener()
            .open_url(url, None::<&str>)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn start_connector_oauth(
    app: AppHandle,
    state: State<'_, DesktopAppState>,
) -> Result<String, String> {
    if let Some(prev) = state.connector_loopback.lock().await.take() {
        prev.close();
    }
    let app_cb = app.clone();
    let loopback_store = Arc::clone(&state.connector_loopback);
    let handle = start_one_shot_loopback(
        "/oauth/composio",
        "Connector authorized. You can close this tab and return to Orch.",
        move |params| {
            let mut ser = url::form_urlencoded::Serializer::new(String::new());
            for (k, v) in params {
                ser.append_pair(&k, &v);
            }
            let query = ser.finish();
            let _ = app_cb.emit("orch:connector-callback", query);
            if let Some(win) = app_cb.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
            tokio::spawn(async move {
                let _ = loopback_store.lock().await.take();
            });
        },
    )
    .await
    .map_err(|e| e.to_string())?;

    let url = handle.url.clone();
    *state.connector_loopback.lock().await = Some(handle);
    Ok(url)
}

#[cfg(target_os = "macos")]
const RELEASES_LATEST_JSON_URL: &str =
    "https://github.com/sameer786ss/orch/releases/latest/download/latest.json";
#[cfg(target_os = "macos")]
const RELEASES_LATEST_PAGE_URL: &str = "https://github.com/sameer786ss/orch/releases/latest";

#[cfg(target_os = "macos")]
fn parse_semver_triplet(raw: &str) -> Option<(u64, u64, u64)> {
    let cleaned = raw.trim().trim_start_matches('v').split('-').next()?;
    let mut parts = cleaned.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    Some((major, minor, patch))
}

#[cfg(target_os = "macos")]
#[tauri::command]
async fn check_for_updates(app: AppHandle) -> Result<UpdaterStatusPayload, String> {
    if cfg!(debug_assertions) {
        return Ok(UpdaterStatusPayload {
            status: "idle".to_string(),
            version: None,
            percent: None,
            error: None,
        });
    }

    #[derive(Deserialize)]
    struct LatestManifest {
        version: String,
    }

    let resp = match reqwest::get(RELEASES_LATEST_JSON_URL).await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            return Ok(UpdaterStatusPayload {
                status: "error".to_string(),
                version: None,
                percent: None,
                error: Some(format!("Update check failed ({})", r.status())),
            });
        }
        Err(e) => {
            return Ok(UpdaterStatusPayload {
                status: "error".to_string(),
                version: None,
                percent: None,
                error: Some(e.to_string()),
            });
        }
    };

    let Ok(manifest) = resp.json::<LatestManifest>().await else {
        return Ok(UpdaterStatusPayload {
            status: "up-to-date".to_string(),
            version: None,
            percent: None,
            error: None,
        });
    };

    let current = &app.package_info().version;
    let current_triplet = (current.major, current.minor, current.patch);
    let Some(remote_triplet) = parse_semver_triplet(&manifest.version) else {
        return Ok(UpdaterStatusPayload {
            status: "up-to-date".to_string(),
            version: None,
            percent: None,
            error: None,
        });
    };

    if remote_triplet > current_triplet {
        let version = manifest.version.trim().trim_start_matches('v').to_string();
        Ok(UpdaterStatusPayload {
            status: "manualUpdate".to_string(),
            version: Some(version),
            percent: None,
            error: None,
        })
    } else {
        Ok(UpdaterStatusPayload {
            status: "up-to-date".to_string(),
            version: None,
            percent: None,
            error: None,
        })
    }
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
async fn check_for_updates(app: AppHandle) -> Result<UpdaterStatusPayload, String> {
    if cfg!(debug_assertions) {
        return Ok(UpdaterStatusPayload {
            status: "idle".to_string(),
            version: None,
            percent: None,
            error: None,
        });
    }
    let Ok(updater) = app.updater() else {
        return Ok(UpdaterStatusPayload {
            status: "up-to-date".to_string(),
            version: None,
            percent: None,
            error: None,
        });
    };
    match updater.check().await {
        Ok(Some(update)) => {
            let version = update.version.clone();
            let _ = app.emit(
                "orch:updater-status",
                UpdaterStatusPayload {
                    status: "downloading".to_string(),
                    version: Some(version.clone()),
                    percent: Some(0),
                    error: None,
                },
            );
            let app_prog = app.clone();
            let ver_prog = version.clone();
            let mut downloaded: usize = 0;
            match update
                .download_and_install(
                    move |chunk_len, content_len| {
                        downloaded += chunk_len;
                        let pct = content_len
                            .filter(|&tot| tot > 0)
                            .map(|tot| ((downloaded as u64) * 100) / tot)
                            .unwrap_or(0);
                        let _ = app_prog.emit(
                            "orch:updater-status",
                            UpdaterStatusPayload {
                                status: "downloading".to_string(),
                                version: Some(ver_prog.clone()),
                                percent: Some(pct.min(100)),
                                error: None,
                            },
                        );
                    },
                    || {},
                )
                .await
            {
                Ok(()) => Ok(UpdaterStatusPayload {
                    status: "downloaded".to_string(),
                    version: Some(version),
                    percent: Some(100),
                    error: None,
                }),
                Err(e) => Ok(UpdaterStatusPayload {
                    status: "error".to_string(),
                    version: None,
                    percent: None,
                    error: Some(e.to_string()),
                }),
            }
        }
        Ok(None) => Ok(UpdaterStatusPayload {
            status: "up-to-date".to_string(),
            version: None,
            percent: None,
            error: None,
        }),
        Err(e) => Ok(UpdaterStatusPayload {
            status: "error".to_string(),
            version: None,
            percent: None,
            error: Some(e.to_string()),
        }),
    }
}

#[cfg(target_os = "macos")]
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<bool, String> {
    app.opener()
        .open_url(RELEASES_LATEST_PAGE_URL, None::<&str>)
        .map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<bool, String> {
    let _ = app.emit(
        "orch:updater-status",
        UpdaterStatusPayload {
            status: "installing".to_string(),
            version: None,
            percent: None,
            error: None,
        },
    );
    app.restart();
}

fn emit_window_state(window: &tauri::WebviewWindow) {
    let payload = WindowStatePayload {
        maximized: window.is_maximized().unwrap_or(false),
        fullscreen: window.is_fullscreen().unwrap_or(false),
        focused: window.is_focused().unwrap_or(true),
    };
    let _ = window.emit("orch:window-state", payload);
}

fn main() {
    let dsn = std::env::var("SENTRY_DSN")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let _sentry_guard = dsn.as_deref().map(|d| {
        sentry::init((
            d,
            sentry::ClientOptions {
                release: Some(format!("orch-desktop@{ORCH_VERSION}").into()),
                environment: Some(if cfg!(debug_assertions) {
                    "development".into()
                } else {
                    "production".into()
                }),
                traces_sample_rate: if cfg!(debug_assertions) { 1.0 } else { 0.2 },
                ..Default::default()
            },
        ))
    });

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let app_handle = app.handle().clone();
            let app_auth = app_handle.clone();
            let app_err = app_handle.clone();

            let vault = Arc::new(
                DesktopAuthVault::new(
                    Arc::new(move |tokens| {
                        let _ = app_auth.emit("orch:auth-updated", &tokens);
                        if tokens.is_some()
                            && let Some(win) = app_auth.get_webview_window("main")
                        {
                            let _ = win.unminimize();
                            let _ = win.set_focus();
                        }
                    }),
                    Arc::new(move |message| {
                        let _ = app_err.emit("orch:auth-error", message);
                        if let Some(win) = app_err.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.set_focus();
                        }
                    }),
                )
                .map_err(|e| std::io::Error::other(e.to_string()))?,
            );

            let user_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| std::io::Error::other(e.to_string()))?;
            let db_path = user_data_dir.join("orch.sqlite");
            let default_workspace_dir = user_data_dir.join("workspace");

            let app_int = app_handle.clone();
            let on_notify_interaction = Arc::new(move |thread: &orch_storage::StoredThreadRecord, interaction: &InteractionDto| {
                if let Some(win) = app_int.get_webview_window("main")
                    && win.is_focused().unwrap_or(false)
                {
                    return;
                }
                let (title, body) = match interaction {
                    InteractionDto::Approval { command, .. } => (
                        format!("Orch · Approve command ({})", thread.workspace_label),
                        command.chars().take(240).collect::<String>(),
                    ),
                    InteractionDto::Question { question, .. } => (
                        format!("Orch · Question ({})", thread.workspace_label),
                        question.chars().take(240).collect::<String>(),
                    ),
                };
                let _ = app_int.notification().builder().title(title).body(body).show();
            });

            let on_dismiss_interaction = Arc::new(|_id: &str| {});

            let app_run = app_handle.clone();
            let on_notify_run = Arc::new(move |thread: &orch_storage::StoredThreadRecord, run: &orch_protocol::RunInfoDto| {
                if let Some(win) = app_run.get_webview_window("main")
                    && win.is_focused().unwrap_or(false)
                {
                    return;
                }
                let title = if run.status == orch_protocol::RunStatus::Failed {
                    format!("Orch · Run failed ({})", thread.workspace_label)
                } else {
                    format!("Orch · {}", thread.title)
                };
                let body = if run.status == orch_protocol::RunStatus::Failed {
                    run.error_message
                        .clone()
                        .unwrap_or_else(|| "Agent run failed.".to_string())
                } else {
                    "Finished working on your request.".to_string()
                };
                let _ = app_run.notification().builder().title(title).body(body).show();
            });

            let local = tauri::async_runtime::block_on(start_local_server(
                &db_path,
                default_workspace_dir,
                Arc::clone(&vault),
                on_notify_interaction,
                on_dismiss_interaction,
                on_notify_run,
            ))
            .map_err(|e| std::io::Error::other(e.to_string()))?;

            if let Some(win) = app.get_webview_window("main") {
                #[cfg(target_os = "windows")]
                let _ = win.set_decorations(false);
                emit_window_state(&win);
                let _ = win.show();
                let _ = win.set_focus();
            }

            app.manage(DesktopAppState {
                vault,
                local,
                connector_loopback: Arc::new(Mutex::new(None)),
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if let Some(wv) = window.app_handle().get_webview_window(window.label()) {
                match event {
                    WindowEvent::Focused(_) | WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                        emit_window_state(&wv);
                    }
                    WindowEvent::Destroyed => {
                        if let Some(state) = window.app_handle().try_state::<DesktopAppState>() {
                            state.local.draining.store(true, Ordering::SeqCst);
                            state.local.exec_registry.kill_all();
                        }
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_local_api_base_url,
            get_platform,
            get_auth_state,
            open_sign_in,
            refresh_auth,
            clear_auth,
            pick_directory,
            open_external,
            start_connector_oauth,
            check_for_updates,
            install_update,
        ]);

    if let Err(err) = builder.run(tauri::generate_context!()) {
        eprintln!("Tauri desktop runtime error: {err}");
    }
}
