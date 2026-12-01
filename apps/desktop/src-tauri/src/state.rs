use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use arc_swap::ArcSwapOption;
use notify::RecursiveMode;
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, Debouncer};
use orch_client_core::auth::PkceChallenge;
use orch_client_core::error::ClientError;
use orch_client_core::http::OrchHttpClient;
use orch_client_core::reducer::{SessionEpoch, SessionLogState};
use orch_client_core::terminal::TerminalManager;
use orch_engine::error::{AppError, AppResult};
use orch_engine::util::now_secs;
use orch_runtime_local::{GatewayLlmProvider, LocalBlobStore, SqliteMemory};
use orchd::{serve_local, LocalOrchBackend, LocalServerHandle};
use parking_lot::Mutex;
use secrecy::{ExposeSecret, SecretString};
use tauri::{Emitter, Manager};
use tokio_util::sync::CancellationToken;

use crate::auth;
use crate::config;
use crate::dictation::DictationHandle;
use crate::types::LocalOrchdInfo;

pub use orch_runtime_local::TokenHandle;

pub fn map_core_err(err: ClientError) -> AppError {
    if err.is_conflict() {
        return AppError::RunConflict;
    }
    if let Some(status) = err.status {
        let app_err = AppError::Gateway { status, body: err.message };
        let expected_limit = err.code.as_deref() == Some("BUDGET_EXCEEDED");
        if status >= 500 || (status == 429 && !expected_limit) {
            sentry::capture_error(&app_err);
        }
        return app_err;
    }
    AppError::other(err.message)
}

pub fn require_token_handle(token: &TokenHandle) -> AppResult<SecretString> {
    token
        .load_full()
        .filter(|t| !t.expose_secret().is_empty())
        .map(|t| t.as_ref().clone())
        .ok_or(AppError::NoToken)
}

pub fn require_token_str(token: &TokenHandle) -> AppResult<String> {
    Ok(require_token_handle(token)?.expose_secret().to_string())
}

struct SignInAttempt {
    started: Instant,
    pkce: PkceChallenge,
}

pub struct AppState {
    pub token: TokenHandle,
    pub data_dir: PathBuf,
    pub core: OrchHttpClient,
    pub local_core: OrchHttpClient,
    pub local_backend: Arc<LocalOrchBackend>,
    pub local_server: LocalServerHandle,
    pub session_epoch: SessionEpoch,
    pub session_state: Mutex<SessionLogState>,
    pub stream_cancel: Mutex<Option<CancellationToken>>,
    pub cloud_events_cancel: Mutex<Option<CancellationToken>>,
    pub local_events_cancel: Mutex<Option<CancellationToken>>,
    pub terminals: TerminalManager,
    pub dictation: Mutex<Option<DictationHandle>>,
    current_user_id: ArcSwapOption<String>,
    sign_in: Mutex<Option<SignInAttempt>>,
    pub sign_in_lock: tokio::sync::Semaphore,
    last_callback: Mutex<Option<(String, Instant)>>,
    token_refresh_lock: tokio::sync::Semaphore,
    app_handle: ArcSwapOption<tauri::AppHandle>,
    workspace_watcher: Mutex<Option<Debouncer<notify::RecommendedWatcher>>>,
}

impl AppState {
    pub async fn new(data_dir: &Path) -> AppResult<Self> {
        let db_path = data_dir.join("Orch.db");
        let blobs_dir = data_dir.join("blobs");
        let _ = std::fs::create_dir_all(&blobs_dir);
        let raw_scratch_dir = data_dir.join("scratch");
        let _ = std::fs::create_dir_all(&raw_scratch_dir);
        if !raw_scratch_dir.join(".git").exists() {
            let _ = std::process::Command::new("git")
                .args(["init", "-q"])
                .current_dir(&raw_scratch_dir)
                .output();
        }
        let token: TokenHandle = Arc::new(ArcSwapOption::empty());
        let gateway_url = config::gcp_functions_url().to_string();
        let core = OrchHttpClient::new(&gateway_url).map_err(map_core_err)?;
        let memory = SqliteMemory::open(&db_path).await?;
        let blobs = LocalBlobStore::new(blobs_dir);
        let llm = GatewayLlmProvider::new(gateway_url.clone(), token.clone());
        let shutdown = CancellationToken::new();
        let local_backend = Arc::new(LocalOrchBackend::new(memory, blobs, llm, shutdown));
        let local_server = serve_local(local_backend.clone()).await.map_err(|e| {
            tracing::error!(error = %e, "failed to start local runtime");
            AppError::other("Failed to start local workspace runtime")
        })?;
        let local_core = OrchHttpClient::with_orchd(&gateway_url, &local_server.base_url)
            .map_err(map_core_err)?;

        Ok(Self {
            token,
            data_dir: data_dir.to_path_buf(),
            core,
            local_core,
            local_backend,
            local_server,
            session_epoch: SessionEpoch::default(),
            session_state: Mutex::new(SessionLogState::default()),
            stream_cancel: Mutex::new(None),
            cloud_events_cancel: Mutex::new(None),
            local_events_cancel: Mutex::new(None),
            terminals: TerminalManager::new(),
            dictation: Mutex::new(None),
            current_user_id: ArcSwapOption::empty(),
            sign_in: Mutex::new(None),
            sign_in_lock: tokio::sync::Semaphore::new(1),
            last_callback: Mutex::new(None),
            token_refresh_lock: tokio::sync::Semaphore::new(1),
            app_handle: ArcSwapOption::empty(),
            workspace_watcher: Mutex::new(None),
        })
    }

