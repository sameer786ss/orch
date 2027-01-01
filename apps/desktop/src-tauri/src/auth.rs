use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::Utc;
use orch_protocol::{
    AuthExchangeRequest, AuthExchangeResponseDto, AuthUserDto, DEFAULT_CLOUD_API_URL,
    DEFAULT_WEB_APP_URL, DesktopAuthTokens, OrchError, OrchResult, error_codes,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;
use url::Url;

const KEYRING_SERVICE: &str = "Orch";
const KEYRING_ACCOUNT: &str = "auth_tokens";
const LOOPBACK_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const REFRESH_MARGIN_MS: i64 = 60_000;

#[derive(Debug, Clone)]
struct StoredVaultRecord {
    refresh_token: String,
    id_token: String,
    expires_at: i64,
    user: AuthUserDto,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedVaultRecord {
    refresh_token: String,
    user: AuthUserDto,
}

impl StoredVaultRecord {
    fn to_persisted(&self) -> PersistedVaultRecord {
        PersistedVaultRecord {
            refresh_token: self.refresh_token.clone(),
            user: self.user.clone(),
        }
    }

    fn to_tokens(&self) -> DesktopAuthTokens {
        DesktopAuthTokens {
            id_token: self.id_token.clone(),
            expires_at: self.expires_at,
            user: self.user.clone(),
        }
    }

    fn is_fresh(&self) -> bool {
        self.expires_at - Utc::now().timestamp_millis() >= REFRESH_MARGIN_MS
    }
}

pub type TokensChangedCallback = Arc<dyn Fn(Option<DesktopAuthTokens>) + Send + Sync>;
pub type SignInErrorCallback = Arc<dyn Fn(String) + Send + Sync>;

pub struct LoopbackHandle {
    pub url: String,
    cancel: CancellationToken,
}

impl LoopbackHandle {
    pub fn close(&self) {
        self.cancel.cancel();
    }
}

async fn respond(stream: &mut tokio::net::TcpStream, status: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.shutdown().await;
}

pub async fn start_one_shot_loopback<F>(
    expected_path: &'static str,
    html_message: &'static str,
    on_callback: F,
) -> OrchResult<LoopbackHandle>
where
    F: FnOnce(HashMap<String, String>) + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| OrchError::internal(format!("Failed to bind loopback listener: {e}")))?;
    let port = listener
        .local_addr()
        .map_err(|e| OrchError::internal(format!("Failed to read loopback addr: {e}")))?
        .port();
    let url = format!("http://127.0.0.1:{port}{expected_path}");
    let cancel = CancellationToken::new();
    let cancelled = cancel.clone();

    tokio::spawn(async move {
        let deadline = tokio::time::sleep(LOOPBACK_TIMEOUT);
        tokio::pin!(deadline);
        loop {
            let accepted = tokio::select! {
                () = cancelled.cancelled() => return,
                () = &mut deadline => return,
                res = listener.accept() => res,
            };
            let Ok((mut stream, _)) = accepted else {
                return;
            };
            let mut buf = [0u8; 8192];
            let Ok(n) = stream.read(&mut buf).await else {
                continue;
            };
            let request = String::from_utf8_lossy(&buf[..n]);
            let mut request_line = request.lines().next().unwrap_or_default().split_whitespace();
            let (Some("GET"), Some(target)) = (request_line.next(), request_line.next()) else {
                respond(&mut stream, "405 Method Not Allowed", "").await;
                continue;
            };
            let Ok(parsed) = Url::parse(&format!("http://127.0.0.1{target}")) else {
                respond(&mut stream, "400 Bad Request", "").await;
                continue;
            };
            if parsed.path() != expected_path {
                respond(&mut stream, "404 Not Found", "").await;
                continue;
            }
            let body = format!(
                "<!doctype html><html><body style=\"font-family:system-ui;background:#0a0909;color:#e8e3df;display:grid;place-items:center;height:100vh;margin:0\"><p>{html_message}</p></body></html>"
            );
            respond(&mut stream, "200 OK", &body).await;
            on_callback(parsed.query_pairs().into_owned().collect());
            return;
        }
    });

    Ok(LoopbackHandle { url, cancel })
}

pub struct DesktopAuthVault {
    http: reqwest::Client,
    firebase_api_key: Option<&'static str>,
    stored: Mutex<Option<StoredVaultRecord>>,
    session_epoch: AtomicU64,
    refresh_lock: Mutex<()>,
    loopback: Mutex<Option<LoopbackHandle>>,
    on_tokens_changed: TokensChangedCallback,
    on_sign_in_error: SignInErrorCallback,
}

