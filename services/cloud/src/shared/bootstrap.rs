use axum::extract::State;
use axum::{Extension, Json};
use orch_engine::config as harness_config;
use orch_engine::media::RASTER_EXTENSIONS;
use orch_engine::models::vertex_models_dto;
use orch_protocol::models::{BootstrapResponse, ClientLimits, CloudProjectDto};

use crate::shared::auth::VerifiedUser;
use crate::shared::error::ApiResult;
use crate::state::ServerState;

pub fn client_limits() -> ClientLimits {
    ClientLimits {
        max_attachment_total_bytes: harness_config::CLOUD_MAX_ATTACHMENT_TOTAL_BYTES as u64,
        max_attachment_file_bytes: harness_config::MAX_ATTACHMENT_SOURCE_BYTES,
        image_extensions: RASTER_EXTENSIONS.iter().map(|s| (*s).to_string()).collect(),
        document_extensions: vec!["pdf".to_string()],
    }
}

#[utoipa::path(
    get,
    path = "/bootstrap",
    responses((status = 200, body = BootstrapResponse))
)]
pub async fn handle(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
) -> ApiResult<Json<BootstrapResponse>> {
    let (budget, workspaces) = tokio::try_join!(state.budget(&user.id), async {
        state.db.list_workspaces(&user.id).await.map_err(Into::into)
    })?;
    let projects: Vec<CloudProjectDto> = workspaces
        .into_iter()
        .filter(|ws| !ws.workspace_uri.eq_ignore_ascii_case(harness_config::CLOUD_SCRATCH_WORKSPACE))
        .map(CloudProjectDto::from)
        .collect();
    Ok(Json(BootstrapResponse {
        models: vertex_models_dto(),
        limits: client_limits(),
        budget,
        projects,
    }))
}
