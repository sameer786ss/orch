use axum::extract::{Extension, Request, State};
use axum::http::header::AUTHORIZATION;
use axum::http::HeaderMap;
use axum::middleware::Next;
use axum::response::Response;
pub use axum_firebase_middleware::{firebase_auth_middleware, FirebaseClaims, FirebaseConfig};
use orch_core::util::now_ms;
use ring::digest::{digest, SHA256};

use crate::shared::config;
use crate::shared::error::{ApiError, ApiResult};
use crate::state::ServerState;

#[derive(Clone)]
pub struct VerifiedUser {
    pub id: String,
}

pub fn new_firebase_config(project_id: &str) -> FirebaseConfig {
    FirebaseConfig::new(project_id.to_string())
        .expect("valid Firebase project ID")
        .with_cache_duration(3600)
        .expect("valid Firebase cache duration")
}

pub fn extract_bearer(headers: &HeaderMap) -> ApiResult<String> {
    headers
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .ok_or_else(ApiError::unauthorized)
}

fn is_valid_e164(value: &str) -> bool {
    let bytes = value.as_bytes();
    (8..=16).contains(&bytes.len())
        && bytes[0] == b'+'
        && (b'1'..=b'9').contains(&bytes[1])
        && bytes[1..].iter().all(u8::is_ascii_digit)
}

pub fn has_linked_google(claims: &FirebaseClaims) -> bool {
    claims
        .firebase
        .identities
        .get("google.com")
        .is_some_and(|ids| ids.iter().any(|id| !id.trim().is_empty()))
}

pub fn extract_linked_phone(claims: &FirebaseClaims) -> Option<&str> {
    claims
        .firebase
        .identities
        .get("phone")
        .and_then(|phones| phones.iter().map(String::as_str).find(|p| is_valid_e164(p.trim())))
        .map(str::trim)
}

pub fn phone_hash(project_id: &str, phone_e164: &str) -> String {
    let material = format!("orch-phone-v1:{project_id}:{phone_e164}");
    hex::encode(digest(&SHA256, material.as_bytes()).as_ref())
}

pub async fn delete_firebase_user(
    http: &reqwest::Client,
    firebase_api_key: &str,
    id_token: &str,
) -> Result<(), String> {
    let url = format!("{}?key={firebase_api_key}", config::FIREBASE_ACCOUNTS_DELETE_URL);
    let resp = http
        .post(url)
        .json(&serde_json::json!({ "idToken": id_token }))
        .send()
        .await
        .map_err(|e| format!("firebase accounts:delete request failed: {}", e.without_url()))?;
    let status = resp.status();
    if status.is_success() {
        return Ok(());
    }
    let body = resp.text().await.unwrap_or_default();
    if status.as_u16() == 400 && body.contains("USER_NOT_FOUND") {
        return Ok(());
    }
    Err(format!("firebase accounts:delete returned {status}: {body}"))
}

pub async fn attach_user(
    State(state): State<ServerState>,
    Extension(claims): Extension<FirebaseClaims>,
    mut request: Request,
    next: Next,
) -> ApiResult<Response> {
    let uid = claims.user_id.trim().to_string();
    if uid.is_empty() {
        return Err(ApiError::unauthorized());
    }
    if !has_linked_google(&claims) {
        return Err(
            ApiError::forbidden("A Google account is required to sign in.")
                .with_code("GOOGLE_ACCOUNT_REQUIRED"),
        );
    }
    let Some(phone) = extract_linked_phone(&claims) else {
        return Err(
            ApiError::forbidden("Phone verification is required to sign in.")
                .with_code("PHONE_VERIFICATION_REQUIRED"),
        );
    };

    let hash = phone_hash(&state.config.project_id, phone);
    if state.verified_users_cache.get(&uid).await.as_deref() != Some(hash.as_str()) {
        let rows: Vec<(String, String)> = sqlx::query_as(
            r#"
            WITH existing AS (
                SELECT user_id, phone_hash
                FROM verified_users
                WHERE user_id = $1 OR phone_hash = $2
            ),
            inserted AS (
                INSERT INTO verified_users (user_id, phone_hash, created_at)
                SELECT $1, $2, $3
                WHERE NOT EXISTS (SELECT 1 FROM existing)
                ON CONFLICT DO NOTHING
                RETURNING user_id, phone_hash
            )
            SELECT user_id, phone_hash FROM existing
            UNION ALL
            SELECT user_id, phone_hash FROM inserted
            "#,
        )
        .bind(&uid)
        .bind(&hash)
        .bind(now_ms())
        .fetch_all(&state.db.pool)
        .await
        .map_err(|e| ApiError::internal(format!("verified user lookup failed: {e}")))?;

        let exact_match = rows
            .iter()
            .any(|(row_uid, row_hash)| row_uid == &uid && row_hash == &hash);
        if !exact_match {
            let existing_uid_row = rows.iter().any(|(row_uid, _)| row_uid == &uid);
            if existing_uid_row {
                return Err(
                    ApiError::forbidden("Account phone verification mismatch.")
                        .with_code("PHONE_MISMATCH"),
                );
            }
            let duplicate_phone = rows
                .iter()
                .any(|(row_uid, row_hash)| row_hash == &hash && row_uid != &uid);
            if duplicate_phone {
                if let Ok(id_token) = extract_bearer(request.headers())
                    && let Err(error) = delete_firebase_user(
                        &state.http,
                        &state.config.firebase_api_key,
                        &id_token,
                    )
                    .await
                {
                    tracing::warn!(user = %uid, %error, "failed to delete duplicate-phone Firebase user");
                }
                return Err(ApiError::conflict(
                    "This phone number has already been used with another account.",
                )
                .with_code("PHONE_ALREADY_USED"));
            }
            return Err(
                ApiError::forbidden("Account phone verification mismatch.")
                    .with_code("PHONE_MISMATCH"),
            );
        }

        state.verified_users_cache.insert(uid.clone(), hash).await;
    }

    sentry::configure_scope(|scope| {
        scope.set_user(Some(sentry::User {
            id: Some(uid.clone()),
            ..Default::default()
        }));
    });

    request
        .extensions_mut()
        .insert(orch_core::server::OrchUser { id: uid.clone() });
    request.extensions_mut().insert(VerifiedUser { id: uid });
    Ok(next.run(request).await)
}
