use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::Utc;
use orch_protocol::{
    AuthExchangeResponseDto, AuthUserDto, DEFAULT_CLOUD_API_URL, DEFAULT_WEB_APP_URL,
    DesktopAuthTokens, OrchError, OrchResult,
};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, Notify};
use tokio_util::sync::CancellationToken;
use url::Url;

const KEYRING_SERVICE: &str = "dev.orch.desktop";
const KEYRING_ACCOUNT: &str = "auth_tokens";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredVaultRecord {
    refresh_token: String,
    id_token: String,
    expires_at: i64,
    user: AuthUserDto,
}

impl StoredVaultRecord {
    fn to_tokens(&self) -> DesktopAuthTokens {
        DesktopAuthTokens {
            id_token: self.id_token.clone(),
            expires_at: self.expires_at,
            user: self.user.clone(),
        }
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
    let cancel_task = cancel.clone();

    tokio::spawn(async move {
        let mut cb_opt = Some(on_callback);
        let timeout = tokio::time::sleep(Duration::from_secs(10 * 60));
        tokio::pin!(timeout);

        loop {
            let accept_res = tokio::select! {
                _ = cancel_task.cancelled() => break,
                _ = &mut timeout => break,
                res = listener.accept() => res,
            };
            let Ok((mut stream, _)) = accept_res else {
                break;
            };
            let mut buf = [0u8; 8192];
            let Ok(n) = stream.read(&mut buf).await else {
                continue;
            };
            if n == 0 {
                continue;
            }
            let req_text = String::from_utf8_lossy(&buf[..n]);
            let first_line = req_text.lines().next().unwrap_or("");
            let mut parts = first_line.split_whitespace();
            let method = parts.next().unwrap_or("");
            let target = parts.next().unwrap_or("/");

            if method != "GET" {
                let _ = stream
                    .write_all(b"HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\n\r\n")
                    .await;
                continue;
            }

            let Ok(parsed) = Url::parse(&format!("http://127.0.0.1{target}")) else {
                let _ = stream
                    .write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n")
                    .await;
                continue;
            };

            if parsed.path() != expected_path {
                let _ = stream
                    .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")
                    .await;
                continue;
            }

            let params: HashMap<String, String> = parsed.query_pairs().into_owned().collect();
            let body = format!(
                "<!doctype html><html><body style=\"font-family:system-ui;background:#0a0909;color:#e8e3df;display:grid;place-items:center;height:100vh;margin:0\"><p>{html_message}</p></body></html>"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes()).await;
            let _ = stream.shutdown().await;

            if let Some(cb) = cb_opt.take() {
                cb(params);
            }
            break;
        }
    });

    Ok(LoopbackHandle { url, cancel })
}

#[derive(Clone)]
pub struct DesktopAuthVault {
    http: reqwest::Client,
    firebase_api_key: Option<String>,
    cloud_api_url: String,
    web_app_url: String,
    stored: Arc<Mutex<Option<StoredVaultRecord>>>,
    session_epoch: Arc<AtomicU64>,
    refresh_lock: Arc<Mutex<()>>,
    loopback: Arc<Mutex<Option<LoopbackHandle>>>,
    on_tokens_changed: TokensChangedCallback,
    on_sign_in_error: SignInErrorCallback,
    _ready_notify: Arc<Notify>,
}

impl DesktopAuthVault {
    pub fn new(
        on_tokens_changed: TokensChangedCallback,
        on_sign_in_error: SignInErrorCallback,
    ) -> OrchResult<Self> {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| OrchError::internal(format!("Failed to build auth HTTP client: {e}")))?;

        let api_key = std::env::var("FIREBASE_API_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let initial = load_from_keyring();

        Ok(Self {
            http,
            firebase_api_key: api_key,
            cloud_api_url: DEFAULT_CLOUD_API_URL.to_string(),
            web_app_url: DEFAULT_WEB_APP_URL.to_string(),
            stored: Arc::new(Mutex::new(initial)),
            session_epoch: Arc::new(AtomicU64::new(0)),
            refresh_lock: Arc::new(Mutex::new(())),
            loopback: Arc::new(Mutex::new(None)),
            on_tokens_changed,
            on_sign_in_error,
            _ready_notify: Arc::new(Notify::new()),
        })
    }

    #[must_use]
    pub fn cloud_api_url(&self) -> &str {
        &self.cloud_api_url
    }

    fn require_api_key(&self) -> OrchResult<&str> {
        self.firebase_api_key
            .as_deref()
            .ok_or_else(|| OrchError::internal("Missing FIREBASE_API_KEY for desktop auth"))
    }

    pub async fn get_tokens(&self) -> Option<DesktopAuthTokens> {
        self.stored.lock().await.as_ref().map(StoredVaultRecord::to_tokens)
    }

