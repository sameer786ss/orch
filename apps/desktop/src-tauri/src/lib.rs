pub mod auth;
pub mod browser;
pub mod cloud;
pub mod config;
pub mod connectors;
pub mod credentials;
pub mod dictation;
pub mod fsapi;
pub mod ipc;
pub mod llm;
pub mod persistence;
pub mod platform;
pub mod state;
pub mod terminal;
pub mod workspace;

use std::path::Path;

use orchharness::backend::local_fs::fs_util;
use orchharness::util::{strip_prefix_ignore_ascii_case, warm_login_shell_path};
use state::{map_core_err, AppState};
use tauri::{Emitter, Manager};

pub const MAIN_WINDOW_LABEL: &str = "main";

fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

async fn handle_oauth_callback(app: &tauri::AppHandle, rest: &str) {
    let trimmed = rest.trim_start_matches('/');
    let route = trimmed.split('?').next().unwrap_or(trimmed).trim_end_matches('/');
    let normalized = format!("http://localhost/{trimmed}");
    let url = reqwest::Url::parse(&normalized).ok();
    let param = |key: &str| -> Option<String> {
        url.as_ref().and_then(|u| {
            u.query_pairs()
                .find(|(k, _)| k == key)
                .map(|(_, v)| v.into_owned())
        })
    };
    let status = param("status");

    match route {
        "composio" => {
            let error = match status.as_deref() {
                Some("success") => None,
                Some("failed") => Some("The connector sign-in was not completed".to_string()),
                _ => Some("Invalid connector sign-in callback".to_string()),
            };
            if let Some(ref err) = error {
                sentry::capture_message(&format!("connector callback error: {err}"), sentry::Level::Warning);
            }
            let _ = app.emit("connector-changed", serde_json::json!({ "error": error }));
        }
        "github" => {
            let message = param("message").filter(|s| !s.trim().is_empty());
            let login = param("login").filter(|s| !s.trim().is_empty());
            let error = match status.as_deref() {
                Some("success") => None,
                Some("failed") => Some(message.unwrap_or_else(|| "GitHub connection was not completed".to_string())),
                _ => Some("Invalid GitHub sign-in callback".to_string()),
            };
            if let Some(ref err) = error {
                sentry::capture_message(&format!("github callback error: {err}"), sentry::Level::Warning);
            }
            let _ = app.emit("github-changed", serde_json::json!({ "error": error, "login": login }));
        }
        _ => {
            let _ = app.emit(
                "connector-changed",
                serde_json::json!({ "error": "Unknown OAuth callback route" }),
            );
        }
    }
}

async fn handle_sign_in_callback(app: &tauri::AppHandle, raw_url: &str) {
    let state = app.state::<AppState>();
    let Ok(_guard) = state.sign_in_lock.acquire().await else {
        return;
    };

    if state.is_recent_auth_callback(raw_url) {
        return;
    }
    state.mark_recent_auth_callback(raw_url);

    let Some(session_id) = state.consume_sign_in_window() else {
        if state.current_user_id().is_none() {
            sentry::capture_message("sign-in link expired or consumed", sentry::Level::Warning);
            let _ = app.emit(
                "auth-error",
                serde_json::json!({
                    "error": "This sign-in link has expired. Start sign-in from the app and try again."
                }),
            );
        }
        return;
    };

    match auth::handle_auth_callback(raw_url, session_id.as_deref()).await {
        Ok(completed) => {
            state
                .complete_sign_in(completed.id_token, &completed.profile)
                .await;
            let _ = app.emit(
                "auth-changed",
                serde_json::json!({
                    "user": auth::user_display_from_profile(&completed.profile),
                    "error": null
                }),
            );
        }
        Err(err) => {
            sentry::capture_message(&format!("auth callback error: {err}"), sentry::Level::Error);
            let _ = app.emit("auth-error", serde_json::json!({ "error": err }));
        }
    }
}

async fn handle_deep_link_url(app: &tauri::AppHandle, raw_url: &str) {
    if let Some(rest) = strip_prefix_ignore_ascii_case(raw_url, "orch://oauth/") {
        handle_oauth_callback(app, rest).await;
    } else if is_sign_in_callback_url(raw_url) {
        handle_sign_in_callback(app, raw_url).await;
    }
    focus_main_window(app);
}

