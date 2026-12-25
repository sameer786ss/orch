use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};
use url::Url;

use crate::models::{ClientError, ClientPkcePair};

fn random_urlsafe_b64(len: usize) -> Result<String, ClientError> {
    let mut bytes = vec![0u8; len];
    getrandom::fill(&mut bytes)
        .map_err(|e| ClientError::invalid_input(format!("Random generation failed: {e}")))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
pub fn create_pkce_pair() -> Result<ClientPkcePair, ClientError> {
    let verifier = random_urlsafe_b64(32)?;
    let state = random_urlsafe_b64(24)?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    Ok(ClientPkcePair {
        verifier,
        challenge,
        state,
    })
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
pub fn build_auth_authorize_url(
    web_app_url: &str,
    redirect_uri: &str,
    challenge: &str,
    state: &str,
    platform: &str,
) -> Result<String, ClientError> {
    let base = web_app_url.trim().trim_end_matches('/');
    let mut url = Url::parse(&format!("{base}/signin"))
        .map_err(|e| ClientError::invalid_input(format!("Invalid auth URL: {e}")))?;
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

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_arch = "wasm32"), derive(uniffi::Record))]
pub struct AuthCallbackParams {
    pub code: String,
    pub state: String,
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
pub fn parse_auth_callback_url(callback_url: &str) -> Result<AuthCallbackParams, ClientError> {
    let parsed = Url::parse(callback_url)
        .map_err(|e| ClientError::invalid_input(format!("Invalid callback URL: {e}")))?;
    let mut code = None;
    let mut state = None;
    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "code" if !v.is_empty() => code = Some(v.into_owned()),
            "state" if !v.is_empty() => state = Some(v.into_owned()),
            _ => {}
        }
    }
    match (code, state) {
        (Some(code), Some(state)) => Ok(AuthCallbackParams { code, state }),
        _ => Err(ClientError::invalid_input("Missing code or state in auth callback")),
    }
}