    pub async fn get_valid_id_token(&self) -> Option<String> {
        let existing = self.stored.lock().await.clone()?;
        let now_ms = Utc::now().timestamp_millis();
        if existing.expires_at - now_ms >= 60_000 {
            return Some(existing.id_token);
        }
        self.refresh(false).await.map(|t| t.id_token)
    }

    pub async fn close_loopback(&self) {
        if let Some(prev) = self.loopback.lock().await.take() {
            prev.close();
        }
    }

    pub async fn start_sign_in_url(self: &Arc<Self>) -> OrchResult<String> {
        self.close_loopback().await;
        let _ = self.require_api_key()?;

        let mut verifier_bytes = [0u8; 32];
        rand::rng().fill_bytes(&mut verifier_bytes);
        let verifier = URL_SAFE_NO_PAD.encode(verifier_bytes);
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));

        let mut state_bytes = [0u8; 16];
        rand::rng().fill_bytes(&mut state_bytes);
        let expected_state = URL_SAFE_NO_PAD.encode(state_bytes);
        let epoch_at_start = self.session_epoch.load(Ordering::SeqCst);

        let vault_cb = Arc::clone(self);
        let state_cb = expected_state.clone();
        let verifier_cb = verifier.clone();

        let listener = start_one_shot_loopback(
            "/auth-callback",
            "Signed in to Orch. You can close this tab and return to the app.",
            move |params| {
                tokio::spawn(async move {
                    let _ = vault_cb.loopback.lock().await.take();
                    vault_cb
                        .complete_loopback_callback(
                            params,
                            state_cb,
                            verifier_cb,
                            epoch_at_start,
                        )
                        .await;
                });
            },
        )
        .await?;

        let callback_url = listener.url.clone();
        *self.loopback.lock().await = Some(listener);

        let mut url = Url::parse(&format!("{}/signin", self.web_app_url))
            .map_err(|e| OrchError::internal(format!("Invalid web app URL: {e}")))?;
        url.query_pairs_mut()
            .append_pair("platform", "desktop")
            .append_pair("redirect_uri", &callback_url)
            .append_pair("code_challenge", &challenge)
            .append_pair("state", &expected_state);

        Ok(url.to_string())
    }

    async fn complete_loopback_callback(
        &self,
        params: HashMap<String, String>,
        expected_state: String,
        verifier: String,
        epoch_at_start: u64,
    ) {
        let res: OrchResult<()> = async {
            if self.session_epoch.load(Ordering::SeqCst) != epoch_at_start {
                return Ok(());
            }
            if let Some(err_msg) = params.get("error").filter(|s| !s.is_empty()) {
                return Err(OrchError::unauthenticated(err_msg.clone()));
            }
            let code = params
                .get("code")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty());
            let returned_state = params.get("state").map(|s| s.trim());
            if code.is_none() || returned_state != Some(expected_state.as_str()) {
                return Err(OrchError::unauthenticated(
                    "Invalid authentication callback state",
                ));
            }
            let code = code.unwrap_or_default();

            let resp = self
                .http
                .post(format!("{}/v1/auth/exchange", self.cloud_api_url))
                .json(&json!({ "code": code, "codeVerifier": verifier }))
                .send()
                .await
                .map_err(|e| OrchError::upstream(format!("Auth exchange failed: {e}")))?;

            if !resp.status().is_success() {
                let txt = resp.text().await.unwrap_or_default();
                return Err(OrchError::unauthenticated(format!(
                    "Auth exchange rejected: {txt}"
                )));
            }
            let exchanged: AuthExchangeResponseDto = resp
                .json()
                .await
                .map_err(|e| OrchError::upstream(format!("Invalid exchange response: {e}")))?;

            if self.session_epoch.load(Ordering::SeqCst) != epoch_at_start {
                return Ok(());
            }

            let api_key = self.require_api_key()?;
            let (id_token, refresh_token, expires_at) =
                sign_in_with_custom_token_rest(&self.http, api_key, &exchanged.custom_token).await?;

            if self.session_epoch.load(Ordering::SeqCst) != epoch_at_start {
                return Ok(());
            }

            let record = StoredVaultRecord {
                refresh_token,
                id_token,
                expires_at,
                user: exchanged.user,
            };
            self.session_epoch.fetch_add(1, Ordering::SeqCst);
            save_to_keyring(&record)?;
            let tokens = record.to_tokens();
            *self.stored.lock().await = Some(record);
            (self.on_tokens_changed)(Some(tokens));
            Ok(())
        }
        .await;

        if let Err(err) = res
            && self.session_epoch.load(Ordering::SeqCst) == epoch_at_start
        {
            (self.on_sign_in_error)(err.to_string());
        }
    }

    pub async fn refresh(&self, force: bool) -> Option<DesktopAuthTokens> {
        let _lock = self.refresh_lock.lock().await;
        let current = self.stored.lock().await.clone()?;
        let now_ms = Utc::now().timestamp_millis();
        if !force && current.expires_at - now_ms >= 60_000 {
            return Some(current.to_tokens());
        }

        let epoch_at_start = self.session_epoch.load(Ordering::SeqCst);
        let Ok(api_key) = self.require_api_key() else {
            return None;
        };

        match refresh_id_token_rest(&self.http, api_key, &current.refresh_token).await {
            Ok((id_token, refresh_token, expires_at)) => {
                if self.session_epoch.load(Ordering::SeqCst) != epoch_at_start {
                    return self.get_tokens().await;
                }
                let next = StoredVaultRecord {
                    refresh_token,
                    id_token,
                    expires_at,
                    user: current.user,
                };
                if save_to_keyring(&next).is_err() {
                    return Some(next.to_tokens());
                }
                let tokens = next.to_tokens();
                *self.stored.lock().await = Some(next);
                (self.on_tokens_changed)(Some(tokens.clone()));
                Some(tokens)
            }
            Err(RefreshError::Revoked) => {
                if self.session_epoch.load(Ordering::SeqCst) == epoch_at_start {
                    self.session_epoch.fetch_add(1, Ordering::SeqCst);
                    delete_from_keyring();
                    *self.stored.lock().await = None;
                    (self.on_tokens_changed)(None);
                }
                None
            }
            Err(RefreshError::Transient(msg)) => {
                tracing::warn!(error = msg, "transient token refresh failure");
                if current.expires_at <= Utc::now().timestamp_millis() {
                    None
                } else {
                    Some(current.to_tokens())
                }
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

fn load_from_keyring() -> Option<StoredVaultRecord> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT).ok()?;
    let raw = entry.get_password().ok()?;
    serde_json::from_str(&raw).ok()
}

fn save_to_keyring(record: &StoredVaultRecord) -> OrchResult<()> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
        .map_err(|e| OrchError::internal(format!("OS keychain unavailable: {e}")))?;
    let serialized = serde_json::to_string(record)
        .map_err(|e| OrchError::internal(format!("Failed to serialize auth tokens: {e}")))?;
    entry
        .set_password(&serialized)
        .map_err(|e| OrchError::internal(format!("Failed to store tokens in OS keychain: {e}")))
}

