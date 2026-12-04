#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::{DefaultBodyLimit, State};
use axum::http::{header, HeaderName, Method, StatusCode, Uri};
use axum::middleware;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use orch_cloud_lib::backend::CloudEnv;
use orch_cloud_lib::gateway;
use orch_cloud_lib::shared::config::{self, Config};
use orch_cloud_lib::shared::error::ApiError;
use orch_cloud_lib::shared::{auth, bootstrap, budget, openapi};
use orch_cloud_lib::state::ServerState;
use tokio::signal::unix::{signal, SignalKind};
use tower_http::cors::CorsLayer;
use tower_http::trace::{DefaultMakeSpan, DefaultOnResponse, TraceLayer};
use tracing::Level;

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
    match state.db.health_check().await {
        Ok(()) => (StatusCode::OK, Json(serde_json::json!({ "ok": true }))),
        Err(error) => {
            tracing::warn!(%error, "readiness database check failed");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({ "ok": false, "reason": "database_unavailable" })),
            )
        }
    }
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

    let protected = gateway::protected_routes()
        .route("/bootstrap", get(bootstrap::handle))
        .route("/budget", get(budget::handle))
        .with_state(state.clone())
        .nest("/cloud", orch_core::server::protected_routes(cloud_backend))
        .route_layer(middleware::from_fn(auth::attach_user))
        .route_layer(middleware::from_fn_with_state(
            state.firebase.clone(),
            auth::firebase_auth_middleware,
        ));

    public.merge(protected)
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

#[tokio::main]
async fn main() {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    tracing_subscriber::fmt().with_ansi(false).init();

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
        .layer(
            CorsLayer::new()
                .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
                .allow_headers([
                    header::AUTHORIZATION,
                    header::CONTENT_TYPE,
                    header::ACCEPT,
                    HeaderName::from_static("idempotency-key"),
                    HeaderName::from_static("last-event-id"),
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
