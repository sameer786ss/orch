pub mod auth;
pub mod client_ipc;
pub mod config;
pub mod credentials;
pub mod dictation;
pub mod ipc;
pub mod platform;
pub mod state;
pub mod types;

use orch_engine::util::strip_prefix_ignore_ascii_case;
use orch_runtime_local::warm_login_shell_path;
use state::AppState;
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
    let url = reqwest::Url::parse(&format!("http://localhost/{trimmed}")).ok();
    let status = url.as_ref().and_then(|u| {
        u.query_pairs()
            .find(|(k, _)| k == "status")
            .map(|(_, v)| v.into_owned())
    });

    match route {
        "composio" => {
            let error = match status.as_deref() {
                Some("success") => None,
                Some("failed") => Some("The connector sign-in was not completed".to_string()),
                _ => Some("Invalid connector sign-in callback".to_string()),
            };
            if let Some(ref err) = error {
                sentry::capture_message(
                    &format!("connector callback error: {err}"),
                    sentry::Level::Warning,
                );
            }
            let _ = app.emit("connector-changed", serde_json::json!({ "error": error }));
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

    let Some(pkce) = state.consume_sign_in_window() else {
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

    match auth::handle_auth_callback(raw_url, &pkce).await {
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
    reqwest::Url::parse(raw_url).is_ok_and(|url| {
        url.scheme().eq_ignore_ascii_case("orch")
            && url
                .host_str()
                .is_some_and(|host| host.eq_ignore_ascii_case("auth-callback"))
            && (url.path().is_empty() || url.path() == "/")
    })
}

pub fn run() {
    let app = tauri::Builder::default()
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

            let app_state = tauri::async_runtime::block_on(AppState::new(&data_dir))
                .map_err(|e| Box::new(e) as Box<dyn std::error::Error>)?;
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
            ipc::get_local_orchd,
            ipc::get_auth_user,
            ipc::get_auth_token,
            ipc::get_oauth_url,
            ipc::sign_out_auth,
            ipc::resolve_local_dir,
            ipc::create_local_workspace,
            ipc::read_local_file_bytes,
            ipc::start_dictation,
            ipc::stop_dictation,
            ipc::report_error,
            client_ipc::orch_bootstrap,
            client_ipc::orch_budget,
            client_ipc::orch_connectors_list,
            client_ipc::orch_connector_connect,
            client_ipc::orch_connector_disconnect,
            client_ipc::orch_projects_list,
            client_ipc::orch_project_create,
            client_ipc::orch_project_delete,
            client_ipc::orch_sessions_list,
            client_ipc::orch_session_delete,
            client_ipc::orch_session_reset,
            client_ipc::orch_session_load,
            client_ipc::orch_session_load_earlier,
            client_ipc::orch_begin_optimistic_turn,
            client_ipc::orch_set_tail_error,
            client_ipc::orch_stop_session_stream,
            client_ipc::orch_chat_cancel,
            client_ipc::orch_chat_send,
            client_ipc::orch_chat_follow,
            client_ipc::orch_user_events_start,
            client_ipc::orch_user_events_stop,
            client_ipc::orch_files_list,
            client_ipc::orch_files_tree,
            client_ipc::orch_file_read_text,
            client_ipc::orch_file_read_binary,
            client_ipc::orch_blob_upload,
            client_ipc::orch_blob_download,
            client_ipc::orch_terminal_open,
            client_ipc::orch_terminal_write,
            client_ipc::orch_terminal_resize,
            client_ipc::orch_terminal_close,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build the application");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            handle.state::<AppState>().shutdown();
            if let Some(client) = sentry::Hub::current().client() {
                client.close(Some(std::time::Duration::from_secs(2)));
            }
        }
    });
}
