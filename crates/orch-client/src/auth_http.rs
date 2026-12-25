use chrono::Utc;
use orch_protocol::{AuthExchangeRequest, AuthExchangeResponseDto, OrchError, error_codes};
use serde_json::{Value, json};

use crate::models::{ClientError, ClientFirebaseTokens};

fn parse_expires_at_ms(raw: Option<&str>) -> Option<i64> {
    let secs = raw?.parse::<i64>().ok().filter(|&n| n > 0)?;
    Some(Utc::now().timestamp_millis() + secs * 1000)
}

fn str_field<'a>(body: &'a Value, key: &str) -> Option<&'a str> {
    body.get(key).and_then(Value::as_str)
}

#[derive(Debug, Clone)]
pub enum RefreshTokenError {
    Revoked,
    Transient(String),
}

pub async fn exchange_auth_code_with_server(
    http: &reqwest::Client,
    api_base: &str,
    code: &str,
    code_verifier: &str,
) -> Result<AuthExchangeResponseDto, ClientError> {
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
        .map_err(|e| ClientError::network(format!("Auth exchange failed: {e}")))?;
    let status = resp.status();
    if !status.is_success() {
        let body_text = resp.text().await.unwrap_or_default();
        if let Ok(api_err) = serde_json::from_str::<Value>(&body_text) {
            let msg = api_err
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("Auth exchange failed")
                .to_string();
            let code_str = api_err
                .get("code")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            return Err(ClientError::api(status.as_u16(), code_str, msg));
        }
        return Err(ClientError::api(
            status.as_u16(),
            None,
            format!("Auth exchange failed ({status})"),
        ));
    }
    resp.json()
        .await
        .map_err(|e| ClientError::serialization(format!("Invalid exchange response: {e}")))
}

pub async fn sign_in_with_firebase_custom_token(
    http: &reqwest::Client,
    firebase_api_key: &str,
    custom_token: &str,
) -> Result<ClientFirebaseTokens, ClientError> {
    let resp = http
        .post("https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken")
        .query(&[("key", firebase_api_key)])
        .json(&json!({ "token": custom_token, "returnSecureToken": true }))
        .send()
        .await
        .map_err(|e| ClientError::network(format!("Firebase sign-in failed: {e}")))?;
    let status = resp.status();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| ClientError::serialization(format!("Invalid Firebase sign-in response: {e}")))?;
    if !status.is_success() {
        let message = body
            .pointer("/error/message")
            .and_then(Value::as_str)
            .map_or_else(|| format!("Firebase sign-in failed ({status})"), ToOwned::to_owned);
        return Err(ClientError::unauthorized(message));
    }
    match (
        str_field(&body, "idToken"),
        str_field(&body, "refreshToken"),
        parse_expires_at_ms(str_field(&body, "expiresIn")),
    ) {
        (Some(id_token), Some(refresh_token), Some(expires_at_ms)) => Ok(ClientFirebaseTokens {
            id_token: id_token.to_string(),
            refresh_token: refresh_token.to_string(),
            expires_at_ms,
        }),
        _ => Err(ClientError::serialization(
            "Firebase sign-in response is missing tokens",
        )),
    }
}

pub async fn refresh_firebase_id_token(
    http: &reqwest::Client,
    firebase_api_key: &str,
    refresh_token: &str,
) -> Result<ClientFirebaseTokens, RefreshTokenError> {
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
        (Some(id_token), Some(refresh_token), Some(expires_at_ms)) => Ok(ClientFirebaseTokens {
            id_token: id_token.to_string(),
            refresh_token: refresh_token.to_string(),
            expires_at_ms,
        }),
        _ => Err(RefreshTokenError::Transient(
            "Token refresh response is missing tokens".to_string(),
        )),
    }
}

#[must_use]
pub fn client_error_to_orch_error(err: ClientError) -> OrchError {
    match err {
        ClientError::Api {
            status,
            code,
            detail,
        } => {
            if status == 401 {
                OrchError::unauthenticated(detail)
            } else if status == 403 {
                OrchError::forbidden(
                    detail,
                    code.as_deref()
                        .and_then(error_codes::lookup)
                        .unwrap_or(error_codes::FORBIDDEN),
                )
            } else if status == 400 {
                OrchError::bad_request(detail)
            } else if status == 404 {
                OrchError::not_found(detail)
            } else {
                OrchError::upstream(detail)
            }
        }
        ClientError::Unauthorized { detail } => OrchError::unauthenticated(detail),
        ClientError::InvalidInput { detail } => OrchError::bad_request(detail),
        ClientError::Network { detail } | ClientError::Serialization { detail } => {
            OrchError::upstream(detail)
        }
        ClientError::Cancelled => OrchError::upstream("Cancelled"),
    }
}
