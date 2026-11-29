use axum::extract::State;
use axum::{Extension, Json};
use orch_protocol::models::{BootstrapResponse, ClientLimits};
use orchharness::config as harness_config;
use orchharness::media::RASTER_EXTENSIONS;
use orchharness::models::vertex_models_dto;

use crate::cloud::{github, projects};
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
    let (budget, github_account, projects) = tokio::try_join!(
        state.budget(&user.id),
        github::account_for_user(&state, &user.id),
        projects::list_for_user(&state, &user.id),
    )?;
    Ok(Json(BootstrapResponse {
        models: vertex_models_dto(),
        limits: client_limits(),
        budget,
        github_account,
        projects,
    }))
}
