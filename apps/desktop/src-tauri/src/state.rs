use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use arc_swap::ArcSwapOption;
use dashmap::DashMap;
use moka::future::Cache;
use notify::RecursiveMode;
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, Debouncer};
use orch_client_core::error::ClientError;
use orch_client_core::http::OrchHttpClient;
use orch_client_core::reducer::{SessionEpoch, SessionLogState};
use orch_protocol::models::{BootstrapResponse, ClientLimits, ModelInfo};
use orchharness::backend::local_fs::CommandManager;
use orchharness::connectors::ConnectorManager;
use orchharness::error::{AppError, AppResult};
use orchharness::util::now_secs;
use parking_lot::Mutex;
use secrecy::{ExposeSecret, SecretString};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use tauri::{Emitter, Manager};
use tokio_util::sync::CancellationToken;

use crate::auth;
use crate::cloud::CloudWorkspace;
use crate::config;
use crate::connectors::new_connector_manager;
use crate::dictation::DictationHandle;
use crate::fsapi::FileEntry;
use crate::llm::ChatClient;
use crate::persistence::SqliteMemory;
use crate::workspace::Workspace;

pub type TokenHandle = Arc<ArcSwapOption<SecretString>>;

#[derive(Debug, Clone, Default)]
pub struct ModelCatalog {
    entries: HashMap<String, ModelInfo>,
}

impl ModelCatalog {
    pub fn from_list(models: Vec<ModelInfo>) -> Self {
        let entries: HashMap<String, ModelInfo> = models
            .into_iter()
            .map(|model| (model.id.clone(), model))
            .collect();
        Self { entries }
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn resolve(&self, key: &str) -> Option<&ModelInfo> {
        self.entries.get(key)
    }
}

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
        .filter(|token| !token.expose_secret().is_empty())
        .map(|token| token.as_ref().clone())
        .ok_or(AppError::NoToken)
}

pub fn require_token_str(token: &TokenHandle) -> AppResult<String> {
    Ok(require_token_handle(token)?.expose_secret().to_string())
}

pub struct RunHandle {
    pub run_id: String,
    pub cancel: CancellationToken,
    pub workspace: Option<Workspace>,
    pub owner_id: String,
}

struct SignInAttempt {
    started: Instant,
    session_id: Option<String>,
}

pub struct RunGuard<'a> {
    state: &'a AppState,
    session_id: String,
    run_id: String,
}

impl RunGuard<'_> {
    pub fn run_id(&self) -> &str {
        &self.run_id
    }
}

impl Drop for RunGuard<'_> {
    fn drop(&mut self) {
        self.state.finish_run(&self.session_id, &self.run_id);
    }
}

pub struct AppState {
    pub token: TokenHandle,
    pub workspace: ArcSwapOption<Workspace>,
    pub data_dir: PathBuf,
    pub core: OrchHttpClient,
    pub catalog: ArcSwapOption<ModelCatalog>,
    pub limits: ArcSwapOption<ClientLimits>,
    pub session_epoch: SessionEpoch,
    pub session_state: Mutex<SessionLogState>,
    pub memory: SqliteMemory,
    pub runs: DashMap<String, RunHandle>,
    pub dictation: Mutex<Option<DictationHandle>>,
    pub terminals: Arc<Mutex<HashMap<String, crate::terminal::TerminalSession>>>,
    pub command_manager: Arc<CommandManager>,
    pub connector_manager: Arc<ConnectorManager>,
    current_user_id: ArcSwapOption<String>,
    sign_in: Mutex<Option<SignInAttempt>>,
    pub sign_in_lock: tokio::sync::Semaphore,
    pub prefs_save_lock: tokio::sync::Semaphore,
    last_callback: Mutex<Option<(String, Instant)>>,
    run_finished_notify: Arc<tokio::sync::Notify>,
    token_refresh_lock: tokio::sync::Semaphore,
    bootstrap_lock: tokio::sync::Semaphore,
    client: Mutex<Option<ChatClient>>,
    file_cache: Cache<String, Arc<Vec<FileEntry>>>,
    app_handle: ArcSwapOption<tauri::AppHandle>,
    workspace_watcher: Mutex<Option<Debouncer<notify::RecommendedWatcher>>>,
}