impl DesktopAuthVault {
    pub fn new(on_tokens_changed: TokensChangedCallback, on_sign_in_error: SignInErrorCallback) -> OrchResult<Self> {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| OrchError::internal(format!("Failed to build auth HTTP client: {e}")))?;
        Ok(Self {
            http,
            firebase_api_key: option_env!("FIREBASE_API_KEY").map(str::trim).filter(|s| !s.is_empty()),
            stored: Mutex::new(load_from_keyring()),
            session_epoch: AtomicU64::new(0),
            refresh_lock: Mutex::new(()),
            loopback: Mutex::new(None),
            on_tokens_changed,
            on_sign_in_error,
        })
    }

    #[must_use]
    pub fn cloud_api_url(&self) -> &'static str {
        DEFAULT_CLOUD_API_URL
    }

    fn api_key(&self) -> OrchResult<&'static str> {
        self.firebase_api_key
            .ok_or_else(|| OrchError::internal("This build has no FIREBASE_API_KEY; desktop sign-in is unavailable"))
    }

    fn epoch(&self) -> u64 {
        self.session_epoch.load(Ordering::SeqCst)
    }

    pub async fn get_tokens(&self) -> Option<DesktopAuthTokens> {
        self.stored.lock().await.as_ref().map(StoredVaultRecord::to_tokens)
    }

    pub async fn get_valid_id_token(&self) -> Option<String> {
        let current = self.stored.lock().await.clone()?;
        if current.is_fresh() {
            return Some(current.id_token);
        }
        self.refresh(false).await.map(|t| t.id_token)
    }

    async fn close_loopback(&self) {
        if let Some(prev) = self.loopback.lock().await.take() {
            prev.close();
        }
    }

    pub async fn start_sign_in_url(self: &Arc<Self>) -> OrchResult<String> {
        self.close_loopback().await;
        self.api_key()?;

        let pkce = create_pkce_pair()?;
        let expected_state = pkce.state;
        let verifier = pkce.verifier;
        let challenge = pkce.challenge;
        let epoch = self.epoch();

        let vault = Arc::clone(self);
        let state = expected_state.clone();
        let listener = start_one_shot_loopback(
            "/auth-callback",
            "Signed in to Orch. You can close this tab and return to the app.",
            move |params| {
                tokio::spawn(async move {
                    vault.loopback.lock().await.take();
                    if let Err(err) = vault.complete_sign_in(params, &state, verifier, epoch).await
                        && vault.epoch() == epoch
                    {
                        (vault.on_sign_in_error)(err.to_string());
                    }
                });
            },
        )
        .await?;

        let auth_url = build_auth_authorize_url(
            DEFAULT_WEB_APP_URL,
            &listener.url,
            &challenge,
            &expected_state,
            "desktop",
        )?;
        *self.loopback.lock().await = Some(listener);
        Ok(auth_url)
    }

    async fn complete_sign_in(
        &self,
        params: HashMap<String, String>,
        expected_state: &str,
        code_verifier: String,
        epoch: u64,
    ) -> OrchResult<()> {
        if let Some(err) = params.get("error").filter(|s| !s.is_empty()) {
            return Err(OrchError::unauthenticated(err.clone()));
        }
        let code = params.get("code").map(|s| s.trim()).filter(|s| !s.is_empty());
        let (Some(code), true) = (code, params.get("state").map(|s| s.trim()) == Some(expected_state)) else {
            return Err(OrchError::unauthenticated("Invalid authentication callback state"));
        };

        let exchanged =
            exchange_auth_code_with_server(&self.http, DEFAULT_CLOUD_API_URL, code, &code_verifier)
                .await?;
        let fb =
            sign_in_with_firebase_custom_token(&self.http, self.api_key()?, &exchanged.custom_token)
                .await?;

        if self.epoch() != epoch {
            return Ok(());
        }
        let record = StoredVaultRecord {
            refresh_token: fb.refresh_token,
            id_token: fb.id_token,
            expires_at: fb.expires_at_ms,
            user: AuthUserDto {
                id: exchanged.user.id,
                email: exchanged.user.email,
                display_name: exchanged.user.display_name,
                photo_url: exchanged.user.photo_url,
                phone_number: exchanged.user.phone_number,
            },
        };
        save_to_keyring(&record)?;
        self.session_epoch.fetch_add(1, Ordering::SeqCst);
        let tokens = record.to_tokens();
        *self.stored.lock().await = Some(record);
        (self.on_tokens_changed)(Some(tokens));
        Ok(())
    }

    pub async fn refresh(&self, force: bool) -> Option<DesktopAuthTokens> {
        let _guard = self.refresh_lock.lock().await;
        let current = self.stored.lock().await.clone()?;
        if !force && current.is_fresh() {
            return Some(current.to_tokens());
        }
        let api_key = self.api_key().ok()?;
        let epoch = self.epoch();

        match refresh_firebase_id_token(&self.http, api_key, &current.refresh_token).await {
            Ok(fb) => {
                if self.epoch() != epoch {
                    return self.get_tokens().await;
                }
                let next = StoredVaultRecord {
                    refresh_token: fb.refresh_token,
                    id_token: fb.id_token,
                    expires_at: fb.expires_at_ms,
                    user: current.user,
                };
                if let Err(err) = save_to_keyring(&next) {
                    tracing::warn!(error = %err, "refreshed tokens could not be saved to the keychain");
                }
                let tokens = next.to_tokens();
                *self.stored.lock().await = Some(next);
                (self.on_tokens_changed)(Some(tokens.clone()));
                Some(tokens)
            }
            Err(RefreshTokenError::Revoked) => {
                if self.epoch() == epoch {
                    self.session_epoch.fetch_add(1, Ordering::SeqCst);
                    delete_from_keyring();
                    *self.stored.lock().await = None;
                    (self.on_tokens_changed)(None);
                }
                None
            }
            Err(RefreshTokenError::Transient(msg)) => {
                tracing::warn!(error = msg, "transient token refresh failure");
                (current.expires_at > Utc::now().timestamp_millis()).then(|| current.to_tokens())
            }
        }
    }

    pub async fn clear(&self) {
        self.session_epoch.fetch_add(1, Ordering::SeqCst);
        self.close_loopback().await;
        delete_from_keyring();
        *self.stored.lock().await = None;
        (self.on_tokens_changed)(None);
    }
}

