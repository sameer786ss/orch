pub mod auth_handoff;
pub mod composio;
pub mod openai;
pub mod tavily;
pub mod transcribe;
pub mod utility;

use axum::extract::DefaultBodyLimit;
use axum::routing::{delete, get, post};
use axum::Router;

use crate::shared::config;
use crate::state::ServerState;

pub fn public_routes() -> Router<ServerState> {
    Router::new()
        .route("/models", get(openai::list_models))
        .route("/auth/exchange", post(auth_handoff::exchange_handoff))
        .route("/auth/refresh", post(auth_handoff::refresh_token))
        .route("/transcribe/stream", get(transcribe::stream_ws))
}

pub fn protected_routes() -> Router<ServerState> {
    Router::new()
        .route("/auth/handoff", post(auth_handoff::create_handoff))
        .route("/auth/me", get(auth_handoff::get_me))
        .route(
            "/openai/{*path}",
            post(openai::generate).layer(DefaultBodyLimit::max(config::LARGE_BODY_LIMIT_BYTES)),
        )
        .route("/tools/search", post(tavily::search))
        .route("/tools/connector", post(composio::tool_execute))
        .route("/transcribe/ticket", post(transcribe::issue_ticket))
        .route(
            "/utility/{*path}",
            post(utility::handle_proxy).layer(DefaultBodyLimit::max(config::LARGE_BODY_LIMIT_BYTES)),
        )
        .route("/composio/catalog", get(composio::catalog))
        .route("/composio/accounts", get(composio::accounts))
        .route("/composio/accounts/{id}", delete(composio::disconnect))
        .route("/composio/connect", post(composio::connect))
}