impl AppState {
    pub fn new(data_dir: &Path) -> AppResult<Self> {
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
        let scratch_dir = dunce::canonicalize(&raw_scratch_dir).unwrap_or(raw_scratch_dir);
        let token: TokenHandle = Arc::new(ArcSwapOption::empty());
        let core = OrchHttpClient::new(config::gcp_functions_url()).map_err(map_core_err)?;
        let memory = SqliteMemory::open(&db_path)?;
        let connector_manager = Arc::new(new_connector_manager(core.clone(), token.clone()));
        let file_cache = Cache::builder()
            .time_to_live(Duration::from_secs(config::FILE_INDEX_TTL_SECS))
            .build();
        Ok(Self {
            token,
            workspace: ArcSwapOption::from(Some(Arc::new(Workspace::Local(scratch_dir)))),
            data_dir: data_dir.to_path_buf(),
            core,
            catalog: ArcSwapOption::empty(),
            limits: ArcSwapOption::empty(),
            session_epoch: SessionEpoch::default(),
            session_state: Mutex::new(SessionLogState::default()),
            memory,
            runs: DashMap::new(),
            dictation: Mutex::new(None),
            terminals: Arc::new(Mutex::new(HashMap::new())),
            command_manager: Arc::new(CommandManager::new()),
            connector_manager,
            current_user_id: ArcSwapOption::empty(),
            sign_in: Mutex::new(None),
            sign_in_lock: tokio::sync::Semaphore::new(1),
            prefs_save_lock: tokio::sync::Semaphore::new(1),
            last_callback: Mutex::new(None),
            run_finished_notify: Arc::new(tokio::sync::Notify::new()),
            token_refresh_lock: tokio::sync::Semaphore::new(1),
            bootstrap_lock: tokio::sync::Semaphore::new(1),
            client: Mutex::new(None),
            file_cache,
            app_handle: ArcSwapOption::empty(),
            workspace_watcher: Mutex::new(None),
        })
    }

    pub fn scratch_dir(&self) -> PathBuf {
        let raw = self.data_dir.join("scratch");
        let _ = std::fs::create_dir_all(&raw);
        dunce::canonicalize(&raw).unwrap_or(raw)
    }

    pub fn scratch_workspace(&self) -> Workspace {
        Workspace::Local(self.scratch_dir())
    }

    pub fn set_app_handle(&self, handle: tauri::AppHandle) {
        self.app_handle.store(Some(Arc::new(handle)));
        let local_root = self
            .current_workspace()
            .and_then(|w| w.local_path().map(Path::to_path_buf));
        self.update_workspace_watcher(local_root);
    }

    pub fn blobs_dir(&self) -> PathBuf {
        self.data_dir.join("blobs")
    }

