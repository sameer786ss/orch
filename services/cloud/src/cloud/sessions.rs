use std::time::Duration;

use axum::extract::State;
use axum::{Extension, Json};
use orch_protocol::events::UserEvent;
use orch_protocol::models::OkResponse;
use orchharness::backend::SessionStore;
use orchharness::persistence::{SessionRecordPage, SessionSummary};
use serde::Deserialize;

use crate::cloud::owned_session;
use crate::cloud::store::CloudSessionStore;
use crate::cloud::workspace;
use crate::shared::auth::VerifiedUser;
use crate::shared::config::{self, CLOUD_WORKSPACE_PREFIX};
use crate::shared::error::{ApiError, ApiResult};
use crate::shared::extract::{ApiPath, ApiQuery};
use crate::state::ServerState;

#[derive(Deserialize)]
pub struct ListQuery {
    workspace: Option<String>,
}

#[derive(Deserialize)]
pub struct HistoryQuery {
    limit: Option<usize>,
    before: Option<i64>,
}

#[utoipa::path(
    get,
    path = "/cloud/sessions",
    params(("workspace" = Option<String>, Query, description = "Workspace URI filter")),
    responses((status = 200, body = [SessionSummary]))
)]
pub async fn list(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiQuery(query): ApiQuery<ListQuery>,
) -> ApiResult<Json<Vec<SessionSummary>>> {
    let canonical = match query.workspace.as_deref().filter(|value| !value.is_empty()) {
        Some(value) if value.starts_with(CLOUD_WORKSPACE_PREFIX) => {
            Some(workspace::normalize(value)?.uri)
        }
        Some(value) => Some(value.to_string()),
        None => None,
    };
    let sessions = state
        .db
        .list_sessions(&user.id, canonical.as_deref())
        .await?;
    Ok(Json(sessions))
}

#[utoipa::path(
    get,
    path = "/cloud/sessions/{id}/history",
    params(
        ("id" = String, Path, description = "Session ID"),
        ("limit" = Option<usize>, Query, description = "Page size"),
        ("before" = Option<i64>, Query, description = "Fetch records with seq < before")
    ),
    responses((status = 200, body = SessionRecordPage))
)]
pub async fn history(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiPath(session_id): ApiPath<String>,
    ApiQuery(query): ApiQuery<HistoryQuery>,
) -> ApiResult<Json<SessionRecordPage>> {
    let limit = query
        .limit
        .unwrap_or(config::DEFAULT_HISTORY_LIMIT)
        .clamp(1, config::MAX_HISTORY_LIMIT);
    let store = CloudSessionStore::new(
        state.db.clone(),
        state.storage.for_session(&session_id),
    );
    let (record, page) = tokio::try_join!(
        owned_session(&state, &session_id, &user),
        async {
            store
                .get_history(&session_id, limit, query.before)
                .await
                .map_err(|e| ApiError::internal(e.to_string()))
        }
    )?;
    if record.is_none() {
        return Ok(Json(SessionRecordPage {
            records: Vec::new(),
            has_more: false,
            earliest_seq: None,
        }));
    }
    Ok(Json(page))
}

pub async fn purge_session(state: &ServerState, session_id: &str) -> ApiResult<()> {
    if let Some((_, run)) = state.active_runs.remove(session_id) {
        run.cancel.cancel();
        let wait = Duration::from_secs(config::RUN_CANCEL_WAIT_SECS);
        if tokio::time::timeout(wait, run.wait_finished()).await.is_err() {
            tracing::warn!(session = %session_id, "run did not stop before session deletion");
        }
    }

    state
        .storage
        .for_session(session_id)
        .delete_prefix()
        .await
        .map_err(ApiError::internal)?;
    state
        .db
        .delete_session_and_entries(session_id)
        .await?;
    Ok(())
}

#[utoipa::path(
    delete,
    path = "/cloud/sessions/{id}",
    params(("id" = String, Path, description = "Session ID")),
    responses((status = 200, body = OkResponse))
)]
pub async fn delete(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiPath(session_id): ApiPath<String>,
) -> ApiResult<Json<OkResponse>> {
    let record = owned_session(&state, &session_id, &user).await?;
    if let Some((_, run)) = state.active_runs.remove(&session_id) {
        run.cancel.cancel();
    }
    if let Some(rec) = record {
        state
            .db
            .delete_session_and_entries(&session_id)
            .await?;
        state.user_events.emit(
            &user.id,
            UserEvent::SessionDeleted {
                session_id: session_id.clone(),
                workspace: rec.workspace_path,
            },
        );
        let storage = state.storage.for_session(session_id.clone());
        tokio::spawn(async move {
            if let Err(error) = storage.delete_prefix().await {
                tracing::warn!(session = %session_id, %error, "background R2 session cleanup failed");
            }
        });
    }
    Ok(Json(OkResponse { ok: true }))
}
