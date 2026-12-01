use std::sync::Arc;

use axum::extract::Request;
use axum::http::{header, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::Router;
use tokio_util::sync::CancellationToken;
use tower_http::cors::{Any, CorsLayer};

use crate::backend::{OrchBackend, OrchUser};
use crate::error::OrchdError;
use crate::routes;

#[derive(Clone)]
pub struct LocalServerHandle {
    pub base_url: String,
    pub token: String,
    pub shutdown: CancellationToken,
}

async fn local_auth(
    axum::extract::State(expected): axum::extract::State<Arc<String>>,
    mut req: Request,
    next: Next,
) -> Response {
    let authorized = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .is_some_and(|tok| tok == expected.as_str());
    if !authorized {
        return OrchdError::unauthorized().into_response();
    }
    req.extensions_mut().insert(OrchUser {
        id: "local".to_string(),
    });
    next.run(req).await
}

pub async fn serve_local(backend: Arc<dyn OrchBackend>) -> std::io::Result<LocalServerHandle> {
    let token = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
    let expected = Arc::new(token.clone());
    let shutdown = backend.shutdown();

    let protected = routes::protected_routes(backend.clone()).route_layer(
        middleware::from_fn_with_state(expected, local_auth),
    );
    let app: Router = routes::public_routes(backend)
        .merge(protected)
        .fallback(|| async { StatusCode::NOT_FOUND })
        .layer(
            CorsLayer::new()
                .allow_origin(Any)
                .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
                .allow_headers(Any),
        );

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    let addr = listener.local_addr()?;
    let base_url = format!("http://127.0.0.1:{}", addr.port());
    let shutdown_wait = shutdown.clone();

    tokio::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                shutdown_wait.cancelled().await;
            })
            .await;
    });

    Ok(LocalServerHandle {
        base_url,
        token,
        shutdown,
    })
}
