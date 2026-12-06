use axum::extract::State;
use axum::http::HeaderMap;
use axum::{Extension, Json};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use orch_core::wire::models::{
    AuthExchangeRequest, AuthExchangeResponse, AuthHandoffRequest, AuthHandoffResponse,
    AuthRefreshRequest, AuthRefreshResponse, AuthUserDto, OkResponse,
};
use ring::digest::{digest, SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use serde::Deserialize;

use crate::shared::auth::{
    delete_firebase_user, extract_bearer, extract_linked_phone, FirebaseClaims, VerifiedUser,
};
use crate::shared::config;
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
    a.len() == b.len() && a.iter().zip(b.iter()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn random_code() -> ApiResult<String> {
    let mut bytes = [0u8; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| ApiError::internal("failed to generate handoff code"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

const FATAL_REFRESH_CODES: [&str; 4] = [
    "INVALID_REFRESH_TOKEN",
    "TOKEN_EXPIRED",
    "USER_DISABLED",
    "USER_NOT_FOUND",
];

#[derive(Deserialize)]
struct RawRefreshResponse {
    id_token: String,
    #[serde(default)]
    refresh_token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FirebaseAccount {
    local_id: String,
    email: Option<String>,
    display_name: Option<String>,
    photo_url: Option<String>,
}

#[derive(Deserialize)]
struct AccountsLookupResponse {
    users: Option<Vec<FirebaseAccount>>,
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
        return Err(ApiError::bad_request("Invalid sign-in challenge"));
    }
    let refresh_token = req.refresh_token.trim();
    if refresh_token.is_empty() || refresh_token.len() > 4096 {
        return Err(ApiError::bad_request("Invalid refresh_token"));
    }
    let id_token = extract_bearer(&headers)?;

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
        return Err(ApiError::bad_request("Invalid sign-in exchange request"));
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

#[utoipa::path(
    post,
    path = "/auth/refresh",
    request_body = AuthRefreshRequest,
    responses((status = 200, body = AuthRefreshResponse))
)]
pub async fn refresh_token(
    State(state): State<ServerState>,
    Json(req): Json<AuthRefreshRequest>,
) -> ApiResult<Json<AuthRefreshResponse>> {
    let refresh_token = req.refresh_token.trim();
    if refresh_token.is_empty() || refresh_token.len() > 4096 {
        return Err(ApiError::bad_request("Invalid refresh_token"));
    }

    let url = format!(
        "{}?key={}",
        config::FIREBASE_SECURETOKEN_URL,
        state.config.firebase_api_key
    );
    let resp = state
        .http
        .post(url)
        .form(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
        ])
        .send()
        .await
        .map_err(|e| ApiError::unreachable("Firebase auth", e))?;

    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| ApiError::unreachable("Firebase auth", e))?;
    if !status.is_success() {
        if status.as_u16() == 400 && FATAL_REFRESH_CODES.iter().any(|code| body.contains(code)) {
            return Err(ApiError::unauthorized());
        }
        return Err(ApiError::upstream_failure(
            "Firebase auth",
            status.as_u16(),
            &body,
        ));
    }

    let parsed: RawRefreshResponse = serde_json::from_str(&body)
        .map_err(|e| ApiError::bad_gateway(format!("Invalid Firebase auth response: {e}")))?;

    Ok(Json(AuthRefreshResponse {
        id_token: parsed.id_token,
        refresh_token: parsed.refresh_token,
    }))
}

#[utoipa::path(
    get,
    path = "/auth/me",
    responses((status = 200, body = AuthUserDto))
)]
pub async fn get_me(
    State(state): State<ServerState>,
    Extension(_verified): Extension<VerifiedUser>,
    headers: HeaderMap,
) -> ApiResult<Json<AuthUserDto>> {
    let id_token = extract_bearer(&headers)?;
    let url = format!(
        "{}?key={}",
        config::FIREBASE_ACCOUNTS_LOOKUP_URL,
        state.config.firebase_api_key
    );
    let resp = state
        .http
        .post(url)
        .json(&serde_json::json!({ "idToken": id_token }))
        .send()
        .await
        .map_err(|e| ApiError::unreachable("Firebase auth", e))?;

    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| ApiError::unreachable("Firebase auth", e))?;
    if !status.is_success() {
        if matches!(status.as_u16(), 400 | 401) {
            return Err(ApiError::unauthorized());
        }
        return Err(ApiError::upstream_failure(
            "Firebase auth",
            status.as_u16(),
            &body,
        ));
    }

    let lookup: AccountsLookupResponse = serde_json::from_str(&body)
        .map_err(|e| ApiError::bad_gateway(format!("Invalid Firebase user response: {e}")))?;
    let user = lookup
        .users
        .and_then(|u| u.into_iter().next())
        .ok_or_else(ApiError::unauthorized)?;

    Ok(Json(AuthUserDto {
        id: user.local_id,
        email: user.email,
        display_name: user.display_name,
        photo_url: user.photo_url,
    }))
}

#[utoipa::path(
    post,
    path = "/auth/abandon",
    responses((status = 200, body = OkResponse))
)]
pub async fn abandon_unverified(
    State(state): State<ServerState>,
    Extension(claims): Extension<FirebaseClaims>,
    headers: HeaderMap,
) -> ApiResult<Json<OkResponse>> {
    let uid = claims.user_id.trim();
    if uid.is_empty() {
        return Err(ApiError::unauthorized());
    }
    if extract_linked_phone(&claims).is_some() {
        return Err(ApiError::forbidden(
            "Verified accounts cannot be deleted through sign-in abandon.",
        ));
    }
    let already_verified: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM verified_users WHERE user_id = $1)",
    )
    .bind(uid)
    .fetch_one(&state.db.pool)
    .await
    .map_err(|e| ApiError::internal(format!("verified user check failed: {e}")))?;
    if already_verified {
        return Err(ApiError::forbidden(
            "Verified accounts cannot be deleted through sign-in abandon.",
        ));
    }

    let id_token = extract_bearer(&headers)?;
    delete_firebase_user(&state.http, &state.config.firebase_api_key, &id_token)
        .await
        .map_err(|error| {
            tracing::warn!(user = %uid, %error, "failed to delete abandoned Firebase user");
            ApiError::bad_gateway("Unable to clean up unverified account")
        })?;
    Ok(Json(OkResponse { ok: true }))
}
