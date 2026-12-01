use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::response::Response;
use axum::{Extension, Json};
use orch_protocol::models::{CloudCancelRequest, CloudChatStreamRequest, OkResponse};
use serde::Deserialize;

use crate::backend::{OrchBackend, OrchUser};
use crate::error::{OrchdError, OrchdResult};
use crate::sse::sse_response_bytes;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamSessionQuery {
    after_seq: Option<i64>,
}

pub async fn stream(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Json(req): Json<CloudChatStreamRequest>,
) -> OrchdResult<Response> {
    if backend.is_draining() {
        return Err(OrchdError::unavailable("Server is restarting, please retry"));
    }
    let rx = backend.start_chat(&user, req).await?;
    Ok(sse_response_bytes(rx))
}

pub async fn stream_session(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Path(session_id): Path<String>,
    Query(query): Query<StreamSessionQuery>,
) -> OrchdResult<Response> {
    if backend.is_draining() {
        return Err(OrchdError::unavailable("Server is restarting, please reconnect"));
    }
    let after_seq = query.after_seq.unwrap_or(0).max(0);
    let rx = backend.stream_session(&user, &session_id, after_seq).await?;
    Ok(sse_response_bytes(rx))
}

pub async fn cancel(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Json(req): Json<CloudCancelRequest>,
) -> OrchdResult<Json<OkResponse>> {
    backend.cancel_chat(&user, &req.session_id).await?;
    Ok(Json(OkResponse { ok: true }))
}
