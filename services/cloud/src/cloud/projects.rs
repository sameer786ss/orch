use axum::extract::State;
use axum::{Extension, Json};
use futures::future::join_all;
pub use orch_protocol::models::{CloudProjectDto, CreateProjectRequest, OkResponse};

use crate::cloud::sessions::cancel_and_wait_run;
use crate::cloud::store::{workspace_doc_id, CloudWorkspaceRecord};
use crate::cloud::workspace;
use crate::shared::auth::VerifiedUser;
use crate::shared::config::CLOUD_SCRATCH_WORKSPACE;
use crate::shared::error::{ApiError, ApiResult};
use crate::shared::extract::{ApiJson, ApiPath};
use crate::state::ServerState;

fn to_dto(record: CloudWorkspaceRecord) -> CloudProjectDto {
    CloudProjectDto {
        id: record.doc_id,
        name: record.name,
        workspace: record.workspace_uri,
        repo_dir: record.repo_dir,
        repo_url: record.repo_url,
        updated_at: record.updated_at,
    }
}

pub fn map_workspaces(workspaces: Vec<CloudWorkspaceRecord>) -> Vec<CloudProjectDto> {
    workspaces
        .into_iter()
        .filter(|ws| ws.workspace_uri != CLOUD_SCRATCH_WORKSPACE)
        .map(to_dto)
        .collect()
}

pub async fn list_for_user(state: &ServerState, user_id: &str) -> ApiResult<Vec<CloudProjectDto>> {
    let workspaces = state.db.list_workspaces(user_id).await?;
    Ok(map_workspaces(workspaces))
}

#[utoipa::path(
    get,
    path = "/cloud/projects",
    responses((status = 200, body = [CloudProjectDto]))
)]
pub async fn list(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
) -> ApiResult<Json<Vec<CloudProjectDto>>> {
    Ok(Json(list_for_user(&state, &user.id).await?))
}

#[utoipa::path(
    post,
    path = "/cloud/projects",
    request_body = CreateProjectRequest,
    responses((status = 200, body = CloudProjectDto))
)]
pub async fn create(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiJson(request): ApiJson<CreateProjectRequest>,
) -> ApiResult<Json<CloudProjectDto>> {
    let ws = workspace::from_create(
        &request.name,
        request.path.as_deref(),
        request.repo_url.as_deref(),
    )?;
    let doc_id = workspace_doc_id(&user.id, &ws.uri);
    let record = state
        .db
        .save_workspace(
            &doc_id,
            &user.id,
            &ws.name,
            &ws.uri,
            &ws.repo_url,
            &ws.repo_dir,
            false,
        )
        .await
        .map_err(ApiError::internal)?;
    state.user_events.emit_projects_changed(&user.id);
    Ok(Json(to_dto(record)))
}

#[utoipa::path(
    delete,
    path = "/cloud/projects/{id}",
    params(("id" = String, Path, description = "Project ID")),
    responses((status = 200, body = OkResponse))
)]
pub async fn delete(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiPath(project_id): ApiPath<String>,
) -> ApiResult<Json<OkResponse>> {
    if project_id.is_empty() || !project_id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(ApiError::bad_request("Invalid project id"));
    }
    let record = state
        .db
        .get_workspace(&project_id)
        .await?
        .ok_or_else(|| ApiError::not_found("Project not found"))?;
    if record.user_id != user.id {
        return Err(ApiError::forbidden("Project does not belong to user"));
    }

    let session_ids = state
        .db
        .list_all_session_ids_for_workspace(&user.id, &record.workspace_uri)
        .await?;
    join_all(
        session_ids
            .iter()
            .map(|sid| cancel_and_wait_run(&state, sid)),
    )
    .await;

    state
        .sandbox_manager
        .destroy_workspace(&record.doc_id, &record.sandbox_id)
        .await?;
    state
        .db
        .delete_workspace_atomic(&record.doc_id, &user.id, &record.workspace_uri)
        .await?;
    state.file_index_cache.invalidate(&record.doc_id).await;
    state.user_events.emit_projects_changed(&user.id);
    Ok(Json(OkResponse { ok: true }))
}