    pub fn scratch_dir(&self) -> PathBuf {
        let raw = self.data_dir.join("scratch");
        let _ = std::fs::create_dir_all(&raw);
        dunce::canonicalize(&raw).unwrap_or(raw)
    }

    pub fn local_orchd_info(&self) -> LocalOrchdInfo {
        LocalOrchdInfo {
            base_url: self.local_server.base_url.clone(),
            token: self.local_server.token.clone(),
            gateway_base_url: config::gcp_functions_url().to_string(),
            scratch_dir: self.scratch_dir().to_string_lossy().into_owned(),
        }
    }

    pub fn set_app_handle(&self, handle: tauri::AppHandle) {
        self.app_handle.store(Some(Arc::new(handle)));
        self.watch_local_dir(Some(self.scratch_dir()));
    }

    pub fn watch_local_dir(&self, local_root: Option<PathBuf>) {
        let mut slot = self.workspace_watcher.lock();
        *slot = None;
        let (Some(root), Some(handle)) = (local_root, self.app_handle.load_full()) else {
            return;
        };
        let file_cache = self.local_backend.file_index_cache.clone();
        let app = (*handle).clone();
        let watcher = new_debouncer(
            Duration::from_millis(500),
            move |res: DebounceEventResult| {
                if let Ok(events) = res {
                    let relevant = events.iter().any(|ev| {
                        !ev.path.components().any(|c| {
                            matches!(
                                c.as_os_str().to_string_lossy().as_ref(),
                                ".git" | "node_modules" | "target" | ".next" | "dist"
                            )
                        })
                    });
                    if relevant {
                        file_cache.invalidate_all();
                        let _ = app.emit("workspace-files-changed", ());
                    }
                }
            },
        );
        match watcher {
            Ok(mut debouncer) => {
                if let Err(err) = debouncer.watcher().watch(&root, RecursiveMode::Recursive) {
                    tracing::warn!(error = %err, path = %root.display(), "failed to watch local workspace");
                } else {
                    *slot = Some(debouncer);
                }
            }
            Err(err) => {
                tracing::warn!(error = %err, "failed to create workspace file watcher");
            }
        }
    }

    pub fn access_token(&self) -> Option<SecretString> {
        self.token
            .load_full()
            .filter(|t| !t.expose_secret().is_empty())
            .map(|t| t.as_ref().clone())
    }

    pub fn require_token_str(&self) -> AppResult<String> {
        require_token_str(&self.token)
    }

    pub fn set_secret_token(&self, token: Option<SecretString>) {
        self.token.store(
            token
                .filter(|t| !t.expose_secret().is_empty())
                .map(Arc::new),
        );
    }

    pub fn set_token(&self, token: Option<String>) {
        self.set_secret_token(token.map(SecretString::from));
    }

    pub fn current_user_id(&self) -> Option<String> {
        self.current_user_id.load_full().map(|u| u.as_ref().clone())
    }

    pub fn set_authenticated_user(&self, uid: &str) {
        self.current_user_id.store(Some(Arc::new(uid.to_string())));
        sentry::configure_scope(|scope| {
            scope.set_user(Some(sentry::User {
                id: Some(uid.to_string()),
                ..Default::default()
            }));
        });
    }

    pub async fn complete_sign_in(&self, id_token: SecretString, profile: &auth::UserProfile) {
        self.set_secret_token(Some(id_token));
        self.set_authenticated_user(&profile.id);
        auth::save_cached_user_async(self.data_dir.clone(), profile.clone()).await;
    }

