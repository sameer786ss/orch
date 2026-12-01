use axum::extract::State;
use axum::http::header::AUTHORIZATION;
use axum::http::HeaderMap;
use axum::{Extension, Json};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use orch_protocol::models::{
    AuthExchangeRequest, AuthExchangeResponse, AuthHandoffRequest, AuthHandoffResponse, AuthUserDto,
};
use ring::digest::{digest, SHA256};
use ring::rand::{SecureRandom, SystemRandom};

use crate::shared::auth::VerifiedUser;
use crate::shared::error::{ApiError, ApiResult};
use crate::state::ServerState;

#[derive(Clone)]
pub struct PendingAuthHandoff {
    pub id_token: String,
    pub refresh_token: String,
    pub user: AuthUserDto,
    pub code_challenge: String,
}

fn is_valid_pkce_token(value: &str) -> bool {
    (43..=128).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b.iter()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn random_code() -> ApiResult<String> {
    let mut bytes = [0u8; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| ApiError::internal("failed to generate handoff code"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

#[utoipa::path(
    post,
    path = "/auth/handoff",
    request_body = AuthHandoffRequest,
    responses((status = 200, body = AuthHandoffResponse))
)]
pub async fn create_handoff(
    State(state): State<ServerState>,
    Extension(verified): Extension<VerifiedUser>,
    headers: HeaderMap,
    Json(req): Json<AuthHandoffRequest>,
) -> ApiResult<Json<AuthHandoffResponse>> {
    if req.user.id != verified.id {
        return Err(ApiError::forbidden("User identity mismatch"));
    }
    if !is_valid_pkce_token(&req.code_challenge) {
        return Err(ApiError::bad_request("Invalid PKCE code_challenge"));
    }
    let refresh_token = req.refresh_token.trim();
    if refresh_token.is_empty() || refresh_token.len() > 4096 {
        return Err(ApiError::bad_request("Invalid refresh_token"));
    }
    let id_token = headers
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .ok_or_else(ApiError::unauthorized)?
        .to_string();

    let code = random_code()?;
    state
        .auth_handoffs
        .insert(
            code.clone(),
            PendingAuthHandoff {
                id_token,
                refresh_token: refresh_token.to_string(),
                user: req.user,
                code_challenge: req.code_challenge,
            },
        )
        .await;

    Ok(Json(AuthHandoffResponse { code }))
}

#[utoipa::path(
    post,
    path = "/auth/exchange",
    request_body = AuthExchangeRequest,
    responses((status = 200, body = AuthExchangeResponse))
)]
pub async fn exchange_handoff(
    State(state): State<ServerState>,
    Json(req): Json<AuthExchangeRequest>,
) -> ApiResult<Json<AuthExchangeResponse>> {
    if req.code.trim().is_empty() || !is_valid_pkce_token(&req.code_verifier) {
        return Err(ApiError::bad_request("Invalid handoff exchange payload"));
    }
    let pending = state
        .auth_handoffs
        .remove(req.code.trim())
        .await
        .ok_or_else(|| ApiError::unauthorized())?;

    let computed = URL_SAFE_NO_PAD.encode(digest(&SHA256, req.code_verifier.as_bytes()).as_ref());
    if !ct_eq(computed.as_bytes(), pending.code_challenge.as_bytes()) {
        return Err(ApiError::unauthorized());
    }

    Ok(Json(AuthExchangeResponse {
        id_token: pending.id_token,
        refresh_token: pending.refresh_token,
        user: pending.user,
    }))
}
