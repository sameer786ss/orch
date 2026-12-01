use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use orch_protocol::events::{
    BlobRef, DictationEvent, SessionPageRequest, SessionPageResponse, SessionStreamEvent, UserEvent,
};
use orch_protocol::models::{
    AuthExchangeResponse, BootstrapResponse, BudgetDto, CloudChatStreamRequest, CloudDirListing,
    CloudFileContent, CloudFileListResponse, CloudProjectDto, ConnectorAccountDto,
    ConnectorCatalogEntry,
};
use orch_protocol::views::{AttachmentView, SessionPatch, SessionViewState};
use parking_lot::Mutex;
use tokio_util::sync::CancellationToken;

use crate::auth::{
    self, FirebaseRefreshResponse, PkceChallenge,
};
use crate::dictation::DictationManager;
use crate::error::ClientError;
use crate::http::OrchHttpClient;
use crate::reducer::{SessionEpoch, SessionLogState};
use crate::terminal::TerminalManager;

const TEXT_DELTA_COALESCE_WINDOW: Duration = Duration::from_millis(24);

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum OrchCoreError {
    #[error("{detail}")]
    Api {
        status: Option<u16>,
        code: Option<String>,
        detail: String,
    },
}

impl From<ClientError> for OrchCoreError {
    fn from(err: ClientError) -> Self {
        Self::Api {
            status: err.status,
            code: err.code,
            detail: err.message,
        }
    }
}

#[uniffi::export]
pub fn auth_generate_pkce() -> Result<PkceChallenge, OrchCoreError> {
    Ok(auth::generate_pkce()?)
}

#[uniffi::export]
pub fn auth_build_signin_url(
    web_base: String,
    platform: String,
    redirect_uri: String,
    code_challenge: String,
    state: String,
) -> Result<String, OrchCoreError> {
    Ok(auth::build_signin_url(
        &web_base,
        &platform,
        &redirect_uri,
        &code_challenge,
        &state,
    )?)
}

#[uniffi::export(async_runtime = "tokio")]
pub async fn auth_exchange_code(
    gateway_base: String,
    code: String,
    code_verifier: String,
) -> Result<AuthExchangeResponse, OrchCoreError> {
    let http = reqwest::Client::new();
    Ok(auth::exchange_handoff_code(&http, &gateway_base, &code, &code_verifier).await?)
}

#[uniffi::export(async_runtime = "tokio")]
pub async fn auth_refresh_token(
    firebase_api_key: String,
    refresh_token: String,
) -> Result<FirebaseRefreshResponse, OrchCoreError> {
    let http = reqwest::Client::new();
    Ok(auth::refresh_firebase_id_token(&http, &firebase_api_key, &refresh_token).await?)
}

#[uniffi::export]
pub fn auth_jwt_expiry(token: String) -> Option<i64> {
    auth::jwt_expiry_secs(&token)
}

#[uniffi::export(with_foreign)]
pub trait TokenProvider: Send + Sync {
    fn get_token(&self) -> Result<String, OrchCoreError>;
}

async fn fetch_token(provider: Arc<dyn TokenProvider>) -> Result<String, OrchCoreError> {
    tokio::task::spawn_blocking(move || provider.get_token())
        .await
        .map_err(ClientError::network)?
}

#[uniffi::export(with_foreign)]
pub trait UserEventObserver: Send + Sync {
    fn on_event(&self, event: UserEvent);
}

#[uniffi::export(with_foreign)]
pub trait SessionObserver: Send + Sync {
    fn on_patch(&self, patch: SessionPatch);
    fn on_error(&self, message: String);
}

#[uniffi::export(with_foreign)]
pub trait TerminalObserver: Send + Sync {
    fn on_open(&self);
    fn on_data(&self, bytes: Vec<u8>);
    fn on_exit(&self);
    fn on_error(&self, message: String);
}

#[uniffi::export(with_foreign)]
pub trait DictationObserver: Send + Sync {
    fn on_event(&self, event: DictationEvent);
}

struct PendingTextDelta {
    run_id: String,
    rev: u64,
    item_id: String,
    is_reasoning: bool,
    delta: String,
    first_at: Instant,
}

struct PatchCoalescer {
    pending: Option<PendingTextDelta>,
}

impl PatchCoalescer {
    fn new() -> Self {
        Self { pending: None }
    }

