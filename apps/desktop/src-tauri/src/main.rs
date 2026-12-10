#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Arc;
use tracing::Level;

#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn is_sensitive_key(key: &str) -> bool {
    let lower = key.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "authorization"
            | "cookie"
            | "set-cookie"
            | "x-api-key"
            | "x-access-token"
            | "id_token"
            | "idtoken"
            | "refresh_token"
            | "refreshtoken"
            | "access_token"
            | "accesstoken"
            | "client_secret"
            | "password"
            | "secret"
            | "token"
            | "ticket"
            | "key"
    ) || lower.ends_with("_key")
        || lower.ends_with("_token")
        || lower.ends_with("_secret")
}

fn scrub_query_string(query: &str) -> String {
    query
        .split('&')
        .map(|pair| {
            if let Some((k, _)) = pair.split_once('=') {
                if is_sensitive_key(k) {
                    return format!("{k}=[REDACTED]");
                }
            }
            pair.to_string()
        })
        .collect::<Vec<_>>()
        .join("&")
}

fn scrub_sensitive_text(input: &str) -> String {
    let mut out = input.to_string();
    for prefix in ["Bearer ", "bearer "] {
        while let Some(start) = out.find(prefix) {
            let token_start = start + prefix.len();
            let token_end = out[token_start..]
                .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ',' | ';' | ')'))
                .map(|offset| token_start + offset)
                .unwrap_or(out.len());
            if token_end > token_start && &out[token_start..token_end] != "[REDACTED]" {
                out.replace_range(token_start..token_end, "[REDACTED]");
            } else {
                break;
            }
        }
    }
    out
}

fn scrub_sentry_event(
    mut event: sentry::protocol::Event<'static>,
) -> Option<sentry::protocol::Event<'static>> {
    if let Some(ref mut msg) = event.message {
        *msg = scrub_sensitive_text(msg);
    }
    for exc in &mut event.exception.values {
        if let Some(ref mut val) = exc.value {
            *val = scrub_sensitive_text(val);
        }
    }
    if let Some(ref mut req) = event.request {
        req.cookies = None;
        for (k, v) in req.headers.iter_mut() {
            if is_sensitive_key(k) {
                *v = "[REDACTED]".to_string();
            } else {
                *v = scrub_sensitive_text(v);
            }
        }
        if let Some(ref mut q) = req.query_string {
            *q = scrub_query_string(q);
        }
        if let Some(ref mut data) = req.data {
            *data = scrub_sensitive_text(data);
        }
    }
    Some(event)
}

fn scrub_sentry_breadcrumb(mut breadcrumb: sentry::Breadcrumb) -> Option<sentry::Breadcrumb> {
    if let Some(ref mut msg) = breadcrumb.message {
        *msg = scrub_sensitive_text(msg);
    }
    for (k, v) in breadcrumb.data.iter_mut() {
        if is_sensitive_key(k) {
            *v = serde_json::Value::String("[REDACTED]".to_string());
        } else if let serde_json::Value::String(s) = v {
            *s = scrub_sensitive_text(s);
        }
    }
    Some(breadcrumb)
}

fn main() {
    use tracing_subscriber::prelude::*;
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_USE_SINGLE_WEB_PROCESS").is_none() {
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
            max_breadcrumbs: 100,
            traces_sample_rate: if cfg!(debug_assertions) { 1.0 } else { 0.5 },
            in_app_include: vec!["orch", "orch_lib", "orch_core", "orch_local", "orch_client_core"],
            before_send: Some(Arc::new(scrub_sentry_event)),
            before_breadcrumb: Some(Arc::new(scrub_sentry_breadcrumb)),
            ..Default::default()
        },
    ));

    let sentry_layer = sentry_tracing::layer()
        .event_filter(|md| match *md.level() {
            Level::ERROR => sentry_tracing::EventFilter::Event,
            Level::WARN | Level::INFO => sentry_tracing::EventFilter::Breadcrumb,
            _ => sentry_tracing::EventFilter::Ignore,
        })
        .span_filter(|md| matches!(*md.level(), Level::ERROR | Level::WARN | Level::INFO));

    tracing_subscriber::registry()
        .with(tracing_subscriber::fmt::layer().with_ansi(cfg!(debug_assertions)))
        .with(sentry_layer)
        .init();

    orch_lib::run();
}
