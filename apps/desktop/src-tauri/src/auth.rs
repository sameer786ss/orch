use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::Utc;
use orch_protocol::{
    AuthExchangeRequest, AuthExchangeResponseDto, AuthUserDto, DEFAULT_CLOUD_API_URL, DEFAULT_WEB_APP_URL,
    DesktopAuthTokens, OrchError, OrchResult,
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
/// ID tokens are refreshed this long before they expire.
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

fn random_b64(len: usize) -> OrchResult<String> {
    let mut bytes = vec![0u8; len];
    getrandom::fill(&mut bytes).map_err(|e| OrchError::internal(format!("System randomness unavailable: {e}")))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

async fn respond(stream: &mut tokio::net::TcpStream, status: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// Serves one `GET {expected_path}` on a random loopback port, then passes its query to `on_callback`.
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

/// Firebase session for the desktop app, persisted in the OS keychain.
pub struct DesktopAuthVault {
    http: reqwest::Client,
    firebase_api_key: Option<&'static str>,
    stored: Mutex<Option<StoredVaultRecord>>,
    /// Bumped on every sign-in and sign-out so stale async completions are discarded.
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

    /// Opens the loopback callback listener and returns the browser sign-in URL (PKCE + state).
    pub async fn start_sign_in_url(self: &Arc<Self>) -> OrchResult<String> {
        self.close_loopback().await;
        self.api_key()?;

        let verifier = random_b64(32)?;
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let expected_state = random_b64(16)?;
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

        let mut url = Url::parse(&format!("{DEFAULT_WEB_APP_URL}/signin"))
            .map_err(|e| OrchError::internal(format!("Invalid web app URL: {e}")))?;
        url.query_pairs_mut()
            .append_pair("platform", "desktop")
            .append_pair("redirect_uri", &listener.url)
            .append_pair("code_challenge", &challenge)
            .append_pair("state", &expected_state);
        *self.loopback.lock().await = Some(listener);
        Ok(url.to_string())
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

        let resp = self
            .http
            .post(format!("{DEFAULT_CLOUD_API_URL}/v1/auth/exchange"))
            .json(&AuthExchangeRequest {
                code: code.to_string(),
                code_verifier,
            })
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Auth exchange failed: {e}")))?;
        if !resp.status().is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(OrchError::unauthenticated(format!("Auth exchange rejected: {text}")));
        }
        let exchanged: AuthExchangeResponseDto = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid exchange response: {e}")))?;
        let (id_token, refresh_token, expires_at) =
            sign_in_with_custom_token(&self.http, self.api_key()?, &exchanged.custom_token).await?;

        // A sign-out or newer sign-in happened meanwhile.
        if self.epoch() != epoch {
            return Ok(());
        }
        let record = StoredVaultRecord {
            refresh_token,
            id_token,
            expires_at,
            user: exchanged.user,
        };
        save_to_keyring(&record)?;
        self.session_epoch.fetch_add(1, Ordering::SeqCst);
        let tokens = record.to_tokens();
        *self.stored.lock().await = Some(record);
        (self.on_tokens_changed)(Some(tokens));
        Ok(())
    }

    /// Refreshes the ID token when it is about to expire (or always, with `force`).
    pub async fn refresh(&self, force: bool) -> Option<DesktopAuthTokens> {
        let _guard = self.refresh_lock.lock().await;
        let current = self.stored.lock().await.clone()?;
        if !force && current.is_fresh() {
            return Some(current.to_tokens());
        }
        let api_key = self.api_key().ok()?;
        let epoch = self.epoch();

        match refresh_id_token(&self.http, api_key, &current.refresh_token).await {
            Ok((id_token, refresh_token, expires_at)) => {
                if self.epoch() != epoch {
                    return self.get_tokens().await;
                }
                let next = StoredVaultRecord {
                    refresh_token,
                    id_token,
                    expires_at,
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
            Err(RefreshError::Revoked) => {
                if self.epoch() == epoch {
                    self.session_epoch.fetch_add(1, Ordering::SeqCst);
                    delete_from_keyring();
                    *self.stored.lock().await = None;
                    (self.on_tokens_changed)(None);
                }
                None
            }
            Err(RefreshError::Transient(msg)) => {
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

/// Firebase sends `expiresIn` as a string of seconds.
fn expires_at_ms(raw: Option<&str>) -> Option<i64> {
    let secs = raw?.parse::<i64>().ok().filter(|&n| n > 0)?;
    Some(Utc::now().timestamp_millis() + secs * 1000)
}

fn str_field<'a>(body: &'a Value, key: &str) -> Option<&'a str> {
    body.get(key).and_then(Value::as_str)
}

async fn sign_in_with_custom_token(
    http: &reqwest::Client,
    api_key: &str,
    custom_token: &str,
) -> OrchResult<(String, String, i64)> {
    let resp = http
        .post("https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken")
        .query(&[("key", api_key)])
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
        expires_at_ms(str_field(&body, "expiresIn")),
    ) {
        (Some(id), Some(refresh), Some(expires_at)) => Ok((id.to_string(), refresh.to_string(), expires_at)),
        _ => Err(OrchError::upstream("Firebase sign-in response is missing tokens")),
    }
}

enum RefreshError {
    Revoked,
    Transient(String),
}

async fn refresh_id_token(
    http: &reqwest::Client,
    api_key: &str,
    refresh_token: &str,
) -> Result<(String, String, i64), RefreshError> {
    let resp = http
        .post("https://securetoken.googleapis.com/v1/token")
        .query(&[("key", api_key)])
        .form(&[("grant_type", "refresh_token"), ("refresh_token", refresh_token)])
        .send()
        .await
        .map_err(|e| RefreshError::Transient(e.to_string()))?;
    let status = resp.status();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| RefreshError::Transient(e.to_string()))?;
    if !status.is_success() {
        let code = body.pointer("/error/message").and_then(Value::as_str).unwrap_or_default();
        let revoked = ["INVALID_REFRESH_TOKEN", "TOKEN_EXPIRED", "USER_DISABLED", "USER_NOT_FOUND"]
            .iter()
            .any(|c| code.contains(c));
        if status.as_u16() == 400 && revoked {
            return Err(RefreshError::Revoked);
        }
        return Err(RefreshError::Transient(format!("Token refresh failed ({status}): {code}")));
    }
    match (
        str_field(&body, "id_token"),
        str_field(&body, "refresh_token"),
        expires_at_ms(str_field(&body, "expires_in")),
    ) {
        (Some(id), Some(refresh), Some(expires_at)) => Ok((id.to_string(), refresh.to_string(), expires_at)),
        _ => Err(RefreshError::Transient("Token refresh response is missing tokens".to_string())),
    }
}
