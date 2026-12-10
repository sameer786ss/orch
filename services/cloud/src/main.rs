#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::{DefaultBodyLimit, MatchedPath, Request, State};
use axum::http::{header, HeaderName, Method, StatusCode, Uri};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use orch_cloud_lib::backend::CloudEnv;
use orch_cloud_lib::gateway;
use orch_cloud_lib::shared::config::{self, Config};
use orch_cloud_lib::shared::error::ApiError;
use orch_cloud_lib::shared::{auth, bootstrap, budget, openapi};
use orch_cloud_lib::state::ServerState;
use sentry::SentryFutureExt;
use tokio::signal::unix::{signal, SignalKind};
use tower_http::cors::CorsLayer;
use tower_http::trace::{DefaultMakeSpan, DefaultOnResponse, TraceLayer};
use tracing::Level;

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

fn span_status_for_http(status: u16) -> sentry::protocol::SpanStatus {
    match status {
        200..=299 => sentry::protocol::SpanStatus::Ok,
        401 => sentry::protocol::SpanStatus::Unauthenticated,
        403 => sentry::protocol::SpanStatus::PermissionDenied,
        404 => sentry::protocol::SpanStatus::NotFound,
        409 => sentry::protocol::SpanStatus::AlreadyExists,
        429 => sentry::protocol::SpanStatus::ResourceExhausted,
        400..=499 => sentry::protocol::SpanStatus::InvalidArgument,
        501 => sentry::protocol::SpanStatus::Unimplemented,
        503 => sentry::protocol::SpanStatus::Unavailable,
        504 => sentry::protocol::SpanStatus::DeadlineExceeded,
        500..=599 => sentry::protocol::SpanStatus::InternalError,
        _ => sentry::protocol::SpanStatus::UnknownError,
    }
}

async fn sentry_request_middleware(request: Request, next: Next) -> Response {
    let raw_path = request.uri().path();
    let hub = Arc::new(sentry::Hub::new_from_top(sentry::Hub::current()));
    if matches!(raw_path, "/healthz" | "/readyz") {
        return next.run(request).bind_hub(hub).await;
    }

    let method = request.method().as_str().to_string();
    let route = request
        .extensions()
        .get::<MatchedPath>()
        .map(|m| m.as_str().to_string())
        .unwrap_or_else(|| raw_path.to_string());
    let tx_name = format!("{method} {route}");

    let trace_headers: Vec<(String, String)> = request
        .headers()
        .iter()
        .filter_map(|(k, v)| {
            let name = k.as_str();
            if matches!(name, "sentry-trace" | "baggage") {
                v.to_str().ok().map(|val| (name.to_string(), val.to_string()))
            } else {
                None
            }
        })
        .collect();

    let tx_ctx = sentry::TransactionContext::continue_from_headers(
        &tx_name,
        "http.server",
        trace_headers.iter().map(|(k, v)| (k.as_str(), v.as_str())),
    );

    async move {
        let transaction = sentry::start_transaction(tx_ctx);
        sentry::configure_scope(|scope| {
            scope.set_span(Some(transaction.clone().into()));
            scope.set_tag("http.method", &method);
            scope.set_tag("http.route", &route);
            scope.set_tag("service", "orch-cloud");
        });
        let response = next.run(request).await;
        let status = response.status().as_u16();
        transaction.set_tag("http.status_code", status.to_string());
        transaction.set_status(span_status_for_http(status));
        transaction.finish();
        response
    }
    .bind_hub(hub)
    .await
}

async fn healthz() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "ok": true }))
}

async fn readyz(State(state): State<ServerState>) -> impl IntoResponse {
    if state.is_draining() {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({ "ok": false, "reason": "draining" })),
        );
    }
    if !state.db.is_ready() {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({ "ok": false, "reason": "database_unavailable" })),
        );
    }
    (StatusCode::OK, Json(serde_json::json!({ "ok": true })))
}