    pub fn blob_path(&self, blob_id: &str) -> Option<PathBuf> {
        if blob_id.is_empty()
            || blob_id.len() > 128
            || !blob_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return None;
        }
        Some(self.blobs_dir().join(blob_id))
    }

    pub fn blob_mime_path(&self, blob_id: &str) -> Option<PathBuf> {
        self.blob_path(blob_id)
            .map(|p| p.with_extension("mime"))
    }

    /// Persist bytes into the content-addressed local blob cache, returning `(blob_id, sha256)`.
    pub async fn store_local_blob_bytes(
        &self,
        bytes: &[u8],
        mime_type: &str,
    ) -> AppResult<(String, String)> {
        let mut hasher = Sha256::new();
        hasher.update(bytes);
        let sha256 = hex::encode(hasher.finalize());
        let blob_id = sha256.clone();
        let blobs_dir = self.blobs_dir();
        let target = blobs_dir.join(&blob_id);
        let mime_target = target.with_extension("mime");
        let data = bytes.to_vec();
        let mime = mime_type.to_string();
        tokio::task::spawn_blocking(move || -> AppResult<()> {
            std::fs::create_dir_all(&blobs_dir)?;
            if !target.exists() {
                let mut tmp = tempfile::NamedTempFile::new_in(&blobs_dir)?;
                use std::io::Write;
                tmp.write_all(&data)?;
                let _ = tmp.persist(&target);
            }
            if !mime.is_empty() && !mime_target.exists() {
                let _ = std::fs::write(&mime_target, mime.as_bytes());
            }
            Ok(())
        })
        .await
        .map_err(|e| AppError::other(format!("blob store task failed: {e}")))??;
        Ok((blob_id, sha256))
    }

    /// Resolve a blob by ID from the local cache or fetch from `/cloud/blobs/{id}` and cache it.
    pub async fn resolve_blob(&self, blob_id: &str) -> Result<(Vec<u8>, String), String> {
        let path = self
            .blob_path(blob_id)
            .ok_or_else(|| "invalid blob id".to_string())?;
        let mime_path = self.blob_mime_path(blob_id);
        if let Ok(bytes) = tokio::fs::read(&path).await {
            let mime = match mime_path {
                Some(ref mp) => tokio::fs::read_to_string(mp)
                    .await
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| sniff_mime(&bytes).to_string()),
                None => sniff_mime(&bytes).to_string(),
            };
            return Ok((bytes, mime));
        }

        // Not in local cache: fetch from cloud blob store if authenticated.
        self.ensure_fresh_token()
            .await
            .map_err(|e| e.to_string())?;
        let tok = self.require_token_str().map_err(|e| e.to_string())?;
        let blobs_dir = self.blobs_dir();
        let _ = tokio::fs::create_dir_all(&blobs_dir).await;
        self.core
            .download_blob_to_file(&tok, blob_id, &path)
            .await
            .map_err(|e| map_core_err(e).to_string())?;
        let bytes = tokio::fs::read(&path)
            .await
            .map_err(|e| format!("failed to read cached blob: {e}"))?;
        let mime = sniff_mime(&bytes).to_string();
        if let Some(ref mp) = mime_path {
            let _ = tokio::fs::write(mp, mime.as_bytes()).await;
        }
        Ok((bytes, mime))
    }

    pub fn set_token(&self, token: Option<String>) {
        self.set_secret_token(token.filter(|t| !t.is_empty()).map(SecretString::from));
    }

    pub fn set_secret_token(&self, token: Option<SecretString>) {
        self.token.store(
            token
                .filter(|token| !token.expose_secret().is_empty())
                .map(Arc::new),
        );
    }

    pub fn access_token(&self) -> Option<SecretString> {
        self.token
            .load_full()
            .map(|token| token.as_ref().clone())
            .filter(|token| !token.expose_secret().is_empty())
    }

    pub fn require_token(&self) -> AppResult<SecretString> {
        require_token_handle(&self.token)
    }

    pub fn require_token_str(&self) -> AppResult<String> {
        require_token_str(&self.token)
    }

    pub fn has_token(&self) -> bool {
        self.token
            .load()
            .as_ref()
            .is_some_and(|token| !token.expose_secret().is_empty())
    }

    pub fn current_user_id(&self) -> Option<String> {
        self.current_user_id
            .load_full()
            .map(|id| id.as_ref().clone())
    }

    pub fn reset_session_memory(&self) {
        sentry::configure_scope(|scope| {
            scope.set_user(None);
        });
        sentry::add_breadcrumb(sentry::Breadcrumb {
            category: Some("auth".to_string()),
            message: Some("session memory reset".to_string()),
            level: sentry::Level::Info,
            ..Default::default()
        });
        self.set_token(None);
        self.current_user_id.store(None);
        self.catalog.store(None);
        self.limits.store(None);
        self.session_epoch.next();
        self.session_state.lock().reset();
        self.connector_manager.clear_cache();
        *self.client.lock() = None;
    }

    pub async fn sign_out(&self) {
        sentry::configure_scope(|scope| {
            scope.set_user(None);
        });
        sentry::add_breadcrumb(sentry::Breadcrumb {
            category: Some("auth".to_string()),
            message: Some("user signed out".to_string()),
            level: sentry::Level::Info,
            ..Default::default()
        });
        self.cancel_all_runs();
        self.close_all_terminals();
        self.reset_session_memory();
        auth::clear_tokens_async().await;
        auth::clear_cached_user_async(self.data_dir.clone()).await;
    }

    pub async fn complete_sign_in(&self, id_token: SecretString, profile: &auth::UserProfile) {
        self.set_secret_token(Some(id_token));
        self.set_authenticated_user(&profile.id);
        auth::save_cached_user_async(self.data_dir.clone(), profile.clone()).await;
    }

    pub fn set_authenticated_user(&self, user_id: &str) {
        sentry::configure_scope(|scope| {
            scope.set_user(Some(sentry::User {
                id: Some(user_id.to_string()),
                ..Default::default()
            }));
        });
        sentry::add_breadcrumb(sentry::Breadcrumb {
            category: Some("auth".to_string()),
            message: Some("user authenticated".to_string()),
            level: sentry::Level::Info,
            ..Default::default()
        });
        let changed = self.current_user_id.load().as_deref().map(|id| id.as_str()) != Some(user_id);
        self.current_user_id.store(Some(Arc::new(user_id.to_string())));
        if changed {
            self.catalog.store(None);
            self.limits.store(None);
            self.session_epoch.next();
            self.session_state.lock().reset();
            self.connector_manager.clear_cache();
        }
    }

    pub fn mark_sign_in_started(&self, session_id: Option<String>) {
        *self.sign_in.lock() = Some(SignInAttempt {
            started: Instant::now(),
            session_id,
        });
    }

    pub fn consume_sign_in_window(&self) -> Option<Option<String>> {
        let attempt = self.sign_in.lock().take()?;
        if attempt.started.elapsed().as_secs() <= config::SIGN_IN_WINDOW_SECS {
            Some(attempt.session_id)
        } else {
            None
        }
    }

    pub fn is_recent_auth_callback(&self, raw_url: &str) -> bool {
        let guard = self.last_callback.lock();
        if let Some((last_url, instant)) = guard.as_ref() {
            if last_url == raw_url && instant.elapsed().as_secs() < 30 {
                return true;
            }
        }
        false
    }

    pub fn mark_recent_auth_callback(&self, raw_url: &str) {
        let mut guard = self.last_callback.lock();
        *guard = Some((raw_url.to_string(), Instant::now()));
    }

    pub fn set_workspace(&self, workspace: Option<Workspace>) {
        let previous = self.workspace_key();
        let next = workspace.as_ref().map(Workspace::key);
        if previous != next {
            self.cancel_all_runs();
        }
        sentry::configure_scope(|scope| match &next {
            Some(key) => scope.set_tag("workspace", key.clone()),
            None => scope.remove_tag("workspace"),
        });
        sentry::add_breadcrumb(sentry::Breadcrumb {
            category: Some("workspace".to_string()),
            message: Some(format!("workspace updated: {next:?}")),
            level: sentry::Level::Info,
            ..Default::default()
        });
        let local_root = workspace
            .as_ref()
            .and_then(|w| w.local_path().map(Path::to_path_buf));
        self.workspace.store(workspace.map(Arc::new));
        self.invalidate_file_index();
        self.update_workspace_watcher(local_root);
    }

    fn update_workspace_watcher(&self, local_root: Option<PathBuf>) {
        let mut slot = self.workspace_watcher.lock();
        *slot = None;
        let Some(root) = local_root else {
            return;
        };
        let Some(handle) = self.app_handle.load_full() else {
            return;
        };
        let file_cache = self.file_cache.clone();
        let app = (*handle).clone();
        let watcher = new_debouncer(
            Duration::from_millis(500),
            move |res: DebounceEventResult| {
                if let Ok(events) = res {
                    let relevant = events.iter().any(|ev| {
                        !ev.path.components().any(|c| {
                            let s = c.as_os_str().to_string_lossy();
                            matches!(s.as_ref(), ".git" | "node_modules" | "target" | ".next" | "dist")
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

    pub fn current_workspace(&self) -> Option<Arc<Workspace>> {
        self.workspace.load_full()
    }

    pub fn workspace_key(&self) -> Option<String> {
        self.current_workspace().map(|workspace| workspace.key())
    }

    pub fn workspace(&self) -> Option<PathBuf> {
        self.current_workspace()
            .and_then(|workspace| workspace.local_path().map(Path::to_path_buf))
    }

    pub fn active_cloud_workspace(&self) -> Option<Arc<CloudWorkspace>> {
        self.current_workspace()
            .and_then(|workspace| workspace.cloud().cloned())
    }

    pub fn require_workspace(&self) -> AppResult<PathBuf> {
        self.workspace().ok_or(AppError::NoWorkspace)
    }

    pub fn invalidate_file_index(&self) {
        self.file_cache.invalidate_all();
    }

    pub async fn file_index(&self) -> Result<Arc<Vec<FileEntry>>, String> {
        let workspace = self
            .current_workspace()
            .ok_or_else(|| AppError::NoWorkspace.to_string())?;
        let token = if workspace.cloud().is_some() {
            self.ensure_fresh_token().await.map_err(|e| e.to_string())?;
            Some(self.require_token_str().map_err(|e| e.to_string())?)
        } else {
            None
        };
        let core = self.core.clone();
        self.file_cache
            .try_get_with(workspace.key(), async move {
                match workspace.as_ref() {
                    Workspace::Local(root) => {
                        let root = root.clone();
                        tokio::task::spawn_blocking(move || crate::fsapi::build_file_index(&root))
                            .await
                            .map(Arc::new)
                            .map_err(|e| format!("file index task failed: {e}"))
                    }
                    Workspace::Cloud(cloud) => {
                        let tok = token.ok_or_else(|| AppError::NoToken.to_string())?;
                        let resp = core
                            .cloud_files_list(&tok, &cloud.workspace_uri, "", config::CLOUD_FILE_LIST_LIMIT)
                            .await
                            .map_err(|e| map_core_err(e).to_string())?;
                        let paths = resp
                            .files
                            .into_iter()
                            .map(|e| crate::cloud::relative_cloud_path(&cloud.repo_dir, &e.path).unwrap_or(e.path))
                            .collect();
                        Ok(Arc::new(crate::fsapi::build_file_index_from_paths(paths)))
                    }
                }
            })
            .await
            .map_err(|e| e.to_string())
    }

    pub fn chat_client(&self) -> AppResult<ChatClient> {
        let mut slot = self.client.lock();
        if let Some(client) = slot.as_ref() {
            return Ok(client.clone());
        }
        let client = crate::llm::build_client(self.token.clone())?;
        *slot = Some(client.clone());
        Ok(client)
    }

    pub fn set_bootstrap_cache(&self, boot: &BootstrapResponse) {
        if !boot.models.is_empty() {
            self.catalog
                .store(Some(Arc::new(ModelCatalog::from_list(boot.models.clone()))));
        }
        self.limits.store(Some(Arc::new(boot.limits.clone())));
    }

    async fn ensure_bootstrap(&self) -> AppResult<()> {
        let _guard = self
            .bootstrap_lock
            .acquire()
            .await
            .map_err(|e| AppError::other(e.to_string()))?;
        if self.cached_catalog().is_some() && self.limits.load().is_some() {
            return Ok(());
        }
        self.ensure_fresh_token().await?;
        let tok = self.require_token_str()?;
        let boot = self.core.bootstrap(&tok).await.map_err(map_core_err)?;
        self.set_bootstrap_cache(&boot);
        Ok(())
    }

    fn cached_catalog(&self) -> Option<Arc<ModelCatalog>> {
        self.catalog
            .load_full()
            .filter(|catalog| !catalog.is_empty())
    }

    pub async fn catalog(&self) -> AppResult<Arc<ModelCatalog>> {
        if let Some(cat) = self.cached_catalog() {
            return Ok(cat);
        }
        self.ensure_bootstrap().await?;
        self.cached_catalog()
            .ok_or_else(|| AppError::other("No models available"))
    }

    pub async fn limits(&self) -> AppResult<Arc<ClientLimits>> {
        if let Some(limits) = self.limits.load_full() {
            return Ok(limits);
        }
        self.ensure_bootstrap().await?;
        self.limits
            .load_full()
            .ok_or_else(|| AppError::other("Client limits unavailable"))
    }

    pub async fn generate_title(&self, prompt: &str) -> AppResult<String> {
        #[derive(Deserialize)]
        struct Resp {
            title: String,
        }
        let tok = self.require_token_str()?;
        let resp: Resp = self
            .core
            .post_local_json(&tok, "/title", &json!({ "prompt": prompt }), Duration::from_secs(20))
            .await
            .map_err(map_core_err)?;
        Ok(resp.title)
    }

    fn token_is_fresh(token: &str) -> bool {
        match auth::jwt_expiry(token) {
            Some(exp) => exp.saturating_sub(now_secs()) > config::TOKEN_REFRESH_SKEW_SECS,
            None => false,
        }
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
        let client = auth::FirebaseAuthClient::new();
        let session = client.refresh_session(refresh_token.expose_secret()).await?;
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
        let token_app = app.clone();
        tauri::async_runtime::spawn(async move {
            let interval = Duration::from_secs(config::TOKEN_REFRESH_CHECK_INTERVAL_SECS);
            loop {
                tokio::time::sleep(interval).await;
                let state = token_app.state::<AppState>();
                if state.current_user_id().is_none() {
                    continue;
                }
                if let Err(e) = state.ensure_fresh_token().await {
                    if e.is_fatal_auth() {
                        sentry::capture_error(&e);
                        state.sign_out().await;
                        let _ = token_app.emit(
                            "auth-changed",
                            serde_json::json!({ "user": null, "error": "Your session expired. Sign in again to continue." }),
                        );
                    } else {
                        tracing::warn!(error = %e, "token refresh failed and will be retried");
                        sentry::capture_error(&e);
                    }
                }
            }
        });
        let events_app = app;
        tauri::async_runtime::spawn(async move {
            let core = events_app.state::<AppState>().core.clone();
            let cancel = CancellationToken::new();
            let app_for_tok = events_app.clone();
            let app_for_emit = events_app.clone();
            core.run_user_events_loop(
                || {
                    let a = app_for_tok.clone();
                    async move {
                        let state = a.state::<AppState>();
                        if state.current_user_id().is_none() {
                            return Err(ClientError::other("signed out"));
                        }
                        state
                            .ensure_fresh_token()
                            .await
                            .map_err(|e| ClientError::other(e.to_string()))?;
                        state
                            .access_token()
                            .map(|s| s.expose_secret().to_string())
                            .filter(|s| !s.is_empty())
                            .ok_or_else(|| ClientError::other("no token"))
                    }
                },
                cancel,
                move |event| {
                    let _ = app_for_emit.emit("cloud-event", event);
                },
            )
            .await;
        });
    }

    pub fn start_run(
        &self,
        session_id: &str,
        workspace: Option<Workspace>,
        owner_id: String,
    ) -> AppResult<(RunGuard<'_>, CancellationToken)> {
        use dashmap::mapref::entry::Entry;
        let run_id = format!("{}-{}", session_id, uuid::Uuid::new_v4().simple());
        let cancel = CancellationToken::new();
        match self.runs.entry(session_id.to_string()) {
            Entry::Occupied(_) => return Err(AppError::RunConflict),
            Entry::Vacant(slot) => {
                slot.insert(RunHandle {
                    run_id: run_id.clone(),
                    cancel: cancel.clone(),
                    workspace,
                    owner_id,
                });
            }
        }
        sentry::add_breadcrumb(sentry::Breadcrumb {
            category: Some("chat".to_string()),
            message: Some(format!("started run {run_id} for session {session_id}")),
            level: sentry::Level::Info,
            ..Default::default()
        });
        let guard = RunGuard {
            state: self,
            session_id: session_id.to_string(),
            run_id,
        };
        Ok((guard, cancel))
    }

    pub fn finish_run(&self, session_id: &str, run_id: &str) {
        if self.runs.remove_if(session_id, |_, r| r.run_id == run_id).is_some() {
            self.run_finished_notify.notify_waiters();
            sentry::add_breadcrumb(sentry::Breadcrumb {
                category: Some("chat".to_string()),
                message: Some(format!("finished run {run_id} for session {session_id}")),
                level: sentry::Level::Info,
                ..Default::default()
            });
        }
    }

    pub fn cancel_run(&self, session_id: &str) {
        let run_id = self.runs.get(session_id).map(|run| {
            run.cancel.cancel();
            run.run_id.clone()
        });
        if let Some(run_id) = run_id {
            self.command_manager.kill_for_run(&run_id);
        }
    }

    pub fn run_owner(&self, session_id: &str) -> Option<String> {
        self.runs.get(session_id).map(|run| run.owner_id.clone())
    }

    pub fn cancel_runs_matching(&self, predicate: impl Fn(&RunHandle) -> bool) -> Vec<String> {
        let targets: Vec<String> = self
            .runs
            .iter()
            .filter(|entry| predicate(entry.value()))
            .map(|entry| entry.key().clone())
            .collect();
        for session in &targets {
            self.cancel_run(session);
        }
        targets
    }

    pub fn cancel_runs_for_key(&self, key: &str) -> Vec<String> {
        self.cancel_runs_matching(|run| {
            run.workspace
                .as_ref()
                .is_some_and(|run_workspace| run_workspace.key() == key)
        })
    }

    pub fn cancel_all_runs(&self) {
        self.cancel_runs_matching(|_| true);
    }

    pub async fn wait_for_runs(&self, sessions: &[String], timeout: Duration) {
        let deadline = Instant::now() + timeout;
        loop {
            let notified = self.run_finished_notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            let active = sessions.iter().any(|s| self.runs.contains_key(s));
            if !active {
                return;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return;
            }
            let _ = tokio::time::timeout(remaining, notified).await;
        }
    }

    pub fn close_all_terminals(&self) {
        let mut guard = self.terminals.lock();
        for session in guard.values_mut() {
            session.kill();
        }
        guard.clear();
    }

    pub fn shutdown(&self) {
        *self.workspace_watcher.lock() = None;
        for entry in self.runs.iter() {
            entry.value().cancel.cancel();
        }
        self.command_manager.kill_all();
        self.close_all_terminals();
        if let Some(handle) = self.dictation.lock().take() {
            handle.cancel();
        }
    }
}

fn sniff_mime(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        "image/gif"
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(b"%PDF") {
        "application/pdf"
    } else {
        "application/octet-stream"
    }
}
