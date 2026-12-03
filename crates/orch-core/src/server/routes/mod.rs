pub mod blobs;
pub mod chat;
pub mod events;
pub mod files;
pub mod projects;
pub mod sessions;
pub mod terminal;

use std::sync::Arc;

use axum::extract::DefaultBodyLimit;
use axum::routing::get;
use axum::Router;
use utoipa::OpenApi;
use utoipa_axum::{router::OpenApiRouter, routes};

use crate::server::backend::OrchBackend;

const LARGE_BODY_LIMIT: usize = 64 * 1024 * 1024;

#[derive(OpenApi)]
#[openapi()]
struct OrchdBaseDoc;

pub fn openapi_doc() -> utoipa::openapi::OpenApi {
    let (_router, api) = OpenApiRouter::with_openapi(OrchdBaseDoc::openapi())
        .routes(routes!(events::stream_user_events))
        .routes(routes!(projects::list, projects::create))
        .routes(routes!(projects::delete))
        .routes(routes!(projects::warm))
        .routes(routes!(sessions::list))
        .routes(routes!(sessions::history))
        .routes(routes!(sessions::delete))
        .routes(routes!(chat::start_turn))
        .routes(routes!(chat::stream_session))
        .routes(routes!(chat::cancel))
        .routes(routes!(blobs::upload))
        .routes(routes!(blobs::download))
        .routes(routes!(files::list))
        .routes(routes!(files::tree))
        .routes(routes!(files::text))
        .routes(routes!(files::binary))
        .routes(routes!(terminal::issue_ticket))
        .split_for_parts();
    api
}

pub fn public_openapi_routes(backend: Arc<dyn OrchBackend>) -> OpenApiRouter {
    OpenApiRouter::new()
        .route("/terminal", get(terminal::ws_handler))
        .with_state(backend)
}

pub fn protected_openapi_routes(backend: Arc<dyn OrchBackend>) -> OpenApiRouter {
    let upload_router = OpenApiRouter::new()
        .routes(routes!(blobs::upload))
        .layer(DefaultBodyLimit::max(LARGE_BODY_LIMIT));

    OpenApiRouter::new()
        .routes(routes!(events::stream_user_events))
        .routes(routes!(projects::list, projects::create))
        .routes(routes!(projects::delete))
        .routes(routes!(projects::warm))
        .routes(routes!(sessions::list))
        .routes(routes!(sessions::history))
        .routes(routes!(sessions::delete))
        .routes(routes!(chat::start_turn))
        .routes(routes!(chat::stream_session))
        .routes(routes!(chat::cancel))
        .merge(upload_router)
        .routes(routes!(blobs::download))
        .routes(routes!(files::list))
        .routes(routes!(files::tree))
        .routes(routes!(files::text))
        .routes(routes!(files::binary))
        .routes(routes!(terminal::issue_ticket))
        .with_state(backend)
}

pub fn local_routes(backend: Arc<dyn OrchBackend>) -> Router {
    let upload_router = OpenApiRouter::new()
        .routes(routes!(blobs::upload))
        .layer(DefaultBodyLimit::max(LARGE_BODY_LIMIT));

    OpenApiRouter::new()
        .routes(routes!(events::stream_user_events))
        .routes(routes!(projects::list, projects::create))
        .routes(routes!(projects::delete))
        .routes(routes!(projects::warm))
        .routes(routes!(sessions::list))
        .routes(routes!(sessions::history))
        .routes(routes!(sessions::delete))
        .routes(routes!(chat::start_turn))
        .routes(routes!(chat::stream_session))
        .routes(routes!(chat::cancel))
        .merge(upload_router)
        .routes(routes!(blobs::download))
        .routes(routes!(files::list))
        .routes(routes!(files::tree))
        .routes(routes!(files::text))
        .routes(routes!(files::binary))
        .with_state(backend)
        .split_for_parts()
        .0
}

pub fn public_routes(backend: Arc<dyn OrchBackend>) -> Router {
    public_openapi_routes(backend).split_for_parts().0
}

pub fn protected_routes(backend: Arc<dyn OrchBackend>) -> Router {
    protected_openapi_routes(backend).split_for_parts().0
}