fn keyring_entry() -> OrchResult<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
        .map_err(|e| OrchError::internal(format!("OS keychain unavailable: {e}")))
}

fn load_from_keyring() -> Option<StoredVaultRecord> {
    let raw = match keyring_entry().and_then(|entry| {
        entry
            .get_password()
            .map_err(|e| OrchError::internal(e.to_string()))
    }) {
        Ok(raw) => raw,
        Err(err) => {
            tracing::info!(error = %err, "no stored desktop session");
            return None;
        }
    };
    serde_json::from_str::<PersistedVaultRecord>(&raw)
        .inspect_err(|err| tracing::warn!(error = %err, "stored desktop session is unreadable"))
        .ok()
        .map(|persisted| StoredVaultRecord {
            refresh_token: persisted.refresh_token,
            id_token: String::new(),
            expires_at: 0,
            user: persisted.user,
        })
}

fn save_to_keyring(record: &StoredVaultRecord) -> OrchResult<()> {
    let serialized = serde_json::to_string(&record.to_persisted())
        .map_err(|e| OrchError::internal(format!("Failed to serialize auth tokens: {e}")))?;
    keyring_entry()?
        .set_password(&serialized)
        .map_err(|e| OrchError::internal(format!("Failed to store tokens in OS keychain: {e}")))
}

fn delete_from_keyring() {
    match keyring_entry().map(|entry| entry.delete_credential()) {
        Ok(Ok(())) | Ok(Err(keyring::Error::NoEntry)) => {}
        Ok(Err(err)) => tracing::warn!(error = %err, "failed to delete the stored session"),
        Err(err) => tracing::warn!(error = %err, "failed to delete the stored session"),
    }
}

struct PkcePair {
    verifier: String,
    challenge: String,
    state: String,
}

struct FirebaseTokens {
    id_token: String,
    refresh_token: String,
    expires_at_ms: i64,
}

enum RefreshTokenError {
    Revoked,
    Transient(String),
}

fn random_urlsafe_b64(len: usize) -> OrchResult<String> {
    let mut bytes = vec![0u8; len];
    getrandom::fill(&mut bytes)
        .map_err(|e| OrchError::internal(format!("Random generation failed: {e}")))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn create_pkce_pair() -> OrchResult<PkcePair> {
    let verifier = random_urlsafe_b64(32)?;
    let state = random_urlsafe_b64(24)?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    Ok(PkcePair {
        verifier,
        challenge,
        state,
    })
}

fn build_auth_authorize_url(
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

async fn exchange_auth_code_with_server(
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
        return Err(OrchError::upstream(format!(
            "Auth exchange failed ({status})"
        )));
    }
    resp.json()
        .await
        .map_err(|e| OrchError::upstream(format!("Invalid exchange response: {e}")))
}

async fn sign_in_with_firebase_custom_token(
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

async fn refresh_firebase_id_token(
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
