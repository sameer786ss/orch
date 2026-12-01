use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine;
use orch_client_core::auth::{
    build_signin_url, exchange_handoff_code, generate_pkce, jwt_expiry_secs,
    refresh_firebase_id_token, PkceChallenge,
};
use orch_engine::error::{AppError, AppResult};
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};

use crate::config;
pub use crate::types::UserDisplay;

const KEYRING_REFRESH_ACCOUNT: &str = "refresh_token";
const CACHED_USER_FILE: &str = "user.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserProfile {
    pub id: String,
    pub email: Option<String>,
    pub display_name: Option<String>,
    pub photo_url: Option<String>,
}

pub fn user_display_from_profile(p: &UserProfile) -> UserDisplay {
    let display_name = p
        .display_name
        .as_deref()
        .filter(|s| !s.is_empty())
        .or_else(|| {
            p.email
                .as_deref()
                .and_then(|e| e.split('@').next())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("there")
        .to_string();

    let avatar_url = p
        .photo_url
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let initial = display_name
        .chars()
        .next()
        .map(|c| c.to_uppercase().to_string())
        .unwrap_or_else(|| "?".to_string());

    UserDisplay {
        id: p.id.clone(),
        email: p.email.clone(),
        display_name,
        avatar_url,
        initial,
    }
}

#[derive(Debug, Clone)]
pub struct AuthSession {
    pub access_token: SecretString,
    pub refresh_token: Option<SecretString>,
    pub user: Option<UserProfile>,
}

pub struct CompletedSignIn {
    pub id_token: SecretString,
    pub profile: UserProfile,
}

pub fn start_pkce_signin() -> AppResult<(String, PkceChallenge)> {
    let pkce = generate_pkce().map_err(|e| AppError::other(e.to_string()))?;
    let url = build_signin_url(
        config::WEB_BASE_URL,
        "desktop",
        config::AUTH_CALLBACK_URI,
        &pkce.code_challenge,
        &pkce.state,
    )
    .map_err(|e| AppError::other(e.to_string()))?;
    Ok((url, pkce))
}

pub async fn get_user(id_token: &str) -> AppResult<UserProfile> {
    let url = format!(
        "https://identitytoolkit.googleapis.com/v1/accounts:lookup?key={}",
        config::firebase_api_key()
    );
    let resp = orch_engine::util::http_client()
        .post(&url)
        .timeout(Duration::from_secs(config::AUTH_REQUEST_TIMEOUT_SECS))
        .json(&serde_json::json!({ "idToken": id_token }))
        .send()
        .await
        .map_err(|e| AppError::Network(format!("user lookup failed: {e}")))?;
    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| AppError::Network(format!("user lookup response: {e}")))?;
    if !status.is_success() {
        return Err(AppError::Gateway {
            status: status.as_u16(),
            body: format!("user lookup: {body}"),
        });
    }

    #[derive(Deserialize)]
    struct FirebaseAccount {
        #[serde(rename = "localId")]
        local_id: String,
        email: Option<String>,
        #[serde(rename = "displayName")]
        display_name: Option<String>,
        #[serde(rename = "photoUrl")]
        photo_url: Option<String>,
    }
    #[derive(Deserialize)]
    struct LookupResponse {
        users: Option<Vec<FirebaseAccount>>,
    }

    let lookup: LookupResponse = serde_json::from_str(&body)
        .map_err(|e| AppError::other(format!("user JSON parse error: {e}")))?;
    let user = lookup
        .users
        .and_then(|u| u.into_iter().next())
        .ok_or_else(|| AppError::Gateway {
            status: 401,
            body: "user not found in Firebase response".to_string(),
        })?;

    Ok(UserProfile {
        id: user.local_id,
        email: user.email,
        display_name: user.display_name,
        photo_url: user.photo_url,
    })
}

pub async fn refresh_session(refresh_token: &str) -> AppResult<AuthSession> {
    let http = orch_engine::util::http_client();
    let res = refresh_firebase_id_token(&http, config::firebase_api_key(), refresh_token)
        .await
        .map_err(|err| {
            if err.status == Some(400)
                && ["INVALID_REFRESH_TOKEN", "TOKEN_EXPIRED", "USER_DISABLED", "USER_NOT_FOUND"]
                    .iter()
                    .any(|code| err.message.contains(code))
            {
                return AppError::AuthExpired;
            }
            match err.status {
                Some(status) => AppError::Gateway {
                    status,
                    body: err.message,
                },
                None => AppError::Network(err.message),
            }
        })?;

    let new_refresh = (!res.refresh_token.is_empty())
        .then(|| SecretString::from(res.refresh_token))
        .or_else(|| Some(SecretString::from(refresh_token.to_string())));

    Ok(AuthSession {
        access_token: SecretString::from(res.id_token),
        refresh_token: new_refresh,
        user: None,
    })
}

pub async fn save_refresh_token_async(token: &str) -> AppResult<()> {
    if token.is_empty() {
        return Ok(());
    }
    crate::credentials::save_async(KEYRING_REFRESH_ACCOUNT, token).await
}

pub async fn load_refresh_token_async() -> AppResult<Option<SecretString>> {
    Ok(crate::credentials::load_async(KEYRING_REFRESH_ACCOUNT)
        .await?
        .map(SecretString::from))
}

pub async fn clear_tokens_async() {
    crate::credentials::delete_async(KEYRING_REFRESH_ACCOUNT).await;
}

fn cached_user_path(data_dir: &Path) -> PathBuf {
    data_dir.join(CACHED_USER_FILE)
}

fn save_cached_user(data_dir: &Path, profile: &UserProfile) {
    if let Ok(json) = serde_json::to_vec(profile) {
        let path = cached_user_path(data_dir);
        if let Ok(mut tmp) = tempfile::NamedTempFile::new_in(data_dir) {
            use std::io::Write;
            if tmp.write_all(&json).is_ok() {
                let _ = tmp.persist(&path);
            }
        }
    }
}

pub async fn save_cached_user_async(data_dir: PathBuf, profile: UserProfile) {
    let _ = tokio::task::spawn_blocking(move || save_cached_user(&data_dir, &profile)).await;
}

fn load_cached_user(data_dir: &Path) -> Option<UserProfile> {
    let raw = std::fs::read(cached_user_path(data_dir)).ok()?;
    serde_json::from_slice(&raw).ok()
}

pub async fn load_cached_user_async(data_dir: PathBuf) -> Option<UserProfile> {
    tokio::task::spawn_blocking(move || load_cached_user(&data_dir))
        .await
        .ok()
        .flatten()
}

fn clear_cached_user(data_dir: &Path) {
    let _ = std::fs::remove_file(cached_user_path(data_dir));
}

pub async fn clear_cached_user_async(data_dir: PathBuf) {
    let _ = tokio::task::spawn_blocking(move || clear_cached_user(&data_dir)).await;
}

pub fn jwt_expiry(token: &str) -> Option<i64> {
    jwt_expiry_secs(token)
}

pub fn jwt_user_id(token: &str) -> Option<String> {
    let payload = token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .ok()?;
    let value: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    value
        .get("user_id")
        .or_else(|| value.get("sub"))
        .and_then(|v| v.as_str())
        .map(String::from)
}

#[derive(Default)]
struct AuthCallbackParams {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

fn parse_auth_callback(raw: &str) -> AuthCallbackParams {
    let normalized = match orch_engine::util::strip_prefix_ignore_ascii_case(raw, "orch://") {
        Some(rest) => format!("http://localhost/{rest}"),
        None => raw.to_string(),
    };
    let mut params = AuthCallbackParams::default();
    if let Ok(url) = reqwest::Url::parse(&normalized) {
        for (k, v) in url.query_pairs() {
            if v.is_empty() {
                continue;
            }
            match k.as_ref() {
                "code" if params.code.is_none() => params.code = Some(v.into_owned()),
                "state" if params.state.is_none() => params.state = Some(v.into_owned()),
                "error_description" | "error" if params.error.is_none() => {
                    params.error = Some(v.into_owned());
                }
                _ => {}
            }
        }
    }
    params
}

pub async fn handle_auth_callback(
    raw_url: &str,
    pkce: &PkceChallenge,
) -> Result<CompletedSignIn, String> {
    let params = parse_auth_callback(raw_url);
    if let Some(err) = params.error {
        return Err(err);
    }
    let state = params
        .state
        .ok_or_else(|| "Missing state in sign-in callback".to_string())?;
    if state != pkce.state {
        return Err("Sign-in state mismatch. Please try signing in again.".to_string());
    }
    let code = params
        .code
        .ok_or_else(|| "No authorization code found in sign-in callback".to_string())?;

    let http = orch_engine::util::http_client();
    let res = exchange_handoff_code(&http, config::gcp_functions_url(), &code, &pkce.code_verifier)
        .await
        .map_err(|e| e.to_string())?;

    let refresh = SecretString::from(res.refresh_token);
    save_refresh_token_async(refresh.expose_secret())
        .await
        .map_err(|e| e.to_string())?;

    let profile = UserProfile {
        id: res.user.id,
        email: res.user.email,
        display_name: res.user.display_name,
        photo_url: res.user.avatar_url,
    };

    Ok(CompletedSignIn {
        id_token: SecretString::from(res.id_token),
        profile,
    })
}
