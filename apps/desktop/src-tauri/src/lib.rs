pub mod auth;
pub mod config;
pub mod credentials;
pub mod dictation;
pub mod ipc;
pub mod platform;
pub mod state;
pub mod types;

use orch_core::util::strip_prefix_ignore_ascii_case;
use orch_local::warm_login_shell_path;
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
                    "user": completed.profile,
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
    } else if let Ok(url) = reqwest::Url::parse(raw_url) {
        if url.scheme().eq_ignore_ascii_case("orch") {
            let target = url.host_str().unwrap_or("").to_ascii_lowercase();
            let session = url
                .query_pairs()
                .find(|(k, _)| k == "session")
                .map(|(_, v)| v.into_owned())
                .filter(|v| !v.is_empty());
            if matches!(target.as_str(), "chat" | "integrations" | "open") {
                let view = if target == "integrations" {
                    "integrations"
                } else {
                    "chat"
                };
                let _ = app.emit(
                    "orch-navigate",
                    serde_json::json!({
                        "view": view,
                        "sessionId": session,
                    }),
                );
            }
        }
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

pub fn specta_builder() -> tauri_specta::Builder<tauri::Wry> {
    tauri_specta::Builder::<tauri::Wry>::new().commands(tauri_specta::collect_commands![
        ipc::get_auth_user,
        ipc::get_auth_token,
        ipc::get_oauth_url,
        ipc::sign_out_auth,
        ipc::resolve_local_dir,
        ipc::create_local_workspace,
        ipc::read_local_file_bytes,
        ipc::stop_dictation,
        ipc::report_error,
        ipc::check_macos_update,
        ipc::orch_stream_stop,
        ipc::orch_terminal_write,
        ipc::orch_terminal_resize,
        ipc::orch_terminal_close,
    ])
}

pub fn export_bindings_to(path: &std::path::Path) {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).expect("create bindings parent directory");
    }
    specta_builder()
        .export(specta_typescript::Typescript::default(), path)
        .expect("failed to export tauri-specta bindings");
}

pub fn run() {
    let specta_builder = specta_builder();

    #[cfg(debug_assertions)]
    export_bindings_to(std::path::Path::new(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../ui/src/lib/bindings.ts"
    )));

    let specta_handler = specta_builder.invoke_handler();
    let raw_handler = {
        fn constrain<F: Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static>(f: F) -> F {
            f
        }
        constrain(tauri::generate_handler![
            ipc::orch_fetch,
            ipc::orch_stream,
            ipc::start_dictation,
            ipc::orch_terminal_open,
        ])
    };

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

            #[cfg(desktop)]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                #[cfg(target_os = "windows")]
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
        .invoke_handler(move |invoke| {
            let is_raw = matches!(
                invoke.message.command(),
                "orch_fetch" | "orch_stream" | "start_dictation" | "orch_terminal_open"
            );
            if is_raw {
                (raw_handler)(invoke)
            } else {
                (specta_handler)(invoke)
            }
        })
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