    pub fn cancel_all_streams(&self) {
        self.session_epoch.next();
        for slot in [&self.stream_cancel, &self.cloud_events_cancel, &self.local_events_cancel] {
            if let Some(cancel) = slot.lock().take() {
                cancel.cancel();
            }
        }
    }

    pub async fn sign_out(&self) {
        self.cancel_all_streams();
        self.session_state.lock().reset();
        self.set_secret_token(None);
        self.current_user_id.store(None);
        *self.sign_in.lock() = None;
        if let Some(handle) = self.dictation.lock().take() {
            handle.cancel();
        }
        sentry::configure_scope(|scope| scope.set_user(None));
        auth::clear_tokens_async().await;
        auth::clear_cached_user_async(self.data_dir.clone()).await;
    }

    pub fn mark_sign_in_started(&self, pkce: PkceChallenge) {
        *self.sign_in.lock() = Some(SignInAttempt {
            started: Instant::now(),
            pkce,
        });
    }

    pub fn consume_sign_in_window(&self) -> Option<PkceChallenge> {
        let mut slot = self.sign_in.lock();
        let attempt = slot.take()?;
        (attempt.started.elapsed() <= Duration::from_secs(config::SIGN_IN_WINDOW_SECS))
            .then_some(attempt.pkce)
    }

    pub fn is_recent_auth_callback(&self, raw_url: &str) -> bool {
        self.last_callback
            .lock()
            .as_ref()
            .is_some_and(|(u, at)| u == raw_url && at.elapsed() < Duration::from_secs(10))
    }

    pub fn mark_recent_auth_callback(&self, raw_url: &str) {
        *self.last_callback.lock() = Some((raw_url.to_string(), Instant::now()));
    }

    fn token_is_fresh(token: &str) -> bool {
        auth::jwt_expiry(token)
            .is_some_and(|exp| exp.saturating_sub(now_secs()) > config::TOKEN_REFRESH_SKEW_SECS)
    }

    pub async fn ensure_fresh_token(&self) -> AppResult<()> {
        if self.access_token().is_some_and(|t| Self::token_is_fresh(t.expose_secret())) {
            return Ok(());
        }
        let _guard = self
            .token_refresh_lock
            .acquire()
            .await
            .map_err(|e| AppError::other(e.to_string()))?;
        if self.access_token().is_some_and(|t| Self::token_is_fresh(t.expose_secret())) {
            return Ok(());
        }
        let refresh_token = auth::load_refresh_token_async().await?.ok_or(AppError::NoToken)?;
        let session = auth::refresh_session(refresh_token.expose_secret()).await?;
        if let Some(rt) = session.refresh_token.as_ref() {
            if rt.expose_secret() != refresh_token.expose_secret() {
                auth::save_refresh_token_async(rt.expose_secret()).await?;
            }
        }
        self.set_secret_token(Some(session.access_token.clone()));
        if let Some(user) = session.user.as_ref() {
            self.set_authenticated_user(&user.id);
        } else if let Some(uid) = auth::jwt_user_id(session.access_token.expose_secret()) {
            self.set_authenticated_user(&uid);
        } else if let Some(cached) = auth::load_cached_user_async(self.data_dir.clone()).await {
            self.set_authenticated_user(&cached.id);
        }
        Ok(())
    }

    pub fn spawn_background_loops(app: tauri::AppHandle) {
        tauri::async_runtime::spawn(async move {
            let interval = Duration::from_secs(config::TOKEN_REFRESH_CHECK_INTERVAL_SECS);
            loop {
                tokio::time::sleep(interval).await;
                let state = app.state::<AppState>();
                if state.current_user_id().is_none() {
                    continue;
                }
                if let Err(e) = state.ensure_fresh_token().await {
                    if e.is_fatal_auth() {
                        sentry::capture_error(&e);
                        state.sign_out().await;
                        let _ = app.emit(
                            "auth-changed",
                            serde_json::json!({
                                "user": null,
                                "error": "Your session expired. Sign in again to continue."
                            }),
                        );
                    } else {
                        tracing::warn!(error = %e, "token refresh failed and will be retried");
                        sentry::capture_error(&e);
                    }
                }
            }
        });
    }

    pub fn shutdown(&self) {
        *self.workspace_watcher.lock() = None;
        self.cancel_all_streams();
        self.local_server.shutdown.cancel();
        self.local_backend.commands.kill_all();
        if let Some(handle) = self.dictation.lock().take() {
            handle.cancel();
        }
    }
}