fn delete_from_keyring() {
    if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT) {
        let _ = entry.delete_credential();
    }
}

fn parse_expires_at(expires_in_raw: Option<&str>) -> i64 {
    let secs = expires_in_raw
        .and_then(|s| s.parse::<i64>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(3600);
    Utc::now().timestamp_millis() + secs * 1000
}

async fn sign_in_with_custom_token_rest(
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

    let id_token = body.get("idToken").and_then(Value::as_str);
    let refresh_token = body.get("refreshToken").and_then(Value::as_str);
    if !status.is_success() || id_token.is_none() || refresh_token.is_none() {
        let msg = body
            .pointer("/error/message")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("Firebase sign-in failed ({status})"));
        return Err(OrchError::unauthenticated(msg));
    }

    Ok((
        id_token.unwrap_or_default().to_string(),
        refresh_token.unwrap_or_default().to_string(),
        parse_expires_at(body.get("expiresIn").and_then(Value::as_str)),
    ))
}

enum RefreshError {
    Revoked,
    Transient(String),
}

async fn refresh_id_token_rest(
    http: &reqwest::Client,
    api_key: &str,
    refresh_token: &str,
) -> Result<(String, String, i64), RefreshError> {
    let resp = http
        .post("https://securetoken.googleapis.com/v1/token")
        .query(&[("key", api_key)])
        .form(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
        ])
        .send()
        .await
        .map_err(|e| RefreshError::Transient(e.to_string()))?;

    let status = resp.status();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| RefreshError::Transient(e.to_string()))?;

    let id_token = body.get("id_token").and_then(Value::as_str);
    let new_refresh = body.get("refresh_token").and_then(Value::as_str);
    if !status.is_success() || id_token.is_none() || new_refresh.is_none() {
        let code = body
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("");
        if status.as_u16() == 400
            && (code.contains("INVALID_REFRESH_TOKEN")
                || code.contains("TOKEN_EXPIRED")
                || code.contains("USER_DISABLED")
                || code.contains("USER_NOT_FOUND"))
        {
            return Err(RefreshError::Revoked);
        }
        return Err(RefreshError::Transient(if code.is_empty() {
            format!("Token refresh failed ({status})")
        } else {
            code.to_string()
        }));
    }

    Ok((
        id_token.unwrap_or_default().to_string(),
        new_refresh.unwrap_or_default().to_string(),
        parse_expires_at(body.get("expires_in").and_then(Value::as_str)),
    ))
}
