use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use chrono::Utc;
use orch_client::auth_http::{
    RefreshTokenError, client_error_to_orch_error, exchange_auth_code_with_server,
    refresh_firebase_id_token, sign_in_with_firebase_custom_token,
};
use orch_client::pkce::{build_auth_authorize_url, create_pkce_pair};
use orch_protocol::{
    AuthUserDto, DEFAULT_CLOUD_API_URL, DEFAULT_WEB_APP_URL, DesktopAuthTokens, OrchError,
    OrchResult,
};
use serde::{Deserialize, Serialize};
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

        let pkce = create_pkce_pair().map_err(client_error_to_orch_error)?;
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
        )
        .map_err(client_error_to_orch_error)?;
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

        let exchanged = exchange_auth_code_with_server(&self.http, DEFAULT_CLOUD_API_URL, code, &code_verifier)
            .await
            .map_err(client_error_to_orch_error)?;
        let fb = sign_in_with_firebase_custom_token(&self.http, self.api_key()?, &exchanged.custom_token)
            .await
            .map_err(client_error_to_orch_error)?;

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
