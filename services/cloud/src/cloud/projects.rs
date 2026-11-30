use axum::extract::State;
use axum::{Extension, Json};
use futures::future::join_all;
pub use orch_protocol::models::{
    CloudProjectDto, CreateProjectRequest, OkResponse, OpenProjectRequest,
};

use crate::cloud::github;
use crate::cloud::sessions::cancel_and_wait_run;
use crate::cloud::store::{workspace_doc_id, CloudWorkspaceRecord, GithubAccountRecord};
use crate::cloud::workspace;
use crate::shared::auth::VerifiedUser;
use crate::shared::error::{ApiError, ApiResult};
use crate::shared::extract::{ApiJson, ApiPath};
use crate::state::ServerState;

fn to_dto(record: CloudWorkspaceRecord, account: Option<&GithubAccountRecord>) -> CloudProjectDto {
    CloudProjectDto {
        id: record.doc_id,
        name: record.name,
        workspace: record.workspace_uri,
        repo_url: record.repo_url,
        repo_dir: record.repo_dir,
        account_login: account.map(|a| a.login.clone()).unwrap_or_default(),
        is_private: record.is_private,
        account_connected: account.is_some(),
        updated_at: record.updated_at,
    }
}

pub fn map_workspaces(
    workspaces: Vec<CloudWorkspaceRecord>,
    account: Option<&GithubAccountRecord>,
) -> Vec<CloudProjectDto> {
    workspaces
        .into_iter()
        .map(|ws| to_dto(ws, account))
        .collect()
}

async fn save_project(
    state: &ServerState,
    user_id: &str,
    ws: &workspace::CloudWorkspace,
    account: &github::DecryptedGithubAccount,
    is_private: bool,
) -> ApiResult<CloudProjectDto> {
    let doc_id = workspace_doc_id(user_id, &ws.uri);
    let record = state
        .db
        .save_workspace(
            &doc_id,
            user_id,
            &ws.full_name,
            &ws.uri,
            &ws.repo_url,
            &ws.repo_dir,
            is_private,
        )
        .await
        .map_err(ApiError::internal)?;
    Ok(to_dto(record, Some(&account.record)))
}

pub async fn list_for_user(state: &ServerState, user_id: &str) -> ApiResult<Vec<CloudProjectDto>> {
    let (workspaces, account) = tokio::try_join!(
        state.db.list_workspaces(user_id),
        state.db.get_github_account(user_id),
    )?;
    Ok(map_workspaces(workspaces, account.as_ref()))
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
    request_body = OpenProjectRequest,
    responses((status = 200, body = CloudProjectDto))
)]
pub async fn open(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiJson(request): ApiJson<OpenProjectRequest>,
) -> ApiResult<Json<CloudProjectDto>> {
    let requested = workspace::normalize(&request.repo_url)?;
    let (account, verified) =
        github::verify_repo(&state, &user.id, &requested.owner, &requested.repo).await?;
    let canonical = workspace::normalize(&verified.full_name)?;
    let dto = save_project(&state, &user.id, &canonical, &account, verified.private).await?;
    state.user_events.emit_projects_changed(&user.id);
    Ok(Json(dto))
}

#[utoipa::path(
    post,
    path = "/cloud/projects/create",
    request_body = CreateProjectRequest,
    responses((status = 200, body = CloudProjectDto))
)]
pub async fn create(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiJson(request): ApiJson<CreateProjectRequest>,
) -> ApiResult<Json<CloudProjectDto>> {
    let (account, verified) = github::create_repo(
        &state,
        &user.id,
        &request.name,
        request.description.as_deref(),
        request.private,
    )
    .await?;
    let canonical = workspace::normalize(&verified.full_name)?;
    let dto = save_project(&state, &user.id, &canonical, &account, verified.private).await?;
    state.user_events.emit_projects_changed(&user.id);
    Ok(Json(dto))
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
