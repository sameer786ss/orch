use axum::body::Body;
use axum::extract::{Extension, Request};
use axum::http::HeaderMap;
use axum::middleware::{from_fn_with_state, Next};
use axum::response::Response;
use axum::routing::get;
use axum::Router;
pub use axum_firebase_middleware::{firebase_auth_middleware, FirebaseClaims, FirebaseConfig};
use tower::ServiceExt;

use crate::shared::error::{ApiError, ApiResult};
use crate::state::ServerState;

#[derive(Clone)]
pub struct VerifiedUser {
    pub id: String,
}

pub fn new_firebase_config(project_id: &str) -> FirebaseConfig {
    FirebaseConfig::new(project_id.to_string())
        .expect("valid Firebase project ID")
        .with_cache_duration(3600)
        .expect("valid Firebase cache duration")
}

pub async fn attach_user(
    Extension(claims): Extension<FirebaseClaims>,
    mut request: Request,
    next: Next,
) -> ApiResult<Response> {
    let uid = claims.user_id.trim().to_string();
    if uid.is_empty() {
        return Err(ApiError::unauthorized());
    }
    request
        .extensions_mut()
        .insert(orch_core::server::OrchUser { id: uid.clone() });
    request.extensions_mut().insert(VerifiedUser { id: uid });
    Ok(next.run(request).await)
}

pub async fn verify_headers(state: &ServerState, headers: &HeaderMap) -> ApiResult<VerifiedUser> {
    let mut builder = Request::builder().method("GET").uri("/");
    if let Some(auth) = headers.get(axum::http::header::AUTHORIZATION) {
        builder = builder.header(axum::http::header::AUTHORIZATION, auth.clone());
    }
    let req = builder
        .body(Body::empty())
        .map_err(|_| ApiError::unauthorized())?;
    let app = Router::new()
        .route(
            "/",
            get(|Extension(claims): Extension<FirebaseClaims>| async move { claims.user_id }),
        )
        .route_layer(from_fn_with_state(
            state.firebase.clone(),
            firebase_auth_middleware,
        ))
        .with_state(state.firebase.clone());
    let resp = app.oneshot(req).await.map_err(|_| ApiError::unauthorized())?;
    if !resp.status().is_success() {
        return Err(ApiError::unauthorized());
    }
    let bytes = axum::body::to_bytes(resp.into_body(), 4096)
        .await
        .map_err(|_| ApiError::unauthorized())?;
    let uid = String::from_utf8_lossy(&bytes).trim().to_string();
    if uid.is_empty() {
        return Err(ApiError::unauthorized());
    }
    Ok(VerifiedUser { id: uid })
}
