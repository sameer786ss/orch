use std::sync::Arc;
use orch_protocol::events::{
    ChatEvent, SessionStreamEvent, SessionSummary, ToolDisplayInfo, ToolIcon, ToolStatus,
    TurnUsage, UserEvent,
};
use orch_protocol::models::{
    BootstrapResponse, BudgetDto, ClientLimits, CloudAttachment, CloudChatStreamRequest,
    CloudDirListing, CloudFileContent, CloudFileEntry, CloudProjectDto, CloudTreeEntry,
    ConnectorAccountDto, ConnectorCatalogEntry, GithubAccountDto, GithubRepoDto, ModelInfo,
};
use parking_lot::Mutex;
use tokio_util::sync::CancellationToken;
use crate::error::ClientError;
use crate::http::OrchHttpClient;
use crate::reducer::{
    AttachmentView, ChatMessageView, MessageItemView, MessageRole, SessionEpoch, SessionLogState,
    SessionStateView,
};

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum OrchCoreError {
    #[error("{detail}")]
    Api { status: Option<u16>, code: Option<String>, detail: String },
}

impl From<ClientError> for OrchCoreError {
    fn from(err: ClientError) -> Self {
        Self::Api { status: err.status, code: err.code, detail: err.message }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiModelInfo {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub context_window: u64,
    pub max_tokens: u64,
    pub capabilities: Vec<String>,
    pub badge: Option<String>,
    pub thinking_efforts: Vec<String>,
}

impl From<ModelInfo> for FfiModelInfo {
    fn from(m: ModelInfo) -> Self {
        Self {
            id: m.id,
            name: m.name,
            provider: m.provider,
            context_window: m.context_window,
            max_tokens: m.max_tokens,
            capabilities: m.capabilities,
            badge: m.badge,
            thinking_efforts: m.thinking_efforts,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiClientLimits {
    pub max_attachment_total_bytes: u64,
    pub max_attachment_file_bytes: u64,
    pub image_extensions: Vec<String>,
    pub document_extensions: Vec<String>,
}

impl From<ClientLimits> for FfiClientLimits {
    fn from(l: ClientLimits) -> Self {
        Self {
            max_attachment_total_bytes: l.max_attachment_total_bytes,
            max_attachment_file_bytes: l.max_attachment_file_bytes,
            image_extensions: l.image_extensions,
            document_extensions: l.document_extensions,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiBudget {
    pub cost_usd: f64,
    pub limit_usd: f64,
    pub remaining: f64,
    pub period: String,
    pub resets_on: String,
    pub allowed: bool,
}

impl From<BudgetDto> for FfiBudget {
    fn from(b: BudgetDto) -> Self {
        Self {
            cost_usd: b.cost_usd,
            limit_usd: b.limit_usd,
            remaining: b.remaining,
            period: b.period,
            resets_on: b.resets_on,
            allowed: b.allowed,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiGithubAccount {
    pub id: String,
    pub login: String,
    pub name: String,
    pub avatar_url: String,
    pub email: String,
    pub updated_at: i64,
}

impl From<GithubAccountDto> for FfiGithubAccount {
    fn from(a: GithubAccountDto) -> Self {
        Self {
            id: a.id,
            login: a.login,
            name: a.name,
            avatar_url: a.avatar_url,
            email: a.email,
            updated_at: a.updated_at,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiGithubRepo {
    pub id: String,
    pub full_name: String,
    pub owner: String,
    pub name: String,
    pub description: String,
    pub is_private: bool,
    pub url: String,
    pub updated_at: String,
    pub account_login: String,
}

impl From<GithubRepoDto> for FfiGithubRepo {
    fn from(r: GithubRepoDto) -> Self {
        Self {
            id: r.id,
            full_name: r.full_name,
            owner: r.owner,
            name: r.name,
            description: r.description,
            is_private: r.private,
            url: r.url,
            updated_at: r.updated_at,
            account_login: r.account_login,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiCloudProject {
    pub id: String,
    pub name: String,
    pub workspace: String,
    pub repo_url: String,
    pub repo_dir: String,
    pub account_login: String,
    pub is_private: bool,
    pub account_connected: bool,
    pub updated_at: i64,
}

impl From<CloudProjectDto> for FfiCloudProject {
    fn from(p: CloudProjectDto) -> Self {
        Self {
            id: p.id,
            name: p.name,
            workspace: p.workspace,
            repo_url: p.repo_url,
            repo_dir: p.repo_dir,
            account_login: p.account_login,
            is_private: p.is_private,
            account_connected: p.account_connected,
            updated_at: p.updated_at,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiConnectorCatalogEntry {
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub icon_url: Option<String>,
    pub tool_count: u64,
}

impl From<ConnectorCatalogEntry> for FfiConnectorCatalogEntry {
    fn from(c: ConnectorCatalogEntry) -> Self {
        Self {
            id: c.id,
            name: c.name,
            description: c.description,
            category: c.category,
            icon_url: c.icon_url,
            tool_count: c.tool_count as u64,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiConnectorAccount {
    pub id: String,
    pub toolkit: String,
    pub status: String,
}

impl From<ConnectorAccountDto> for FfiConnectorAccount {
    fn from(a: ConnectorAccountDto) -> Self {
        Self { id: a.id, toolkit: a.toolkit, status: a.status }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiBootstrap {
    pub models: Vec<FfiModelInfo>,
    pub limits: FfiClientLimits,
    pub budget: FfiBudget,
    pub github_account: Option<FfiGithubAccount>,
    pub projects: Vec<FfiCloudProject>,
}

impl From<BootstrapResponse> for FfiBootstrap {
    fn from(b: BootstrapResponse) -> Self {
        Self {
            models: b.models.into_iter().map(Into::into).collect(),
            limits: b.limits.into(),
            budget: b.budget.into(),
            github_account: b.github_account.map(Into::into),
            projects: b.projects.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiSessionSummary {
    pub id: String,
    pub title: Option<String>,
    pub workspace_path: Option<String>,
    pub updated_at: i64,
    pub context_tokens: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cached_tokens: i64,
    pub reasoning_tokens: i64,
    pub running: bool,
}

impl From<SessionSummary> for FfiSessionSummary {
    fn from(s: SessionSummary) -> Self {
        Self {
            id: s.id,
            title: s.title,
            workspace_path: s.workspace_path,
            updated_at: s.updated_at,
            context_tokens: s.context_tokens,
            input_tokens: s.input_tokens,
            output_tokens: s.output_tokens,
            cached_tokens: s.cached_tokens,
            reasoning_tokens: s.reasoning_tokens,
            running: s.running,
        }
    }
}

#[derive(Debug, Clone, Copy, uniffi::Enum)]
pub enum FfiToolIcon {
    File,
    Folder,
    Terminal,
    Search,
    Globe,
    Book,
    Cpu,
    ZapOff,
}

impl From<ToolIcon> for FfiToolIcon {
    fn from(i: ToolIcon) -> Self {
        match i {
            ToolIcon::File => Self::File,
            ToolIcon::Folder => Self::Folder,
            ToolIcon::Terminal => Self::Terminal,
            ToolIcon::Search => Self::Search,
            ToolIcon::Globe => Self::Globe,
            ToolIcon::Book => Self::Book,
            ToolIcon::Cpu => Self::Cpu,
            ToolIcon::ZapOff => Self::ZapOff,
        }
    }
}

#[derive(Debug, Clone, Copy, uniffi::Enum)]
pub enum FfiToolStatus {
    Running,
    Done,
    Error,
}

impl From<ToolStatus> for FfiToolStatus {
    fn from(s: ToolStatus) -> Self {
        match s {
            ToolStatus::Running => Self::Running,
            ToolStatus::Done => Self::Done,
            ToolStatus::Error => Self::Error,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiToolDisplay {
    pub label: String,
    pub active_label: String,
    pub filename: Option<String>,
    pub full_path: Option<String>,
    pub line_range: Option<String>,
    pub added_lines: Option<u32>,
    pub removed_lines: Option<u32>,
    pub target_text: Option<String>,
    pub icon: FfiToolIcon,
    pub opens_artifact: bool,
    pub connector: Option<String>,
}

impl From<ToolDisplayInfo> for FfiToolDisplay {
    fn from(d: ToolDisplayInfo) -> Self {
        Self {
            label: d.label,
            active_label: d.active_label,
            filename: d.filename,
            full_path: d.full_path,
            line_range: d.line_range,
            added_lines: d.added_lines,
            removed_lines: d.removed_lines,
            target_text: d.target_text,
            icon: d.icon.into(),
            opens_artifact: d.opens_artifact,
            connector: d.connector,
        }
    }
}

#[derive(Debug, Clone, Copy, uniffi::Enum)]
pub enum FfiMessageRole {
    User,
    Assistant,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiAttachment {
    pub name: String,
    pub path: Option<String>,
    pub data_url: Option<String>,
    pub is_image: bool,
}

impl From<AttachmentView> for FfiAttachment {
    fn from(a: AttachmentView) -> Self {
        Self { name: a.name, path: a.path, data_url: a.data_url, is_image: a.is_image }
    }
}

#[derive(Debug, Clone, uniffi::Enum)]
pub enum FfiMessageItem {
    Work { id: String, active: bool, duration_seconds: Option<u64>, stopped: bool },
    Reasoning { id: String, text: String, active: bool, duration_seconds: Option<u64> },
    ToolCall {
        id: String,
        name: String,
        arguments_json: String,
        display: FfiToolDisplay,
        output: Option<String>,
        status: FfiToolStatus,
    },
    Text { id: String, text: String, active: bool },
    Compacted { id: String, original_message_count: u64, ts: i64 },
}

impl From<MessageItemView> for FfiMessageItem {
    fn from(item: MessageItemView) -> Self {
        match item {
            MessageItemView::Work { id, active, duration_seconds, stopped } => {
                Self::Work { id, active, duration_seconds, stopped }
            }
            MessageItemView::Reasoning { id, text, active, duration_seconds } => {
                Self::Reasoning { id, text, active, duration_seconds }
            }
            MessageItemView::ToolCall { id, name, arguments_json, display, output, status } => {
                Self::ToolCall { id, name, arguments_json, display: display.into(), output, status: status.into() }
            }
            MessageItemView::Text { id, text, active } => Self::Text { id, text, active },
            MessageItemView::Compacted { id, original_message_count, ts } => {
                Self::Compacted { id, original_message_count: original_message_count as u64, ts }
            }
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiChatMessage {
    pub id: String,
    pub role: FfiMessageRole,
    pub text: Option<String>,
    pub items: Vec<FfiMessageItem>,
    pub attachments: Vec<FfiAttachment>,
    pub streaming: bool,
    pub error: Option<String>,
    pub notice: Option<String>,
}

impl From<ChatMessageView> for FfiChatMessage {
    fn from(m: ChatMessageView) -> Self {
        Self {
            id: m.id,
            role: match m.role {
                MessageRole::User => FfiMessageRole::User,
                MessageRole::Assistant => FfiMessageRole::Assistant,
            },
            text: m.text,
            items: m.items.into_iter().map(Into::into).collect(),
            attachments: m.attachments.into_iter().map(Into::into).collect(),
            streaming: m.streaming,
            error: m.error,
            notice: m.notice,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiTurnUsage {
    pub context_tokens: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cached_tokens: u64,
    pub reasoning_tokens: u64,
}

impl From<TurnUsage> for FfiTurnUsage {
    fn from(u: TurnUsage) -> Self {
        Self {
            context_tokens: u.context_tokens,
            input_tokens: u.input_tokens,
            output_tokens: u.output_tokens,
            cached_tokens: u.cached_tokens,
            reasoning_tokens: u.reasoning_tokens,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiSessionState {
    pub messages: Vec<FfiChatMessage>,
    pub last_seq: i64,
    pub earliest_seq: Option<i64>,
    pub has_more: bool,
    pub streaming: bool,
    pub usage: Option<FfiTurnUsage>,
    pub last_file_written: Option<String>,
}

impl From<SessionStateView> for FfiSessionState {
    fn from(s: SessionStateView) -> Self {
        Self {
            messages: s.messages.into_iter().map(Into::into).collect(),
            last_seq: s.last_seq,
            earliest_seq: s.earliest_seq,
            has_more: s.has_more,
            streaming: s.streaming,
            usage: s.usage.map(Into::into),
            last_file_written: s.last_file_written,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiUploadAttachment {
    pub name: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiChatRequest {
    pub session_id: String,
    pub prompt: String,
    pub model: String,
    pub workspace: String,
    pub attachments: Vec<FfiUploadAttachment>,
    pub active_connectors: Vec<String>,
    pub thinking_effort: String,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiFileEntry {
    pub path: String,
    pub name: String,
}

impl From<CloudFileEntry> for FfiFileEntry {
    fn from(e: CloudFileEntry) -> Self {
        Self { path: e.path, name: e.name }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiTreeEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

impl From<CloudTreeEntry> for FfiTreeEntry {
    fn from(e: CloudTreeEntry) -> Self {
        Self { name: e.name, path: e.path, is_dir: e.is_dir }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiDirListing {
    pub entries: Vec<FfiTreeEntry>,
    pub truncated: bool,
}

impl From<CloudDirListing> for FfiDirListing {
    fn from(d: CloudDirListing) -> Self {
        Self { entries: d.entries.into_iter().map(Into::into).collect(), truncated: d.truncated }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiFileContent {
    pub path: String,
    pub content: String,
    pub truncated: bool,
}

impl From<CloudFileContent> for FfiFileContent {
    fn from(f: CloudFileContent) -> Self {
        Self { path: f.path, content: f.content, truncated: f.truncated }
    }
}

#[derive(Debug, Clone, uniffi::Enum)]
pub enum FfiUserEvent {
    SessionChanged {
        session_id: String,
        workspace: String,
        running: bool,
        title: Option<String>,
        last_seq: i64,
        updated_at: i64,
    },
    SessionDeleted { session_id: String, workspace: String },
    ProjectsChanged,
    GithubChanged,
    BudgetChanged,
}

impl From<UserEvent> for FfiUserEvent {
    fn from(ev: UserEvent) -> Self {
        match ev {
            UserEvent::SessionChanged { session_id, workspace, running, title, last_seq, updated_at } => {
                Self::SessionChanged { session_id, workspace, running, title, last_seq, updated_at }
            }
            UserEvent::SessionDeleted { session_id, workspace } => Self::SessionDeleted { session_id, workspace },
            UserEvent::ProjectsChanged => Self::ProjectsChanged,
            UserEvent::GithubChanged => Self::GithubChanged,
            UserEvent::BudgetChanged => Self::BudgetChanged,
        }
    }
}

#[uniffi::export(with_foreign)]
pub trait TokenProvider: Send + Sync {
    fn get_token(&self) -> Result<String, OrchCoreError>;
}

async fn fetch_token(provider: Arc<dyn TokenProvider>) -> Result<String, OrchCoreError> {
    // The Android token provider waits on Firebase, which forbids blocking on the main thread.
    tokio::task::spawn_blocking(move || provider.get_token())
        .await
        .map_err(ClientError::network)?
}

#[uniffi::export(with_foreign)]
pub trait UserEventObserver: Send + Sync {
    fn on_event(&self, event: FfiUserEvent);
}

#[uniffi::export(with_foreign)]
pub trait SessionObserver: Send + Sync {
    fn on_state(&self, state: FfiSessionState);
    fn on_error(&self, message: String);
}

#[derive(uniffi::Object)]
pub struct OrchCore {
    http: OrchHttpClient,
    token_provider: Arc<dyn TokenProvider>,
    epoch: SessionEpoch,
    session_state: Mutex<SessionLogState>,
    stream_cancel: Mutex<Option<CancellationToken>>,
    events_cancel: Mutex<Option<CancellationToken>>,
}

#[uniffi::export(async_runtime = "tokio")]
impl OrchCore {
    #[uniffi::constructor]
    pub fn new(base_url: String, token_provider: Arc<dyn TokenProvider>) -> Result<Self, OrchCoreError> {
        Ok(Self {
            http: OrchHttpClient::new(base_url)?,
            token_provider,
            epoch: SessionEpoch::default(),
            session_state: Mutex::new(SessionLogState::default()),
            stream_cancel: Mutex::new(None),
            events_cancel: Mutex::new(None),
        })
    }

    pub async fn bootstrap(&self) -> Result<FfiBootstrap, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.bootstrap(&token).await?.into())
    }

    pub async fn budget(&self) -> Result<FfiBudget, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.budget(&token).await?.into())
    }

    pub async fn transcribe(&self, audio: String, format: String) -> Result<String, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.transcribe(&token, &audio, &format).await?)
    }

    pub async fn composio_catalog(&self) -> Result<Vec<FfiConnectorCatalogEntry>, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.composio_catalog(&token).await?.into_iter().map(Into::into).collect())
    }

    pub async fn composio_accounts(&self) -> Result<Vec<FfiConnectorAccount>, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.composio_accounts(&token).await?.into_iter().map(Into::into).collect())
    }

    pub async fn composio_connect(&self, toolkit: String, platform: String) -> Result<String, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.composio_connect(&token, &toolkit, &platform).await?)
    }

    pub async fn composio_disconnect(&self, account_id: String) -> Result<(), OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.composio_disconnect(&token, &account_id).await?)
    }

    pub async fn github_account(&self) -> Result<Option<FfiGithubAccount>, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.github_account(&token).await?.map(Into::into))
    }

    pub async fn github_connect(&self, platform: String) -> Result<String, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.github_connect(&token, &platform).await?)
    }

    pub async fn github_disconnect(&self) -> Result<(), OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.github_disconnect(&token).await?)
    }

    pub async fn github_repos(&self, query: String) -> Result<Vec<FfiGithubRepo>, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.github_repos(&token, &query).await?.into_iter().map(Into::into).collect())
    }

    pub async fn cloud_projects(&self) -> Result<Vec<FfiCloudProject>, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.cloud_projects(&token).await?.into_iter().map(Into::into).collect())
    }

    pub async fn open_cloud_project(&self, repo_url: String) -> Result<FfiCloudProject, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.open_cloud_project(&token, &repo_url).await?.into())
    }

    pub async fn create_cloud_project(
        &self,
        name: String,
        description: Option<String>,
        is_private: bool,
    ) -> Result<FfiCloudProject, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.create_cloud_project(&token, &name, description, is_private).await?.into())
    }

    pub async fn delete_cloud_project(&self, project_id: String) -> Result<(), OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.delete_cloud_project(&token, &project_id).await?)
    }

    pub async fn cloud_sessions(&self, workspace: Option<String>) -> Result<Vec<FfiSessionSummary>, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.cloud_sessions(&token, workspace.as_deref()).await?.into_iter().map(Into::into).collect())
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
    ) -> Result<Vec<FfiFileEntry>, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self
            .http
            .cloud_files_list(&token, &workspace, &query, limit as usize)
            .await?
            .into_iter()
            .map(Into::into)
            .collect())
    }

    pub async fn cloud_files_tree(&self, workspace: String, path: String) -> Result<FfiDirListing, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.cloud_files_tree(&token, &workspace, &path).await?.into())
    }

    pub async fn cloud_file_text(&self, workspace: String, path: String) -> Result<FfiFileContent, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.cloud_file_text(&token, &workspace, &path).await?.into())
    }

    pub async fn cloud_file_binary(&self, workspace: String, path: String) -> Result<Vec<u8>, OrchCoreError> {
        let token = fetch_token(self.token_provider.clone()).await?;
        Ok(self.http.cloud_file_binary(&token, &workspace, &path).await?)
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
                move |event| observer.on_event(event.into()),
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

    pub fn reset_session(&self) -> FfiSessionState {
        self.epoch.next();
        if let Some(cancel) = self.stream_cancel.lock().take() {
            cancel.cancel();
        }
        let mut st = self.session_state.lock();
        st.reset();
        st.snapshot(None).into()
    }

    pub async fn load_session(
        &self,
        session_id: String,
        limit: u32,
        observer: Arc<dyn SessionObserver>,
    ) -> Result<FfiSessionState, OrchCoreError> {
        let epoch = self.epoch.next();
        if let Some(cancel) = self.stream_cancel.lock().take() {
            cancel.cancel();
        }
        let token = fetch_token(self.token_provider.clone()).await?;
        let page = self.http.cloud_session_history(&token, &session_id, limit as usize, None).await?;
        if !self.epoch.is_current(epoch) {
            return Ok(self.session_state.lock().snapshot(None).into());
        }
        let state_out: FfiSessionState = {
            let mut st = self.session_state.lock();
            st.reset();
            st.load_page(page.records, page.has_more, page.earliest_seq);
            st.snapshot(None).into()
        };
        observer.on_state(state_out.clone());
        Ok(state_out)
    }

    pub async fn load_older_history(&self, session_id: String, limit: u32) -> Result<FfiSessionState, OrchCoreError> {
        let epoch = self.epoch.current();
        let Some(before) = self.session_state.lock().earliest_seq else {
            return Ok(self.session_state.lock().snapshot(None).into());
        };
        let token = fetch_token(self.token_provider.clone()).await?;
        let page = self.http.cloud_session_history(&token, &session_id, limit as usize, Some(before)).await?;
        let mut st = self.session_state.lock();
        if self.epoch.is_current(epoch) {
            st.prepend_page(page.records, page.has_more, page.earliest_seq);
        }
        Ok(st.snapshot(None).into())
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
                |ev| self.handle_stream_event(epoch, ev, &observer),
            )
            .await;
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
        request: FfiChatRequest,
        observer: Arc<dyn SessionObserver>,
    ) -> Result<(), OrchCoreError> {
        let epoch = self.epoch.current();
        let cancel = CancellationToken::new();
        if let Some(prev) = self.stream_cancel.lock().replace(cancel.clone()) {
            prev.cancel();
        }
        let after_seq = self.session_state.lock().last_seq;
        let wire_req = CloudChatStreamRequest {
            session_id: request.session_id,
            prompt: request.prompt,
            model: request.model,
            workspace: request.workspace,
            attachments: request
                .attachments
                .into_iter()
                .map(|a| CloudAttachment { name: a.name, data_base64: a.data_base64 })
                .collect(),
            active_connectors: request.active_connectors,
            thinking_effort: request.thinking_effort,
        };
        let provider = self.token_provider.clone();
        let outcome = self
            .http
            .start_cloud_chat(
                || {
                    let p = provider.clone();
                    async move { fetch_token(p).await.map_err(|e| ClientError::other(e.to_string())) }
                },
                &wire_req,
                after_seq,
                cancel,
                |ev| self.handle_stream_event(epoch, ev, &observer),
            )
            .await;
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
    fn handle_stream_event(&self, epoch: u64, ev: SessionStreamEvent, observer: &Arc<dyn SessionObserver>) {
        if !self.epoch.is_current(epoch) {
            return;
        }
        let file_written = match &ev {
            SessionStreamEvent::Delta { event: ChatEvent::FileWritten { path }, .. } => Some(path.clone()),
            _ => None,
        };
        let state_out: FfiSessionState = {
            let mut st = self.session_state.lock();
            st.apply_stream_event(&ev);
            st.snapshot(file_written).into()
        };
        observer.on_state(state_out);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread::{self, ThreadId};

    struct ThreadCheckingProvider {
        caller: ThreadId,
    }

    impl TokenProvider for ThreadCheckingProvider {
        fn get_token(&self) -> Result<String, OrchCoreError> {
            assert_ne!(thread::current().id(), self.caller);
            Err(OrchCoreError::Api {
                status: Some(401),
                code: None,
                detail: "test provider error".into(),
            })
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn token_callback_does_not_block_the_calling_thread() {
        let provider = Arc::new(ThreadCheckingProvider {
            caller: thread::current().id(),
        });
        let core = OrchCore::new("http://127.0.0.1:1".into(), provider).unwrap();

        assert!(matches!(
            core.bootstrap().await,
            Err(OrchCoreError::Api { status: Some(401), detail, .. })
                if detail == "test provider error"
        ));
    }
}
