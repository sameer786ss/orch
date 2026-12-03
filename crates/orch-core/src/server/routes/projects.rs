use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::{Extension, Json};
use crate::wire::models::{CloudProjectDto, CreateProjectRequest, OkResponse};

use crate::server::backend::{OrchBackend, OrchUser};
use crate::server::error::OrchdResult;

#[utoipa::path(
    get,
    path = "/projects",
    responses((status = 200, body = [CloudProjectDto]))
)]
pub async fn list(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
) -> OrchdResult<Json<Vec<CloudProjectDto>>> {
    Ok(Json(backend.list_projects(&user).await?))
}

#[utoipa::path(
    post,
    path = "/projects",
    request_body = CreateProjectRequest,
    responses((status = 200, body = CloudProjectDto))
)]
pub async fn create(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Json(req): Json<CreateProjectRequest>,
) -> OrchdResult<Json<CloudProjectDto>> {
    Ok(Json(backend.create_project(&user, req).await?))
}

#[utoipa::path(
    delete,
    path = "/projects/{id}",
    params(("id" = String, Path, description = "Project ID")),
    responses((status = 200, body = OkResponse))
)]
pub async fn delete(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Path(project_id): Path<String>,
) -> OrchdResult<Json<OkResponse>> {
    backend.delete_project(&user, &project_id).await?;
    Ok(Json(OkResponse { ok: true }))
}

#[utoipa::path(
    post,
    path = "/projects/{id}/warm",
    params(("id" = String, Path, description = "Project ID")),
    responses((status = 202, body = OkResponse))
)]
pub async fn warm(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Path(project_id): Path<String>,
) -> OrchdResult<(StatusCode, Json<OkResponse>)> {
    backend.warm_project(&user, &project_id).await?;
    Ok((StatusCode::ACCEPTED, Json(OkResponse { ok: true })))
}
