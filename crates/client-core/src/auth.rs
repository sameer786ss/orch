use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
#[cfg(feature = "ws")]
use orch_protocol::models::{AuthExchangeRequest, AuthExchangeResponse};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

use crate::error::{ClientError, ClientResult};

#[cfg(feature = "ws")]
const SECURETOKEN_URL: &str = "https://securetoken.googleapis.com/v1/token";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[serde(rename_all = "camelCase")]
pub struct PkceChallenge {
    pub code_verifier: String,
    pub code_challenge: String,
    pub state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[serde(rename_all = "camelCase")]
pub struct FirebaseRefreshResponse {
    pub id_token: String,
    pub refresh_token: String,
}

#[cfg(feature = "ws")]
#[derive(Deserialize)]
struct RawRefreshResponse {
    id_token: String,
    refresh_token: String,
}

#[derive(Deserialize)]
struct JwtPayload {
    exp: Option<i64>,
}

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

pub fn build_signin_url(
    web_base: &str,
    platform: &str,
    redirect_uri: &str,
    code_challenge: &str,
    state: &str,
) -> ClientResult<String> {
    let base = web_base.trim_end_matches('/');
    let mut url = Url::parse(&format!("{base}/signin")).map_err(ClientError::network)?;
    url.query_pairs_mut()
        .append_pair("platform", platform)
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("code_challenge", code_challenge)
        .append_pair("state", state);
    Ok(url.to_string())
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
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(ClientError::http(
            status,
            None,
            if body.trim().is_empty() {
                format!("HTTP {status}")
            } else {
                body
            },
        ));
    }
    resp.json().await.map_err(ClientError::network)
}

#[cfg(feature = "ws")]
pub async fn refresh_firebase_id_token(
    http: &reqwest::Client,
    firebase_api_key: &str,
    refresh_token: &str,
) -> ClientResult<FirebaseRefreshResponse> {
    let mut url = Url::parse(SECURETOKEN_URL).map_err(ClientError::network)?;
    url.query_pairs_mut().append_pair("key", firebase_api_key);
    let resp = http
        .post(url)
        .form(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
        ])
        .send()
        .await
        .map_err(ClientError::request)?;
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(ClientError::http(
            status,
            None,
            if body.trim().is_empty() {
                format!("HTTP {status}")
            } else {
                body
            },
        ));
    }
    let parsed: RawRefreshResponse = resp.json().await.map_err(ClientError::network)?;
    Ok(FirebaseRefreshResponse {
        id_token: parsed.id_token,
        refresh_token: parsed.refresh_token,
    })
}

pub fn jwt_expiry_secs(token: &str) -> Option<i64> {
    let payload = token.split('.').nth(1)?;
    let decoded = URL_SAFE_NO_PAD.decode(payload).ok()?;
    serde_json::from_slice::<JwtPayload>(&decoded).ok()?.exp
}
