pub mod blobs;
pub mod chat;
pub mod events;
pub mod files;
pub mod projects;
pub mod sessions;
pub mod terminal;

use std::sync::Arc;

use axum::extract::DefaultBodyLimit;
use axum::routing::{delete, get, post};
use axum::Router;

use crate::backend::OrchBackend;

const LARGE_BODY_LIMIT: usize = 64 * 1024 * 1024;

pub fn public_routes(backend: Arc<dyn OrchBackend>) -> Router {
    Router::new()
        .route("/terminal", get(terminal::ws_handler))
        .with_state(backend)
}

pub fn protected_routes(backend: Arc<dyn OrchBackend>) -> Router {
    Router::new()
        .route("/events", get(events::stream_user_events))
        .route("/projects", get(projects::list).post(projects::create))
        .route("/projects/{id}", delete(projects::delete))
        .route("/sessions", get(sessions::list))
        .route("/sessions/{id}/history", get(sessions::history))
        .route("/sessions/{id}/stream", get(chat::stream_session))
        .route("/sessions/{id}", delete(sessions::delete))
        .route(
            "/blobs",
            post(blobs::upload).layer(DefaultBodyLimit::max(LARGE_BODY_LIMIT)),
        )
        .route("/blobs/{id}", get(blobs::download))
        .route("/files/{kind}", get(files::handle))
        .route("/terminal/ticket", post(terminal::issue_ticket))
        .route("/chat/cancel", post(chat::cancel))
        .route(
            "/chat/stream",
            post(chat::stream).layer(DefaultBodyLimit::max(LARGE_BODY_LIMIT)),
        )
        .with_state(backend)
}
