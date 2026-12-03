use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::{Extension, Json};
use crate::wire::events::{SessionPageRequest, SessionPageResponse, SessionRecordPage};
use crate::wire::models::OkResponse;
use serde::Deserialize;

use crate::server::backend::{OrchBackend, OrchUser};
use crate::server::error::OrchdResult;

#[derive(Deserialize, utoipa::IntoParams)]
pub struct HistoryQuery {
    limit: Option<usize>,
    before: Option<i64>,
}

#[utoipa::path(
    get,
    path = "/sessions",
    params(SessionPageRequest),
    responses((status = 200, body = SessionPageResponse))
)]
pub async fn list(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Query(query): Query<SessionPageRequest>,
) -> OrchdResult<Json<SessionPageResponse>> {
    Ok(Json(backend.list_sessions(&user, query).await?))
}

#[utoipa::path(
    get,
    path = "/sessions/{id}/history",
    params(
        ("id" = String, Path, description = "Session ID"),
        HistoryQuery
    ),
    responses((status = 200, body = SessionRecordPage))
)]
pub async fn history(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Path(session_id): Path<String>,
    Query(query): Query<HistoryQuery>,
) -> OrchdResult<Json<SessionRecordPage>> {
    let limit = query.limit.unwrap_or(200).clamp(1, 1000);
    Ok(Json(
        backend
            .session_history(&user, &session_id, limit, query.before)
            .await?,
    ))
}

#[utoipa::path(
    delete,
    path = "/sessions/{id}",
    params(("id" = String, Path, description = "Session ID")),
    responses((status = 200, body = OkResponse))
)]
pub async fn delete(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Path(session_id): Path<String>,
) -> OrchdResult<Json<OkResponse>> {
    backend.delete_session(&user, &session_id).await?;
    Ok(Json(OkResponse { ok: true }))
}
