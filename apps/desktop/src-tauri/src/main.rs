#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod auth;
mod local_server;

use std::sync::Arc;

use orch_protocol::{DesktopAuthTokens, ORCH_VERSION};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Mutex;
use url::Url;

use crate::auth::{DesktopAuthVault, LoopbackHandle, start_one_shot_loopback};
use crate::local_server::{LocalServer, NotifyFn, start_local_server};

#[cfg(not(target_os = "macos"))]
const UPDATER_STATUS_EVENT: &str = "orch:updater-status";

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdaterStatusPayload {
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    percent: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

impl UpdaterStatusPayload {
    fn status(status: &'static str) -> Self {
        Self {
            status,
            ..Self::default()
        }
    }

    fn error(message: impl ToString) -> Self {
        Self {
            status: "error",
            error: Some(message.to_string()),
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowStatePayload {
    maximized: bool,
    fullscreen: bool,
    focused: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalApiInfo {
    base_url: String,
    token: String,
}

/// A downloaded update waiting for the user to restart.
#[cfg(not(target_os = "macos"))]
struct PendingUpdate {
    update: tauri_plugin_updater::Update,
    bytes: Vec<u8>,
}

struct DesktopAppState {
    vault: Arc<DesktopAuthVault>,
    local: LocalServer,
    connector_loopback: Arc<Mutex<Option<LoopbackHandle>>>,
    #[cfg(not(target_os = "macos"))]
    pending_update: Mutex<Option<PendingUpdate>>,
}

fn focus_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

#[tauri::command]
fn get_local_api(state: State<'_, DesktopAppState>) -> LocalApiInfo {
    LocalApiInfo {
        base_url: state.local.base_url.clone(),
        token: state.local.token.clone(),
    }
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
async fn get_cloud_token(state: State<'_, DesktopAppState>) -> Result<Option<String>, String> {
    Ok(state.vault.get_valid_id_token().await)
}

#[tauri::command]
async fn open_sign_in(app: AppHandle, state: State<'_, DesktopAppState>) -> Result<bool, String> {
    let url = state.vault.start_sign_in_url().await.map_err(|e| e.to_string())?;
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())?;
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
    app.dialog().file().pick_folder(move |folder| {
        let path = folder
            .and_then(|fp| fp.into_path().ok())
            .map(|p| p.to_string_lossy().into_owned());
        let _ = tx.send(path);
    });
    rx.await.map_err(|_| "The folder picker closed unexpectedly".to_string())
}

#[tauri::command]
async fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    let parsed = Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(parsed.scheme(), "http" | "https" | "mailto") {
        return Err(format!("Refusing to open a {} link", parsed.scheme()));
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
async fn start_connector_oauth(app: AppHandle, state: State<'_, DesktopAppState>) -> Result<String, String> {
    if let Some(prev) = state.connector_loopback.lock().await.take() {
        prev.close();
    }
    let app_cb = app.clone();
    let loopback_store = Arc::clone(&state.connector_loopback);
    let handle = start_one_shot_loopback(
        "/oauth/composio",
        "Connector authorized. You can close this tab and return to Orch.",
        move |params| {
            let query = url::form_urlencoded::Serializer::new(String::new())
                .extend_pairs(params)
                .finish();
            let _ = app_cb.emit("orch:connector-callback", query);
            focus_main_window(&app_cb);
            tokio::spawn(async move {
                loopback_store.lock().await.take();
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
const RELEASES_LATEST_JSON_URL: &str = "https://github.com/sameer786ss/orch/releases/latest/download/latest.json";
#[cfg(target_os = "macos")]
const RELEASES_LATEST_PAGE_URL: &str = "https://github.com/sameer786ss/orch/releases/latest";

#[cfg(target_os = "macos")]
fn parse_semver_triplet(raw: &str) -> Option<(u64, u64, u64)> {
    let cleaned = raw.trim().trim_start_matches('v').split('-').next()?;
    let mut parts = cleaned.split('.').map(str::parse::<u64>);
    match (parts.next(), parts.next(), parts.next()) {
        (Some(Ok(major)), Some(Ok(minor)), Some(Ok(patch))) => Some((major, minor, patch)),
        _ => None,
    }
}

/// macOS builds are not auto-updated: compare against the latest GitHub release and offer a manual download.
#[cfg(target_os = "macos")]
#[tauri::command]
async fn check_for_updates(app: AppHandle) -> Result<UpdaterStatusPayload, String> {
    #[derive(serde::Deserialize)]
    struct LatestManifest {
        version: String,
    }

    if cfg!(debug_assertions) {
        return Ok(UpdaterStatusPayload::status("idle"));
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let manifest = match client.get(RELEASES_LATEST_JSON_URL).send().await {
        Ok(resp) if resp.status().is_success() => match resp.json::<LatestManifest>().await {
            Ok(manifest) => manifest,
            Err(err) => return Ok(UpdaterStatusPayload::error(format!("Invalid release manifest: {err}"))),
        },
        Ok(resp) => return Ok(UpdaterStatusPayload::error(format!("Update check failed ({})", resp.status()))),
        Err(err) => return Ok(UpdaterStatusPayload::error(err)),
    };
    let Some(remote) = parse_semver_triplet(&manifest.version) else {
        return Ok(UpdaterStatusPayload::error(format!(
            "Invalid release version: {}",
            manifest.version
        )));
    };
    let current = &app.package_info().version;
    if remote > (current.major, current.minor, current.patch) {
        Ok(UpdaterStatusPayload {
            status: "manualUpdate",
            version: Some(manifest.version.trim().trim_start_matches('v').to_string()),
            ..UpdaterStatusPayload::default()
        })
    } else {
        Ok(UpdaterStatusPayload::status("up-to-date"))
    }
}

/// Checks for and downloads an update. Installing waits for `install_update`, because the
/// Windows installer quits the app.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
async fn check_for_updates(app: AppHandle, state: State<'_, DesktopAppState>) -> Result<UpdaterStatusPayload, String> {
    use tauri_plugin_updater::UpdaterExt;

    if cfg!(debug_assertions) {
        return Ok(UpdaterStatusPayload::status("idle"));
    }
    let updater = match app
        .updater_builder()
        .timeout(std::time::Duration::from_secs(300))
        .build()
    {
        Ok(updater) => updater,
        Err(err) => return Ok(UpdaterStatusPayload::error(err)),
    };
    let update = match updater.check().await {
        Ok(Some(update)) => update,
        Ok(None) => return Ok(UpdaterStatusPayload::status("up-to-date")),
        Err(err) => return Ok(UpdaterStatusPayload::error(err)),
    };

    let version = update.version.clone();
    let progress = UpdaterStatusPayload {
        status: "downloading",
        version: Some(version.clone()),
        percent: Some(0),
        error: None,
    };
    let _ = app.emit(UPDATER_STATUS_EVENT, progress.clone());
    let app_progress = app.clone();
    let mut downloaded: u64 = 0;
    let bytes = update
        .download(
            move |chunk_len, content_len| {
                downloaded += chunk_len as u64;
                let percent = content_len.filter(|&total| total > 0).map(|total| (downloaded * 100 / total).min(100));
                let _ = app_progress.emit(
                    UPDATER_STATUS_EVENT,
                    UpdaterStatusPayload {
                        percent,
                        ..progress.clone()
                    },
                );
            },
            || {},
        )
        .await;
    match bytes {
        Ok(bytes) => {
            *state.pending_update.lock().await = Some(PendingUpdate { update, bytes });
            Ok(UpdaterStatusPayload {
                status: "downloaded",
                version: Some(version),
                percent: Some(100),
                error: None,
            })
        }
        Err(err) => Ok(UpdaterStatusPayload::error(err)),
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

/// Installs the downloaded update after stopping runs and terminals, then restarts.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
async fn install_update(app: AppHandle, state: State<'_, DesktopAppState>) -> Result<bool, String> {
    let Some(pending) = state.pending_update.lock().await.take() else {
        return Err("No downloaded update to install".to_string());
    };
    let _ = app.emit(UPDATER_STATUS_EVENT, UpdaterStatusPayload::status("installing"));
    state.local.stop().await;
    if let Err(err) = pending.update.install(&pending.bytes) {
        let _ = app.emit(UPDATER_STATUS_EVENT, UpdaterStatusPayload::error(&err));
        return Err(err.to_string());
    }
    app.restart();
}

fn emit_window_state(window: &tauri::WebviewWindow) {
    let maximized = window.is_maximized().unwrap_or(false);
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    let focused = window.is_focused().unwrap_or(true);
    let bits = u8::from(maximized) | (u8::from(fullscreen) << 1) | (u8::from(focused) << 2);

    static LAST_BITS: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(u8::MAX);
    if LAST_BITS.swap(bits, std::sync::atomic::Ordering::Relaxed) == bits {
        return;
    }

    let payload = WindowStatePayload {
        maximized,
        fullscreen,
        focused,
    };
    let _ = window.emit("orch:window-state", payload);
}

#[tauri::command]
fn reveal_main_window(window: tauri::WebviewWindow) -> Result<(), String> {
    if !window.is_visible().map_err(|err| err.to_string())? {
        window.show().map_err(|err| err.to_string())?;
        if let Err(err) = window.set_focus() {
            tracing::warn!(error = %err, "failed to focus the main window");
        }
    }
    emit_window_state(&window);
    Ok(())
}

#[tauri::command]
fn set_window_theme(window: tauri::WebviewWindow, theme: &str) -> Result<(), String> {
    let resolved = match theme {
        "dark" => Some(tauri::Theme::Dark),
        "light" => Some(tauri::Theme::Light),
        "system" => None,
        _ => return Err(format!("unsupported window theme: {theme}")),
    };
    window.set_theme(resolved).map_err(|err| err.to_string())
}

#[cfg(target_os = "macos")]
fn install_macos_menu(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{AboutMetadata, MenuBuilder, SubmenuBuilder, WINDOW_SUBMENU_ID};

    let pkg = app.package_info();
    let cfg = app.config();
    let about = AboutMetadata {
        name: Some(pkg.name.clone()),
        version: Some(pkg.version.to_string()),
        copyright: cfg.bundle.copyright.clone(),
        authors: cfg.bundle.publisher.clone().map(|publisher| vec![publisher]),
        ..Default::default()
    };

    let app_menu = SubmenuBuilder::new(app, pkg.name.as_str())
        .about(Some(about))
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let view_menu = SubmenuBuilder::new(app, "View")
        .fullscreen()
        .build()?;

    let window_menu = SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, "Window")
        .minimize()
        .maximize()
        .separator()
        .bring_all_to_front()
        .separator()
        .close_window()
        .build()?;

    let menu = MenuBuilder::new(app)
        .item(&app_menu)
        .item(&edit_menu)
        .item(&view_menu)
        .item(&window_menu)
        .build()?;

    app.set_menu(menu)?;
    Ok(())
}

fn prevent_default_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    use tauri_plugin_prevent_default::Flags;

    let mut flags = Flags::FIND
        | Flags::CARET_BROWSING
        | Flags::DOWNLOADS
        | Flags::SOURCE
        | Flags::OPEN
        | Flags::PRINT;
    if !cfg!(debug_assertions) {
        flags |= Flags::DEV_TOOLS | Flags::RELOAD;
    }

    let builder = tauri_plugin_prevent_default::Builder::new().with_flags(flags);

    #[cfg(target_os = "windows")]
    let builder = builder.platform(
        tauri_plugin_prevent_default::PlatformOptions::new()
            .general_autofill(false)
            .password_autosave(false)
            .pinch_zoom(false)
            .swipe_navigation(false)
            .browser_accelerator_keys(cfg!(debug_assertions)),
    );

    builder.build()
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();

    let app_auth = handle.clone();
    let app_err = handle.clone();
    let vault = Arc::new(DesktopAuthVault::new(
        Arc::new(move |tokens| {
            let signed_in = tokens.is_some();
            let _ = app_auth.emit("orch:auth-updated", tokens);
            if signed_in {
                focus_main_window(&app_auth);
            }
        }),
        Arc::new(move |message| {
            let _ = app_err.emit("orch:auth-error", message);
            focus_main_window(&app_err);
        }),
    )?);

    let app_notify = handle.clone();
    let notify: NotifyFn = Arc::new(move |title, body| {
        let focused = app_notify
            .get_webview_window("main")
            .is_some_and(|win| win.is_focused().unwrap_or(false));
        if focused {
            return;
        }
        if let Err(err) = app_notify.notification().builder().title(title).body(body).show() {
            tracing::warn!(error = %err, "failed to show notification");
        }
    });

    let data_dir = app.path().app_data_dir()?;
    let local = tauri::async_runtime::block_on(start_local_server(
        &data_dir.join("orch.sqlite"),
        data_dir.join("workspace"),
        Arc::clone(&vault),
        notify,
    ))?;

    #[cfg(target_os = "macos")]
    install_macos_menu(app)?;

    if let Some(win) = app.get_webview_window("main") {
        emit_window_state(&win);
    }

    app.manage(DesktopAppState {
        vault,
        local,
        connector_loopback: Arc::new(Mutex::new(None)),
        #[cfg(not(target_os = "macos"))]
        pending_update: Mutex::new(None),
    });
    Ok(())
}

fn main() {
    // Initialized before the runtime/builder so native minidump crash reporting and panics work cleanly.
    let _sentry = option_env!("SENTRY_DSN")
        .map(str::trim)
        .filter(|dsn| !dsn.is_empty())
        .map(|dsn| {
            let opts = sentry::ClientOptions::new()
                .dsn(dsn)
                .release(format!("orch-desktop@{ORCH_VERSION}"));
            #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
            let opts = opts.add_integration(sentry::integrations::minidump::MinidumpIntegration::new());
            sentry::init(opts)
        });
    orch_http::init_tracing();

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let builder = tauri::Builder::default().on_web_content_process_terminate(|webview| {
        sentry::capture_message("WebView content process terminated", sentry::Level::Error);
        let _ = webview.reload();
    });
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    let builder = tauri::Builder::default();
    let builder = builder
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| focus_main_window(app)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all().difference(
                        tauri_plugin_window_state::StateFlags::VISIBLE
                            | tauri_plugin_window_state::StateFlags::DECORATIONS,
                    ),
                )
                .build(),
        )
        .plugin(prevent_default_plugin())
        .plugin(
            tauri_plugin_snap_layout::init()
                .button_id("win-max-btn")
                .build(),
        );
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    let app = builder
        .setup(setup)
        .on_window_event(|window, event| {
            if window.label() == "main"
                && matches!(
                    event,
                    WindowEvent::Focused(_) | WindowEvent::Resized(_) | WindowEvent::Moved(_)
                )
                && let Some(webview) = window.app_handle().get_webview_window(window.label())
            {
                emit_window_state(&webview);
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_local_api,
            get_platform,
            get_auth_state,
            get_cloud_token,
            open_sign_in,
            refresh_auth,
            clear_auth,
            pick_directory,
            open_external,
            start_connector_oauth,
            check_for_updates,
            install_update,
            reveal_main_window,
            set_window_theme,
        ])
        .build(tauri::generate_context!());

    match app {
        Ok(app) => app.run(|handle, event| {
            if let RunEvent::Exit = event
                && let Some(state) = handle.try_state::<DesktopAppState>()
            {
                tauri::async_runtime::block_on(state.local.stop());
            }
        }),
        Err(err) => {
            tracing::error!(error = %err, "failed to start the desktop app");
            eprintln!("Tauri desktop runtime error: {err}");
        }
    }
}
