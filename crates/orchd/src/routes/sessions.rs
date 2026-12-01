use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::{Extension, Json};
use orch_protocol::events::{SessionPageRequest, SessionPageResponse, SessionRecordPage};
use orch_protocol::models::OkResponse;
use serde::Deserialize;

use crate::backend::{OrchBackend, OrchUser};
use crate::error::OrchdResult;

#[derive(Deserialize)]
pub struct HistoryQuery {
    limit: Option<usize>,
    before: Option<i64>,
}

pub async fn list(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Query(query): Query<SessionPageRequest>,
) -> OrchdResult<Json<SessionPageResponse>> {
    Ok(Json(backend.list_sessions(&user, query).await?))
}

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

pub async fn delete(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Path(session_id): Path<String>,
) -> OrchdResult<Json<OkResponse>> {
    backend.delete_session(&user, &session_id).await?;
    Ok(Json(OkResponse { ok: true }))
}
