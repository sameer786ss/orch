#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn main() {
    use tracing_subscriber::prelude::*;
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_USE_SINGLE_WEB_PROCESS").is_none() {
        // SAFETY: Called on the main thread before spawning any background threads or runtime.
        unsafe {
            std::env::set_var("WEBKIT_USE_SINGLE_WEB_PROCESS", "1");
        }
    }
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();

    let _guard = sentry::init((
        orch_lib::config::sentry_dsn(),
        sentry::ClientOptions {
            release: sentry::release_name!(),
            environment: Some(if cfg!(debug_assertions) {
                std::borrow::Cow::Borrowed("development")
            } else {
                std::borrow::Cow::Borrowed("production")
            }),
            auto_session_tracking: true,
            attach_stacktrace: true,
            send_default_pii: false,
            traces_sample_rate: 0.2,
            in_app_include: vec!["orch", "orch_lib", "orch_core", "orch_local", "orch_client_core"],
            ..Default::default()
        },
    ));

    tracing_subscriber::registry()
        .with(tracing_subscriber::fmt::layer().with_ansi(cfg!(debug_assertions)))
        .with(sentry_tracing::layer())
        .init();

    orch_lib::run();
}
