use std::sync::Arc;

use axum::extract::{Path, State};
use axum::{Extension, Json};
use orch_protocol::models::{CloudProjectDto, CreateProjectRequest, OkResponse};

use crate::backend::{OrchBackend, OrchUser};
use crate::error::OrchdResult;

pub async fn list(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
) -> OrchdResult<Json<Vec<CloudProjectDto>>> {
    Ok(Json(backend.list_projects(&user).await?))
}

pub async fn create(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Json(req): Json<CreateProjectRequest>,
) -> OrchdResult<Json<CloudProjectDto>> {
    Ok(Json(backend.create_project(&user, req).await?))
}

pub async fn delete(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Path(project_id): Path<String>,
) -> OrchdResult<Json<OkResponse>> {
    backend.delete_project(&user, &project_id).await?;
    Ok(Json(OkResponse { ok: true }))
}
