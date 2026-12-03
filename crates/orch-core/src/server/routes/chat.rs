use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::{header::HeaderName, HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::IntoResponse;
use axum::{Extension, Json};
use futures::StreamExt;
use crate::config as hconfig;
use crate::wire::models::{OkResponse, StartTurnRequest, StartTurnResponse};
use serde::Deserialize;
use tokio_stream::wrappers::ReceiverStream;

use crate::server::backend::{OrchBackend, OrchUser};
use crate::server::error::{OrchdError, OrchdResult};

#[derive(Deserialize, utoipa::IntoParams)]
#[serde(rename_all = "camelCase")]
pub struct StreamSessionQuery {
    after_seq: Option<i64>,
}

#[utoipa::path(
    post,
    path = "/sessions/{id}/turns",
    params(("id" = String, Path, description = "Session ID")),
    request_body = StartTurnRequest,
    responses((status = 202, body = StartTurnResponse))
)]
pub async fn start_turn(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
    Json(req): Json<StartTurnRequest>,
) -> OrchdResult<(StatusCode, Json<StartTurnResponse>)> {
    if backend.is_draining() {
        return Err(OrchdError::unavailable("Server is restarting, please retry"));
    }
    let idempotency_key = headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let ack = backend
        .start_turn(&user, &session_id, idempotency_key, req)
        .await?;
    Ok((StatusCode::ACCEPTED, Json(ack)))
}

#[utoipa::path(
    get,
    path = "/sessions/{id}/stream",
    params(
        ("id" = String, Path, description = "Session ID"),
        StreamSessionQuery
    ),
    responses((status = 200, description = "Resumable SSE session stream", content_type = "text/event-stream"))
)]
pub async fn stream_session(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
    Query(query): Query<StreamSessionQuery>,
) -> OrchdResult<impl IntoResponse> {
    if backend.is_draining() {
        return Err(OrchdError::unavailable("Server is restarting, please reconnect"));
    }
    let header_seq = headers
        .get("last-event-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<i64>().ok());
    let after_seq = header_seq.or(query.after_seq).unwrap_or(0).max(0);
    let rx = backend.stream_session(&user, &session_id, after_seq).await?;

    let stream = ReceiverStream::new(rx).map(|ev| {
        let mut builder = Event::default().event(ev.event_name());
        if let Some(seq) = ev.seq() {
            builder = builder.id(seq.to_string());
        }
        let event = builder
            .json_data(&ev)
            .unwrap_or_else(|_| Event::default().event("done").data(r#"{"type":"done","lastSeq":0,"running":false}"#));
        Ok::<_, Infallible>(event)
    });

    let sse = Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(hconfig::STREAM_KEEPALIVE_SECS))
            .text("heartbeat"),
    );
    Ok(([(HeaderName::from_static("x-accel-buffering"), "no")], sse))
}

#[utoipa::path(
    post,
    path = "/sessions/{id}/cancel",
    params(("id" = String, Path, description = "Session ID")),
    responses((status = 200, body = OkResponse))
)]
pub async fn cancel(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Path(session_id): Path<String>,
) -> OrchdResult<Json<OkResponse>> {
    backend.cancel_chat(&user, &session_id).await?;
    Ok(Json(OkResponse { ok: true }))
}