    fn push(&mut self, patch: SessionPatch, observer: &Arc<dyn SessionObserver>) {
        match patch {
            SessionPatch::ActiveTextAppended {
                run_id,
                rev,
                item_id,
                is_reasoning,
                delta,
            } => {
                let can_merge = self.pending.as_ref().is_some_and(|p| {
                    p.run_id == run_id && p.item_id == item_id && p.is_reasoning == is_reasoning
                });
                if can_merge {
                    if let Some(p) = &mut self.pending {
                        p.rev = rev;
                        p.delta.push_str(&delta);
                        if p.first_at.elapsed() >= TEXT_DELTA_COALESCE_WINDOW {
                            self.flush(observer);
                        }
                    }
                } else {
                    self.flush(observer);
                    self.pending = Some(PendingTextDelta {
                        run_id,
                        rev,
                        item_id,
                        is_reasoning,
                        delta,
                        first_at: Instant::now(),
                    });
                }
            }
            other => {
                self.flush(observer);
                observer.on_patch(other);
            }
        }
    }

    fn flush(&mut self, observer: &Arc<dyn SessionObserver>) {
        if let Some(p) = self.pending.take() {
            observer.on_patch(SessionPatch::ActiveTextAppended {
                run_id: p.run_id,
                rev: p.rev,
                item_id: p.item_id,
                is_reasoning: p.is_reasoning,
                delta: p.delta,
            });
        }
    }
}

#[derive(uniffi::Object)]
pub struct OrchCore {
    http: OrchHttpClient,
    token_provider: Arc<dyn TokenProvider>,
    epoch: SessionEpoch,
    session_state: Mutex<SessionLogState>,
    stream_cancel: Mutex<Option<CancellationToken>>,
    events_cancel: Mutex<Option<CancellationToken>>,
    terminals: TerminalManager,
    dictation: DictationManager,
}

#[uniffi::export(async_runtime = "tokio")]
impl OrchCore {
    #[uniffi::constructor]
    pub fn new(
        base_url: String,
        token_provider: Arc<dyn TokenProvider>,
    ) -> Result<Self, OrchCoreError> {
        Ok(Self {
            http: OrchHttpClient::new(base_url)?,
            token_provider,
            epoch: SessionEpoch::default(),
            session_state: Mutex::new(SessionLogState::default()),
            stream_cancel: Mutex::new(None),
            events_cancel: Mutex::new(None),
            terminals: TerminalManager::new(),
            dictation: DictationManager::new(),
        })
    }

    #[uniffi::constructor]
    pub fn with_orchd(
        gateway_base_url: String,
        orchd_base_url: String,
        token_provider: Arc<dyn TokenProvider>,
    ) -> Result<Self, OrchCoreError> {
        Ok(Self {
            http: OrchHttpClient::with_orchd(gateway_base_url, orchd_base_url)?,
            token_provider,
            epoch: SessionEpoch::default(),
            session_state: Mutex::new(SessionLogState::default()),
            stream_cancel: Mutex::new(None),
            events_cancel: Mutex::new(None),
            terminals: TerminalManager::new(),
            dictation: DictationManager::new(),
        })
    }

