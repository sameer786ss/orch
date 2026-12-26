use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::Utc;
use orch_protocol::{AuthExchangeRequest, AuthExchangeResponseDto, OrchError, OrchResult, error_codes};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use url::Url;

pub(crate) struct PkcePair {
    pub verifier: String,
    pub challenge: String,
    pub state: String,
}

pub(crate) struct FirebaseTokens {
    pub id_token: String,
    pub refresh_token: String,
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone)]
pub(crate) enum RefreshTokenError {
    Revoked,
    Transient(String),
}

fn random_urlsafe_b64(len: usize) -> OrchResult<String> {
    let mut bytes = vec![0u8; len];
    getrandom::fill(&mut bytes)
        .map_err(|e| OrchError::internal(format!("Random generation failed: {e}")))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub(crate) fn create_pkce_pair() -> OrchResult<PkcePair> {
    let verifier = random_urlsafe_b64(32)?;
    let state = random_urlsafe_b64(24)?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    Ok(PkcePair {
        verifier,
        challenge,
        state,
    })
}

pub(crate) fn build_auth_authorize_url(
    web_app_url: &str,
    redirect_uri: &str,
    challenge: &str,
    state: &str,
    platform: &str,
) -> OrchResult<String> {
    let base = web_app_url.trim().trim_end_matches('/');
    let mut url = Url::parse(&format!("{base}/signin"))
        .map_err(|e| OrchError::bad_request(format!("Invalid auth URL: {e}")))?;
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("platform", platform)
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("state", state)
            .append_pair("code_challenge", challenge)
            .append_pair("code_challenge_method", "S256");
    }
    Ok(url.to_string())
}

fn parse_expires_at_ms(raw: Option<&str>) -> Option<i64> {
    let secs = raw?.parse::<i64>().ok().filter(|&n| n > 0)?;
    Some(Utc::now().timestamp_millis() + secs * 1000)
}

fn str_field<'a>(body: &'a Value, key: &str) -> Option<&'a str> {
    body.get(key).and_then(Value::as_str)
}

pub(crate) async fn exchange_auth_code_with_server(
    http: &reqwest::Client,
    api_base: &str,
    code: &str,
    code_verifier: &str,
) -> OrchResult<AuthExchangeResponseDto> {
    let base = api_base.trim().trim_end_matches('/');
    let url = format!("{base}/v1/auth/exchange");
    let resp = http
        .post(&url)
        .json(&AuthExchangeRequest {
            code: code.to_string(),
            code_verifier: code_verifier.to_string(),
        })
        .send()
        .await
        .map_err(|e| OrchError::upstream(format!("Auth exchange failed: {e}")))?;
    let status = resp.status();
    if !status.is_success() {
        let body_text = resp.text().await.unwrap_or_default();
        if let Ok(api_err) = serde_json::from_str::<Value>(&body_text) {
            let msg = api_err
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("Auth exchange failed")
                .to_string();
            let code_str = api_err.get("code").and_then(Value::as_str);
            return Err(match status.as_u16() {
                401 => OrchError::unauthenticated(msg),
                403 => OrchError::forbidden(
                    msg,
                    code_str
                        .and_then(error_codes::lookup)
                        .unwrap_or(error_codes::FORBIDDEN),
                ),
                400 => OrchError::bad_request(msg),
                404 => OrchError::not_found(msg),
                _ => OrchError::upstream(msg),
            });
        }
        return Err(OrchError::upstream(format!("Auth exchange failed ({status})")));
    }
    resp.json()
        .await
        .map_err(|e| OrchError::upstream(format!("Invalid exchange response: {e}")))
}

pub(crate) async fn sign_in_with_firebase_custom_token(
    http: &reqwest::Client,
    firebase_api_key: &str,
    custom_token: &str,
) -> OrchResult<FirebaseTokens> {
    let resp = http
        .post("https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken")
        .query(&[("key", firebase_api_key)])
        .json(&json!({ "token": custom_token, "returnSecureToken": true }))
        .send()
        .await
        .map_err(|e| OrchError::upstream(format!("Firebase sign-in failed: {e}")))?;
    let status = resp.status();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| OrchError::upstream(format!("Invalid Firebase sign-in response: {e}")))?;
    if !status.is_success() {
        let message = body
            .pointer("/error/message")
            .and_then(Value::as_str)
            .map_or_else(|| format!("Firebase sign-in failed ({status})"), ToOwned::to_owned);
        return Err(OrchError::unauthenticated(message));
    }
    match (
        str_field(&body, "idToken"),
        str_field(&body, "refreshToken"),
        parse_expires_at_ms(str_field(&body, "expiresIn")),
    ) {
        (Some(id_token), Some(refresh_token), Some(expires_at_ms)) => Ok(FirebaseTokens {
            id_token: id_token.to_string(),
            refresh_token: refresh_token.to_string(),
            expires_at_ms,
        }),
        _ => Err(OrchError::upstream(
            "Firebase sign-in response is missing tokens",
        )),
    }
}

pub(crate) async fn refresh_firebase_id_token(
    http: &reqwest::Client,
    firebase_api_key: &str,
    refresh_token: &str,
) -> Result<FirebaseTokens, RefreshTokenError> {
    let resp = http
        .post("https://securetoken.googleapis.com/v1/token")
        .query(&[("key", firebase_api_key)])
        .form(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
        ])
        .send()
        .await
        .map_err(|e| RefreshTokenError::Transient(e.to_string()))?;
    let status = resp.status();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| RefreshTokenError::Transient(e.to_string()))?;
    if !status.is_success() {
        let code = body
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let revoked = [
            "INVALID_REFRESH_TOKEN",
            "TOKEN_EXPIRED",
            "USER_DISABLED",
            "USER_NOT_FOUND",
        ]
        .iter()
        .any(|c| code.contains(c));
        if status.as_u16() == 400 && revoked {
            return Err(RefreshTokenError::Revoked);
        }
        return Err(RefreshTokenError::Transient(format!(
            "Token refresh failed ({status}): {code}"
        )));
    }
    match (
        str_field(&body, "id_token"),
        str_field(&body, "refresh_token"),
        parse_expires_at_ms(str_field(&body, "expires_in")),
    ) {
        (Some(id_token), Some(refresh_token), Some(expires_at_ms)) => Ok(FirebaseTokens {
            id_token: id_token.to_string(),
            refresh_token: refresh_token.to_string(),
            expires_at_ms,
        }),
        _ => Err(RefreshTokenError::Transient(
            "Token refresh response is missing tokens".to_string(),
        )),
    }
}
