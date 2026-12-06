use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
#[cfg(feature = "ws")]
use orch_core::wire::models::{
    AuthExchangeRequest, AuthExchangeResponse, AuthRefreshRequest, AuthRefreshResponse, AuthUserDto,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use url::Url;

use crate::error::{ClientError, ClientResult};

#[derive(Debug, Clone)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
pub struct PkceChallenge {
    pub code_verifier: String,
    pub code_challenge: String,
    pub state: String,
}

#[derive(Deserialize)]
struct JwtPayload {
    exp: Option<i64>,
    user_id: Option<String>,
    sub: Option<String>,
}

fn decode_jwt_payload(token: &str) -> Option<JwtPayload> {
    let payload = token.split('.').nth(1)?;
    let decoded = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    serde_json::from_slice::<JwtPayload>(&decoded).ok()
}

#[cfg_attr(feature = "uniffi", uniffi::export)]
pub fn generate_pkce() -> ClientResult<PkceChallenge> {
    let mut verifier_bytes = [0u8; 32];
    let mut state_bytes = [0u8; 16];
    getrandom::getrandom(&mut verifier_bytes).map_err(ClientError::network)?;
    getrandom::getrandom(&mut state_bytes).map_err(ClientError::network)?;
    let code_verifier = URL_SAFE_NO_PAD.encode(verifier_bytes);
    let code_challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(code_verifier.as_bytes()));
    let state = URL_SAFE_NO_PAD.encode(state_bytes);
    Ok(PkceChallenge {
        code_verifier,
        code_challenge,
        state,
    })
}

#[cfg_attr(feature = "uniffi", uniffi::export)]
pub fn build_signin_url(
    web_base: String,
    platform: String,
    redirect_uri: String,
    code_challenge: String,
    state: String,
) -> ClientResult<String> {
    let base = web_base.trim_end_matches('/');
    let mut url = Url::parse(&format!("{base}/signin")).map_err(ClientError::network)?;
    url.query_pairs_mut()
        .append_pair("platform", &platform)
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("code_challenge", &code_challenge)
        .append_pair("state", &state);
    Ok(url.to_string())
}

#[cfg(feature = "ws")]
async fn parse_gateway_json<T: serde::de::DeserializeOwned>(resp: reqwest::Response) -> ClientResult<T> {
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        let parsed = serde_json::from_str::<serde_json::Value>(&body).ok();
        let code = parsed
            .as_ref()
            .and_then(|v| v.get("code").and_then(serde_json::Value::as_str))
            .map(str::to_string);
        let message = parsed
            .as_ref()
            .and_then(|v| v.get("error").and_then(serde_json::Value::as_str))
            .map(str::to_string)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                if body.trim().is_empty() {
                    format!("HTTP {status}")
                } else {
                    body
                }
            });
        return Err(ClientError::http(status, code, message));
    }
    resp.json().await.map_err(ClientError::network)
}

#[cfg(feature = "ws")]
pub async fn exchange_handoff_code(
    http: &reqwest::Client,
    gateway_base: &str,
    code: &str,
    code_verifier: &str,
) -> ClientResult<AuthExchangeResponse> {
    let url = format!("{}/auth/exchange", gateway_base.trim_end_matches('/'));
    let resp = http
        .post(url)
        .json(&AuthExchangeRequest {
            code: code.to_string(),
            code_verifier: code_verifier.to_string(),
        })
        .send()
        .await
        .map_err(ClientError::request)?;
    parse_gateway_json(resp).await
}

#[cfg(feature = "ws")]
pub async fn refresh_gateway_token(
    http: &reqwest::Client,
    gateway_base: &str,
    refresh_token: &str,
) -> ClientResult<AuthRefreshResponse> {
    let url = format!("{}/auth/refresh", gateway_base.trim_end_matches('/'));
    let resp = http
        .post(url)
        .json(&AuthRefreshRequest {
            refresh_token: refresh_token.to_string(),
        })
        .send()
        .await
        .map_err(ClientError::request)?;
    parse_gateway_json(resp).await
}

#[cfg(feature = "ws")]
pub async fn fetch_gateway_user(
    http: &reqwest::Client,
    gateway_base: &str,
    id_token: &str,
) -> ClientResult<AuthUserDto> {
    let url = format!("{}/auth/me", gateway_base.trim_end_matches('/'));
    let resp = http
        .get(url)
        .bearer_auth(id_token)
        .send()
        .await
        .map_err(ClientError::request)?;
    parse_gateway_json(resp).await
}

#[cfg_attr(feature = "uniffi", uniffi::export)]
pub fn jwt_expiry_secs(token: String) -> Option<i64> {
    decode_jwt_payload(&token)?.exp
}

#[cfg_attr(feature = "uniffi", uniffi::export)]
pub fn jwt_user_id(token: String) -> Option<String> {
    let payload = decode_jwt_payload(&token)?;
    payload.user_id.or(payload.sub).filter(|s| !s.is_empty())
}