fn api_routes(state: &ServerState) -> Router {
    let cloud_backend: Arc<dyn orch_core::server::OrchBackend> = CloudEnv::new_service(state.clone());

    let public = Router::new()
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz))
        .route("/openapi.json", get(openapi::spec))
        .merge(gateway::public_routes())
        .with_state(state.clone())
        .nest("/cloud", orch_core::server::public_routes(cloud_backend.clone()));

    let unverified_auth = Router::new()
        .route(
            "/auth/abandon",
            axum::routing::post(gateway::auth_handoff::abandon_unverified),
        )
        .with_state(state.clone())
        .route_layer(middleware::from_fn_with_state(
            state.firebase.clone(),
            auth::firebase_auth_middleware,
        ));

    let protected = gateway::protected_routes()
        .route("/bootstrap", get(bootstrap::handle))
        .route("/budget", get(budget::handle))
        .with_state(state.clone())
        .nest("/cloud", orch_core::server::protected_routes(cloud_backend))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            auth::attach_user,
        ))
        .route_layer(middleware::from_fn_with_state(
            state.firebase.clone(),
            auth::firebase_auth_middleware,
        ));

    public.merge(unverified_auth).merge(protected)
}

async fn not_found(uri: Uri) -> ApiError {
    ApiError::not_found(format!("Not Found: {}", uri.path()))
}

async fn shutdown_signal(state: ServerState) {
    let mut terminate =
        signal(SignalKind::terminate()).expect("failed to install SIGTERM handler");
    tokio::select! {
        _ = terminate.recv() => {}
        result = tokio::signal::ctrl_c() => {
            result.expect("failed to listen for ctrl-c");
        }
    }
    tracing::info!("shutdown requested, draining connections and stopping active runs");
    state.begin_drain();
    state.supervisor.cancel_all();

    let deadline = Instant::now() + Duration::from_secs(config::SHUTDOWN_GRACE_SECS);
    let _ = tokio::time::timeout(
        Duration::from_secs(config::SHUTDOWN_GRACE_SECS / 2),
        state.supervisor.wait_all_finished(),
    )
    .await;

    let remaining = deadline.saturating_duration_since(Instant::now());
    if !remaining.is_zero() {
        let _ = tokio::time::timeout(remaining, state.sandbox_manager.pause_all_active()).await;
    }
}

fn main() {
    use tracing_subscriber::prelude::*;

    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();

    let _guard = sentry::init((
        env!("SENTRY_DSN"),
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
            in_app_include: vec!["orch_cloud_harness", "orch_cloud_lib", "orch_core"],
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
        .with(tracing_subscriber::fmt::layer().with_ansi(false))
        .with(sentry_layer)
        .init();

    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("failed to build Tokio runtime")
        .block_on(run_server());
}

async fn run_server() {
    let config = Config::from_env();
    let port = config.port;
    let state = ServerState::new(config).await;

    let app = api_routes(&state)
        .fallback(not_found)
        .layer(DefaultBodyLimit::max(config::DEFAULT_BODY_LIMIT_BYTES))
        .layer(
            TraceLayer::new_for_http()
                .make_span_with(DefaultMakeSpan::new().level(Level::INFO))
                .on_response(DefaultOnResponse::new().level(Level::INFO)),
        )
        .layer(middleware::from_fn(sentry_request_middleware))
        .layer(
            CorsLayer::new()
                .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
                .allow_headers([
                    header::AUTHORIZATION,
                    header::CONTENT_TYPE,
                    header::ACCEPT,
                    HeaderName::from_static("idempotency-key"),
                    HeaderName::from_static("last-event-id"),
                    HeaderName::from_static("sentry-trace"),
                    HeaderName::from_static("baggage"),
                ])
                .allow_origin([
                    header::HeaderValue::from_static("https://orch.live"),
                    header::HeaderValue::from_static("https://code.orch.live"),
                    header::HeaderValue::from_static("http://localhost:3000"),
                    header::HeaderValue::from_static("http://localhost:1420"),
                    header::HeaderValue::from_static("http://localhost:1421"),
                    header::HeaderValue::from_static("http://127.0.0.1:1420"),
                    header::HeaderValue::from_static("http://127.0.0.1:1421"),
                    header::HeaderValue::from_static("tauri://localhost"),
                    header::HeaderValue::from_static("http://tauri.localhost"),
                    header::HeaderValue::from_static("https://tauri.localhost"),
                ]),
        );

    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port))
        .await
        .expect("failed to bind TCP listener");
    tracing::info!("OrchCloud listening on port {port}");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal(state))
        .await
        .expect("server exited with error");
}