    pub async fn bootstrap(&self) -> Result<BootstrapResponse, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.bootstrap(&token).await?)
    }

    pub async fn budget(&self) -> Result<BudgetDto, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.budget(&token).await?)
    }

    pub async fn dictation_start(
        &self,
        lang: String,
        observer: Arc<dyn DictationObserver>,
    ) -> Result<(), OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        self.dictation
            .start(&self.http, &token, &lang, move |ev| observer.on_event(ev))
            .await?;
        Ok(())
    }

    pub fn dictation_push_pcm(&self, pcm16: Vec<u8>) {
        self.dictation.push_pcm(pcm16);
    }

    pub fn dictation_stop(&self) {
        self.dictation.stop();
    }

    pub fn dictation_cancel(&self) {
        self.dictation.cancel();
    }

    pub async fn upload_blob_file(
        &self,
        file_path: String,
        mime_type: String,
        name: String,
    ) -> Result<BlobRef, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        let path = PathBuf::from(file_path);
        Ok(self.http.upload_blob_file(&token, &path, &mime_type, &name).await?)
    }

    pub async fn download_blob_to_file(
        &self,
        blob_id: String,
        dest_path: String,
    ) -> Result<u64, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        let dest = PathBuf::from(dest_path);
        Ok(self.http.download_blob_to_file(&token, &blob_id, &dest).await?)
    }

    pub async fn composio_catalog(&self) -> Result<Vec<ConnectorCatalogEntry>, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.composio_catalog(&token).await?)
    }

    pub async fn composio_accounts(&self) -> Result<Vec<ConnectorAccountDto>, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.composio_accounts(&token).await?)
    }

    pub async fn composio_connect(
        &self,
        toolkit: String,
        platform: String,
    ) -> Result<String, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.composio_connect(&token, &toolkit, &platform).await?)
    }

    pub async fn composio_disconnect(&self, account_id: String) -> Result<(), OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.composio_disconnect(&token, &account_id).await?)
    }

    pub async fn cloud_projects(&self) -> Result<Vec<CloudProjectDto>, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.cloud_projects(&token).await?)
    }

    pub async fn create_cloud_project(
        &self,
        name: String,
        path: Option<String>,
        repo_url: Option<String>,
    ) -> Result<CloudProjectDto, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.create_cloud_project(&token, &name, path, repo_url).await?)
    }

    pub async fn delete_cloud_project(&self, project_id: String) -> Result<(), OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.delete_cloud_project(&token, &project_id).await?)
    }

    pub async fn cloud_sessions_page(
        &self,
        workspace: Option<String>,
        limit: Option<u32>,
        cursor: Option<String>,
    ) -> Result<SessionPageResponse, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        let req = SessionPageRequest {
            workspace,
            limit: limit.map(|l| l as usize),
            cursor,
        };
        Ok(self.http.cloud_sessions(&token, &req).await?)
    }

    pub async fn delete_cloud_session(&self, session_id: String) -> Result<(), OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.delete_cloud_session(&token, &session_id).await?)
    }

    pub async fn cancel_cloud_chat(&self, session_id: String) -> Result<(), OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.cancel_cloud_chat(&token, &session_id).await?)
    }

    pub async fn cloud_files_list(
        &self,
        workspace: String,
        query: String,
        limit: u32,
    ) -> Result<CloudFileListResponse, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.cloud_files_list(&token, &workspace, &query, limit as usize).await?)
    }

    pub async fn cloud_files_tree(
        &self,
        workspace: String,
        path: String,
    ) -> Result<CloudDirListing, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.cloud_files_tree(&token, &workspace, &path).await?)
    }

    pub async fn cloud_file_text(
        &self,
        workspace: String,
        path: String,
    ) -> Result<CloudFileContent, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.cloud_file_text(&token, &workspace, &path).await?)
    }

    pub async fn cloud_file_binary_to_file(
        &self,
        workspace: String,
        path: String,
        dest_path: String,
    ) -> Result<u64, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        let dest = PathBuf::from(dest_path);
        Ok(self.http.cloud_file_binary_to_file(&token, &workspace, &path, &dest).await?)
    }

    pub async fn terminal_open(
        &self,
        id: String,
        workspace: String,
        cols: u16,
        rows: u16,
        observer: Arc<dyn TerminalObserver>,
    ) -> Result<(), OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        let o1 = observer.clone();
        let o2 = observer.clone();
        let o3 = observer.clone();
        let o4 = observer;
        self.terminals
            .open(
                &self.http,
                &token,
                id,
                &workspace,
                cols,
                rows,
                move || o1.on_open(),
                move |b| o2.on_data(b),
                move || o3.on_exit(),
                move |e| o4.on_error(e),
            )
            .await?;
        Ok(())
    }

    pub fn terminal_write(&self, id: String, data: Vec<u8>) -> Result<(), OrchCoreError> {
        Ok(self.terminals.write(&id, data)?)
    }

    pub fn terminal_resize(&self, id: String, cols: u16, rows: u16) -> Result<(), OrchCoreError> {
        Ok(self.terminals.resize(&id, cols, rows)?)
    }

    pub fn terminal_close(&self, id: String) {
        self.terminals.close(&id);
    }

    pub async fn start_user_events(&self, observer: Arc<dyn UserEventObserver>) {
        self.stop_user_events();
        let cancel = CancellationToken::new();
        *self.events_cancel.lock() = Some(cancel.clone());
        let http = self.http.clone();
        let provider = self.token_provider.clone();
        tokio::spawn(async move {
            http.run_user_events_loop(
                || {
                    let p = provider.clone();
                    async move { fetch_token(p).await.map_err(|e| ClientError::other(e.to_string())) }
                },
                cancel,
                move |event| {
                    if !matches!(event, UserEvent::Heartbeat) {
                        observer.on_event(event);
                    }
                },
            )
            .await;
        });
    }

    pub fn stop_user_events(&self) {
        if let Some(cancel) = self.events_cancel.lock().take() {
            cancel.cancel();
        }
    }

    pub fn stop_session_stream(&self) {
        if let Some(cancel) = self.stream_cancel.lock().take() {
            cancel.cancel();
        }
    }

    pub fn reset_session(&self) -> SessionPatch {
        self.epoch.next();
        if let Some(cancel) = self.stream_cancel.lock().take() {
            cancel.cancel();
        }
        self.session_state.lock().reset()
    }

    pub fn session_view_state(&self) -> SessionViewState {
        self.session_state.lock().view_state()
    }

    pub fn begin_optimistic_turn(
        &self,
        run_id: String,
        text: String,
        attachments: Vec<AttachmentView>,
    ) -> Vec<SessionPatch> {
        self.session_state
            .lock()
            .begin_optimistic_turn(run_id, &text, attachments)
    }

    pub fn abort_optimistic_turn(&self) -> Vec<SessionPatch> {
        self.session_state.lock().abort_optimistic_turn()
    }

    pub async fn load_session(
        &self,
        session_id: String,
        limit: u32,
    ) -> Result<SessionPatch, OrchCoreError> {
        let epoch = self.epoch.next();
        if let Some(cancel) = self.stream_cancel.lock().take() {
            cancel.cancel();
        }
        let token = fetch_token(self.token_provider.clone()).await?;
        let page = self
            .http
            .cloud_session_history(&token, &session_id, limit as usize, None)
            .await?;
        let mut st = self.session_state.lock();
        if !self.epoch.is_current(epoch) {
            return Ok(st.reset_patch());
        }
        Ok(st.load_page(session_id, page.records, page.has_more, page.earliest_seq))
    }

    pub async fn load_older_history(
        &self,
        session_id: String,
        limit: u32,
    ) -> Result<SessionPatch, OrchCoreError> {
        let epoch = self.epoch.current();
        let Some(before) = self.session_state.lock().earliest_seq else {
            return Ok(SessionPatch::HistoryPrepended {
                messages: Vec::new(),
                has_more: false,
                earliest_seq: None,
            });
        };
        let token = fetch_token(self.token_provider.clone()).await?;
        let page = self
            .http
            .cloud_session_history(&token, &session_id, limit as usize, Some(before))
            .await?;
        let mut st = self.session_state.lock();
        if !self.epoch.is_current(epoch) {
            return Ok(SessionPatch::HistoryPrepended {
                messages: Vec::new(),
                has_more: st.has_more,
                earliest_seq: st.earliest_seq,
            });
        }
        Ok(st.prepend_page(page.records, page.has_more, page.earliest_seq))
    }

    pub async fn follow_session(
        &self,
        session_id: String,
        observer: Arc<dyn SessionObserver>,
    ) -> Result<(), OrchCoreError> {
        let epoch = self.epoch.current();
        let cancel = CancellationToken::new();
        if let Some(prev) = self.stream_cancel.lock().replace(cancel.clone()) {
            prev.cancel();
        }
        let after_seq = self.session_state.lock().last_seq;
        let provider = self.token_provider.clone();
        let mut coalescer = PatchCoalescer::new();
        let outcome = self
            .http
            .follow_cloud_session(
                || {
                    let p = provider.clone();
                    async move { fetch_token(p).await.map_err(|e| ClientError::other(e.to_string())) }
                },
                &session_id,
                after_seq,
                cancel,
                |ev| self.handle_stream_event(epoch, ev, &mut coalescer, &observer),
            )
            .await;
        coalescer.flush(&observer);
        if let Err(err) = outcome {
            if self.epoch.is_current(epoch) {
                observer.on_error(err.message.clone());
            }
            return Err(err.into());
        }
        Ok(())
    }

    pub async fn send_chat(
        &self,
        request: CloudChatStreamRequest,
        observer: Arc<dyn SessionObserver>,
    ) -> Result<(), OrchCoreError> {
        let epoch = self.epoch.current();
        let cancel = CancellationToken::new();
        if let Some(prev) = self.stream_cancel.lock().replace(cancel.clone()) {
            prev.cancel();
        }
        let after_seq = self.session_state.lock().last_seq;
        let provider = self.token_provider.clone();
        let mut coalescer = PatchCoalescer::new();
        let outcome = self
            .http
            .start_cloud_chat(
                || {
                    let p = provider.clone();
                    async move { fetch_token(p).await.map_err(|e| ClientError::other(e.to_string())) }
                },
                &request,
                after_seq,
                cancel,
                |ev| self.handle_stream_event(epoch, ev, &mut coalescer, &observer),
            )
            .await;
        coalescer.flush(&observer);
        if let Err(err) = outcome {
            if self.epoch.is_current(epoch) {
                observer.on_error(err.message.clone());
            }
            return Err(err.into());
        }
        Ok(())
    }
}

impl OrchCore {
    fn handle_stream_event(
        &self,
        epoch: u64,
        ev: SessionStreamEvent,
        coalescer: &mut PatchCoalescer,
        observer: &Arc<dyn SessionObserver>,
    ) -> bool {
        if !self.epoch.is_current(epoch) {
            return false;
        }
        let outcome = self.session_state.lock().apply_stream_event(&ev);
        for patch in outcome.patches {
            coalescer.push(patch, observer);
        }
        if outcome.needs_resync {
            coalescer.flush(observer);
        }
        outcome.needs_resync
    }
}