fn is_sign_in_callback_url(raw_url: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(raw_url) else {
        return false;
    };
    url.scheme().eq_ignore_ascii_case("orch")
        && url
            .host_str()
            .is_some_and(|host| host.eq_ignore_ascii_case("auth-callback"))
        && (url.path().is_empty() || url.path() == "/")
}

fn media_error_response(status: u16, msg: &str) -> http::Response<Vec<u8>> {
    http::Response::builder()
        .status(status)
        .header(http::header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(msg.as_bytes().to_vec())
        .unwrap_or_else(|_| http::Response::new(Vec::new()))
}

async fn serve_orch_media(app: tauri::AppHandle, uri_str: String) -> http::Response<Vec<u8>> {
    let Ok(parsed) = reqwest::Url::parse(&uri_str) else {
        return media_error_response(400, "invalid media url");
    };
    let state = app.state::<AppState>();

    // Support both `orch-media://localhost/blob/<id>` (and Windows `http://orch-media.localhost/blob/<id>`)
    // as well as `orch-media://blob/<id>`.
    let host = parsed.host_str().unwrap_or("");
    let path = parsed.path().trim_start_matches('/');

    let blob_id = if host.eq_ignore_ascii_case("blob") {
        Some(path.trim_end_matches('/').to_string())
    } else if let Some(rest) = path.strip_prefix("blob/") {
        Some(rest.trim_end_matches('/').to_string())
    } else {
        None
    };

    if let Some(id) = blob_id.filter(|s| !s.is_empty()) {
        return match state.resolve_blob(&id).await {
            Ok((bytes, mime)) => http::Response::builder()
                .status(200)
                .header(http::header::CONTENT_TYPE, mime)
                .header(http::header::CACHE_CONTROL, "public, max-age=31536000, immutable")
                .header(http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .body(bytes)
                .unwrap_or_else(|_| http::Response::new(Vec::new())),
            Err(err) => media_error_response(404, &err),
        };
    }

    let is_file = host.eq_ignore_ascii_case("file") || path == "file";
    if is_file {
        let target_path = parsed
            .query_pairs()
            .find(|(k, _)| k == "path")
            .map(|(_, v)| v.into_owned())
            .unwrap_or_default();
        if target_path.is_empty() {
            return media_error_response(400, "missing path parameter");
        }
        if let Some(cloud) = state.active_cloud_workspace() {
            if let Err(err) = state.ensure_fresh_token().await {
                return media_error_response(401, &err.to_string());
            }
            let Ok(tok) = state.require_token_str() else {
                return media_error_response(401, "not authenticated");
            };
            let absolute = match cloud::absolute_cloud_path(&cloud.repo_dir, &target_path) {
                Ok(abs) => abs,
                Err(err) => return media_error_response(400, &err),
            };
            return match state
                .core
                .cloud_file_binary(&tok, &cloud.workspace_uri, &absolute)
                .await
            {
                Ok(bytes) => {
                    let mime = fsapi::file_mime(Path::new(&target_path));
                    http::Response::builder()
                        .status(200)
                        .header(http::header::CONTENT_TYPE, mime)
                        .header(http::header::CACHE_CONTROL, "no-store")
                        .header(http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                        .body(bytes)
                        .unwrap_or_else(|_| http::Response::new(Vec::new()))
                }
                Err(err) => media_error_response(404, &map_core_err(err).to_string()),
            };
        }

        let Ok(workspace) = state.require_workspace() else {
            return media_error_response(404, "no active workspace");
        };
        let resolved = match fs_util::resolve_existing_file(&workspace, &target_path) {
            Ok(p) => p,
            Err(err) => return media_error_response(404, &err.to_string()),
        };
        let Ok(meta) = tokio::fs::metadata(&resolved).await else {
            return media_error_response(404, "file not found");
        };
        if meta.len() > config::MAX_PREVIEW_IMAGE_BYTES {
            return media_error_response(413, "file too large to preview");
        }
        return match tokio::fs::read(&resolved).await {
            Ok(bytes) => {
                let mime = fsapi::file_mime(&resolved);
                http::Response::builder()
                    .status(200)
                    .header(http::header::CONTENT_TYPE, mime)
                    .header(http::header::CACHE_CONTROL, "no-store")
                    .header(http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                    .body(bytes)
                    .unwrap_or_else(|_| http::Response::new(Vec::new()))
            }
            Err(err) => media_error_response(500, &err.to_string()),
        };
    }

    media_error_response(404, "unknown media route")
}

pub fn run() {
    let app = tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("orch-media", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let uri = request.uri().to_string();
            tauri::async_runtime::spawn(async move {
                let resp = serve_orch_media(app, uri).await;
                responder.respond(resp);
            });
        })
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let app_handle = app.clone();
            tauri::async_runtime::spawn(async move {
                let mut handled = false;
                for arg in args {
                    if strip_prefix_ignore_ascii_case(&arg, "orch://").is_some() {
                        handled = true;
                        handle_deep_link_url(&app_handle, &arg).await;
                    }
                }
                if !handled {
                    focus_main_window(&app_handle);
                }
            });
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::VISIBLE
                        & !tauri_plugin_window_state::StateFlags::DECORATIONS,
                )
                .build(),
        )
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            sentry::add_breadcrumb(sentry::Breadcrumb {
                category: Some("lifecycle".to_string()),
                message: Some("app setup initialized".to_string()),
                level: sentry::Level::Info,
                ..Default::default()
            });
            warm_login_shell_path();
            let data_dir = app.path().data_dir()?.join("Orch");
            std::fs::create_dir_all(&data_dir)?;

            let app_state = AppState::new(&data_dir)?;
            app_state.set_app_handle(app.handle().clone());
            app.manage(app_state);

            AppState::spawn_background_loops(app.handle().clone());

            #[cfg(desktop)]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                #[cfg(any(target_os = "windows", target_os = "linux"))]
                {
                    let _ = app.deep_link().register_all();
                    let handle = app.handle().clone();
                    let args: Vec<String> = std::env::args().skip(1).collect();
                    tauri::async_runtime::spawn(async move {
                        for arg in args {
                            if strip_prefix_ignore_ascii_case(&arg, "orch://").is_some() {
                                handle_deep_link_url(&handle, &arg).await;
                            }
                        }
                    });
                }
                let handle = app.handle().clone();
                app.deep_link().on_open_url(move |event| {
                    let urls = event.urls();
                    let handle = handle.clone();
                    tauri::async_runtime::spawn(async move {
                        for url in urls {
                            handle_deep_link_url(&handle, url.as_str()).await;
                        }
                    });
                });
            }

            if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                platform::setup_native_window(&window);
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            browser::webview_navigate,
            browser::webview_history,
            browser::webview_close,
            fsapi::list_workspace_files,
            fsapi::list_workspace_dir,
            fsapi::read_text_file,
            fsapi::read_binary_file,
            ipc::get_auth_user,
            ipc::get_oauth_url,
            ipc::sign_out_auth,
            ipc::set_workspace,
            ipc::create_local_workspace,
            ipc::activate_cloud_project,
            ipc::list_cloud_projects,
            ipc::open_cloud_project,
            ipc::create_cloud_project,
            ipc::delete_cloud_project,
            ipc::delete_local_workspace,
            ipc::list_sessions_for_workspace,
            ipc::get_bootstrap,
            ipc::get_budget,
            ipc::reset_session,
            ipc::load_session,
            ipc::load_earlier_session,
            ipc::clear_session,
            ipc::get_user_pref,
            ipc::set_user_pref,
            ipc::start_chat,
            ipc::cancel_chat,
            ipc::stream_cloud_session,
            ipc::start_dictation,
            ipc::stop_dictation,
            ipc::terminal_open,
            ipc::terminal_write,
            ipc::terminal_resize,
            ipc::terminal_close,
            ipc::list_connectors,
            ipc::get_github_account,
            ipc::get_github_connect_url,
            ipc::disconnect_github_account,
            ipc::list_github_repos,
            ipc::get_connector_auth_url,
            ipc::disconnect_connector,
            ipc::report_error,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build the application");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            for (label, webview) in handle.webviews() {
                if label.starts_with("browser-") {
                    let _ = webview.close();
                }
            }
            handle.state::<AppState>().shutdown();
            if let Some(client) = sentry::Hub::current().client() {
                client.close(Some(std::time::Duration::from_secs(2)));
            }
        }
    });
}
