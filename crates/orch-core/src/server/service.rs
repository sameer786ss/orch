use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use bytes::Bytes;
use moka::future::Cache;
use crate::error::{AppError, AppResult};
use crate::llm::parse_thinking_effort;
use crate::models::ModelInfo;
use crate::traits::{BlobWriter, LlmProvider, SessionStore};
use crate::turn::{StartTurnParams, TurnCallbacks, TurnRuntimeResolver, TurnSupervisor};
use crate::util::{is_safe_session_id, now_ms};
use crate::wire::events::{
    BlobRef, SessionPageRequest, SessionPageResponse, SessionRecordPage, SessionStreamEvent,
};
use crate::wire::models::{
    CloudDirListing, CloudFileContent, CloudFileListResponse, CloudProjectDto,
    CreateProjectRequest, StartTurnRequest, StartTurnResponse,
};
use rig::conversation::Conversation;
use rig_tools::workspace::Workspace;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::server::backend::{BinaryStream, OpenedTerminal, OrchBackend, OrchUser};
use crate::server::hub::UserEventHub;
use crate::server::files::{build_file_index, read_binary_preview, read_text_preview, search_file_index, FileIndex};

pub struct WorkspaceHandle {
    pub key: String,
    pub root: PathBuf,
    pub workspace: Arc<dyn Workspace>,
    pub keep_alive: Option<Arc<dyn std::any::Any + Send + Sync>>,
}

pub struct PreparedTurn {
    pub initial_seq: i64,
    pub conversation: Conversation,
    pub existing_title: Option<String>,
    pub workspace_key: String,
    pub workspace_display: Option<String>,
    pub environment_note: Option<String>,
    pub runtime: Arc<dyn TurnRuntimeResolver>,
    pub store: Arc<dyn SessionStore>,
    pub llm: Arc<dyn LlmProvider>,
}

#[async_trait]
pub trait OrchEnvironment: Send + Sync + 'static {
    fn is_draining(&self) -> bool {
        false
    }
    fn shutdown(&self) -> CancellationToken;
    fn user_events(&self) -> &UserEventHub;
    fn session_store(&self) -> Arc<dyn SessionStore>;

    async fn list_projects(&self, user: &OrchUser) -> AppResult<Vec<CloudProjectDto>>;
    async fn create_project(&self, user: &OrchUser, req: CreateProjectRequest) -> AppResult<CloudProjectDto>;
    async fn delete_project(
        &self,
        user: &OrchUser,
        project_id: &str,
        supervisor: &TurnSupervisor,
    ) -> AppResult<()>;
    async fn warm_project(&self, _user: &OrchUser, _project_id: &str) -> AppResult<()> {
        Ok(())
    }

    async fn list_sessions(&self, user: &OrchUser, req: SessionPageRequest) -> AppResult<SessionPageResponse>;
    async fn verify_session_owner(&self, user: &OrchUser, session_id: &str) -> AppResult<()>;
    async fn delete_session(&self, user: &OrchUser, session_id: &str) -> AppResult<Option<String>>;

    async fn resolve_model(&self, model_id: &str) -> AppResult<ModelInfo>;

    async fn prepare_turn(
        &self,
        user: &OrchUser,
        session_id: &str,
        req: &StartTurnRequest,
        model: &ModelInfo,
    ) -> AppResult<PreparedTurn>;

    async fn upload_blob(
        &self,
        user: &OrchUser,
        name: Option<&str>,
        mime_type: Option<&str>,
        width: Option<u32>,
        height: Option<u32>,
        bytes: Bytes,
    ) -> AppResult<BlobRef>;
    async fn download_blob(&self, user: &OrchUser, blob_id: &str) -> AppResult<BinaryStream>;

    async fn open_workspace(&self, user: &OrchUser, workspace: &str) -> AppResult<WorkspaceHandle>;
    async fn list_tree(
        &self,
        user: &OrchUser,
        workspace: &str,
        subpath: Option<&str>,
    ) -> AppResult<CloudDirListing>;

    async fn open_terminal(
        &self,
        user: &OrchUser,
        workspace: &str,
        cols: u16,
        rows: u16,
    ) -> AppResult<OpenedTerminal>;
}

struct ServiceBlobWriter<E: OrchEnvironment> {
    env: Arc<E>,
    user: OrchUser,
}

#[async_trait]
impl<E: OrchEnvironment> BlobWriter for ServiceBlobWriter<E> {
    async fn store_blob(
        &self,
        name: Option<&str>,
        mime_type: Option<&str>,
        bytes: Bytes,
    ) -> AppResult<BlobRef> {
        self.env
            .upload_blob(&self.user, name, mime_type, None, None, bytes)
            .await
    }
}

struct ServiceTurnCallbacks<E: OrchEnvironment> {
    env: Arc<E>,
    user_id: String,
    workspace_key: String,
    file_index_cache: Cache<String, Arc<FileIndex>>,
}

#[async_trait]
impl<E: OrchEnvironment> TurnCallbacks for ServiceTurnCallbacks<E> {
    async fn on_file_written(&self, _path: &str) {
        self.file_index_cache.invalidate(&self.workspace_key).await;
    }

    async fn on_session_changed(
        &self,
        session_id: &str,
        running: bool,
        title: Option<String>,
        last_seq: i64,
    ) {
        self.env.user_events().emit_session_changed(
            &self.user_id,
            session_id.to_string(),
            self.workspace_key.clone(),
            running,
            title,
            last_seq,
            now_ms(),
        );
    }

    async fn on_title_generated(
        &self,
        session_id: &str,
        title: String,
        last_seq: i64,
        running: bool,
    ) {
        self.env.user_events().emit_session_changed(
            &self.user_id,
            session_id.to_string(),
            self.workspace_key.clone(),
            running,
            Some(title),
            last_seq,
            now_ms(),
        );
    }
}

pub struct OrchService<E: OrchEnvironment> {
    pub env: Arc<E>,
    pub supervisor: TurnSupervisor,
    pub terminal_tickets: Cache<String, String>,
    pub file_index_cache: Cache<String, Arc<FileIndex>>,
}

impl<E: OrchEnvironment> OrchService<E> {
    pub fn new(env: Arc<E>, supervisor: TurnSupervisor) -> Self {
        Self {
            env,
            supervisor,
            terminal_tickets: Cache::builder()
                .time_to_live(Duration::from_secs(30))
                .max_capacity(4096)
                .build(),
            file_index_cache: Cache::builder()
                .time_to_live(Duration::from_secs(60))
                .max_capacity(256)
                .build(),
        }
    }
}

#[async_trait]
impl<E: OrchEnvironment> OrchBackend for OrchService<E> {
    fn is_draining(&self) -> bool {
        self.env.is_draining()
    }

    fn shutdown(&self) -> CancellationToken {
        self.env.shutdown()
    }

    fn user_events(&self) -> &UserEventHub {
        self.env.user_events()
    }

    async fn list_projects(&self, user: &OrchUser) -> AppResult<Vec<CloudProjectDto>> {
        self.env.list_projects(user).await
    }

    async fn create_project(&self, user: &OrchUser, req: CreateProjectRequest) -> AppResult<CloudProjectDto> {
        let project = self.env.create_project(user, req).await?;
        self.env.user_events().emit_projects_changed(&user.id);
        Ok(project)
    }

    async fn delete_project(&self, user: &OrchUser, project_id: &str) -> AppResult<()> {
        self.env
            .delete_project(user, project_id, &self.supervisor)
            .await?;
        self.env.user_events().emit_projects_changed(&user.id);
        Ok(())
    }

    async fn warm_project(&self, user: &OrchUser, project_id: &str) -> AppResult<()> {
        self.env.warm_project(user, project_id).await
    }

    async fn list_sessions(&self, user: &OrchUser, req: SessionPageRequest) -> AppResult<SessionPageResponse> {
        let mut page = self.env.list_sessions(user, req).await?;
        for s in &mut page.items {
            if self.supervisor.is_running(&user.id, &s.id) {
                s.running = true;
            }
        }
        Ok(page)
    }

    async fn session_history(
        &self,
        user: &OrchUser,
        session_id: &str,
        limit: usize,
        before: Option<i64>,
    ) -> AppResult<SessionRecordPage> {
        if !is_safe_session_id(session_id) {
            return Err(AppError::bad_request("Invalid sessionId"));
        }
        self.env.verify_session_owner(user, session_id).await?;
        self.env
            .session_store()
            .get_history(session_id, limit, before)
            .await
    }

    #[tracing::instrument(
        name = "orch.stream_session",
        skip(self, user),
        fields(user_id = %user.id, session_id = %session_id, after_seq = after_seq)
    )]
    async fn stream_session(
        &self,
        user: &OrchUser,
        session_id: &str,
        after_seq: i64,
    ) -> AppResult<mpsc::Receiver<SessionStreamEvent>> {
        if !is_safe_session_id(session_id) {
            return Err(AppError::bad_request("Invalid sessionId"));
        }
        self.env.verify_session_owner(user, session_id).await?;
        Ok(self.supervisor.stream_session(
            self.env.session_store(),
            &user.id,
            session_id.to_string(),
            after_seq,
        ))
    }

    async fn delete_session(&self, user: &OrchUser, session_id: &str) -> AppResult<()> {
        if !is_safe_session_id(session_id) {
            return Err(AppError::bad_request("Invalid sessionId"));
        }
        self.env.verify_session_owner(user, session_id).await?;
        self.supervisor.cancel(&user.id, session_id);
        let workspace = self.env.delete_session(user, session_id).await?;
        self.supervisor.evict(&user.id, session_id);
        if let Some(workspace) = workspace {
            self.env
                .user_events()
                .emit_session_deleted(&user.id, session_id.to_string(), workspace);
        }
        Ok(())
    }

    #[tracing::instrument(
        name = "orch.start_turn",
        skip(self, user, req),
        fields(
            user_id = %user.id,
            session_id = %session_id,
            workspace = %req.workspace,
            model = %req.model,
            thinking_effort = %req.thinking_effort
        )
    )]
    async fn start_turn(
        &self,
        user: &OrchUser,
        session_id: &str,
        idempotency_key: Option<&str>,
        req: StartTurnRequest,
    ) -> AppResult<StartTurnResponse> {
        if !is_safe_session_id(session_id) {
            return Err(AppError::bad_request("Invalid sessionId"));
        }
        let model = self.env.resolve_model(&req.model).await?;
        let thinking_effort =
            parse_thinking_effort(&req.thinking_effort, &model).map_err(AppError::bad_request)?;
        if req.prompt.trim().is_empty() && req.attachments.is_empty() {
            return Err(AppError::bad_request(
                "a prompt or at least one attachment is required",
            ));
        }

        let normalized_idempotency = idempotency_key
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(active) = self
            .supervisor
            .active_run(&user.id, session_id)
            .filter(|r| !r.is_finished())
            && (normalized_idempotency.is_none()
                || active.idempotency_key.as_deref() != normalized_idempotency)
        {
            self.env.verify_session_owner(user, session_id).await?;
            active.cancel.cancel();
            let _ = tokio::time::timeout(
                std::time::Duration::from_secs(10),
                active.wait_finished(),
            )
            .await;
        }

        let prepared = self.env.prepare_turn(user, session_id, &req, &model).await?;
        let callbacks: Arc<dyn TurnCallbacks> = Arc::new(ServiceTurnCallbacks {
            env: self.env.clone(),
            user_id: user.id.clone(),
            workspace_key: prepared.workspace_key,
            file_index_cache: self.file_index_cache.clone(),
        });

        let blobs: Arc<dyn BlobWriter> = Arc::new(ServiceBlobWriter {
            env: self.env.clone(),
            user: user.clone(),
        });

        self.supervisor
            .start_turn(StartTurnParams {
                user_id: user.id.clone(),
                session_id: session_id.to_string(),
                initial_seq: prepared.initial_seq,
                conversation: prepared.conversation,
                existing_title: prepared.existing_title,
                prompt: req.prompt.clone(),
                effective_prompt: req.prompt,
                model,
                thinking_effort,
                platform: req.platform,
                idempotency_key: idempotency_key.map(str::to_string),
                workspace_display: prepared.workspace_display,
                environment_note: prepared.environment_note,
                runtime: prepared.runtime,
                store: prepared.store,
                llm: prepared.llm,
                blobs,
                callbacks,
            })
            .await
    }

    async fn cancel_chat(&self, user: &OrchUser, session_id: &str) -> AppResult<()> {
        if !is_safe_session_id(session_id) {
            return Err(AppError::bad_request("Invalid sessionId"));
        }
        self.env.verify_session_owner(user, session_id).await?;
        self.supervisor.cancel(&user.id, session_id);
        Ok(())
    }

    async fn upload_blob(
        &self,
        user: &OrchUser,
        name: Option<&str>,
        mime_type: Option<&str>,
        width: Option<u32>,
        height: Option<u32>,
        bytes: Bytes,
    ) -> AppResult<BlobRef> {
        self.env
            .upload_blob(user, name, mime_type, width, height, bytes)
            .await
    }

    async fn download_blob(&self, user: &OrchUser, blob_id: &str) -> AppResult<BinaryStream> {
        self.env.download_blob(user, blob_id).await
    }

    #[tracing::instrument(
        name = "orch.list_files",
        skip(self, user),
        fields(user_id = %user.id, workspace = %workspace, query = ?query, limit = limit)
    )]
    async fn list_files(
        &self,
        user: &OrchUser,
        workspace: &str,
        query: Option<&str>,
        limit: usize,
    ) -> AppResult<CloudFileListResponse> {
        let handle = self.env.open_workspace(user, workspace).await?;
        let key = handle.key.clone();
        let ws = handle.workspace.clone();
        let root = handle.root.clone();
        let idx = self
            .file_index_cache
            .try_get_with(key, async move {
                let _keep = handle.keep_alive;
                build_file_index(ws, root).await.map(Arc::new)
            })
            .await
            .map_err(|e| AppError::other(e.to_string()))?;
        let capped = limit.clamp(1, 2000);
        let files = search_file_index(&idx, query.unwrap_or(""), capped);
        let truncated = idx.truncated || files.len() >= capped;
        Ok(CloudFileListResponse { files, truncated })
    }

    async fn list_tree(
        &self,
        user: &OrchUser,
        workspace: &str,
        subpath: Option<&str>,
    ) -> AppResult<CloudDirListing> {
        self.env.list_tree(user, workspace, subpath).await
    }

    #[tracing::instrument(
        name = "orch.read_text",
        skip(self, user),
        fields(user_id = %user.id, workspace = %workspace, path = %path)
    )]
    async fn read_text(&self, user: &OrchUser, workspace: &str, path: &str) -> AppResult<CloudFileContent> {
        let handle = self.env.open_workspace(user, workspace).await?;
        let _keep = handle.keep_alive;
        read_text_preview(handle.workspace, handle.root, path).await
    }

    #[tracing::instrument(
        name = "orch.read_binary",
        skip(self, user),
        fields(user_id = %user.id, workspace = %workspace, path = %path)
    )]
    async fn read_binary(&self, user: &OrchUser, workspace: &str, path: &str) -> AppResult<BinaryStream> {
        let handle = self.env.open_workspace(user, workspace).await?;
        let _keep = handle.keep_alive;
        read_binary_preview(handle.workspace, handle.root, path).await
    }

    async fn issue_terminal_ticket(&self, user: &OrchUser) -> AppResult<String> {
        let ticket = uuid::Uuid::new_v4().simple().to_string();
        self.terminal_tickets
            .insert(ticket.clone(), user.id.clone())
            .await;
        Ok(ticket)
    }

    async fn redeem_terminal_ticket(&self, ticket: Option<&str>) -> AppResult<OrchUser> {
        if let Some(tok) = ticket.map(str::trim).filter(|t| !t.is_empty())
            && let Some(uid) = self.terminal_tickets.remove(tok).await
        {
            return Ok(OrchUser { id: uid });
        }
        Err(AppError::Unauthorized)
    }

    #[tracing::instrument(
        name = "orch.open_terminal",
        skip(self, user),
        fields(user_id = %user.id, workspace = %workspace, cols = cols, rows = rows)
    )]
    async fn open_terminal(
        &self,
        user: &OrchUser,
        workspace: &str,
        cols: u16,
        rows: u16,
    ) -> AppResult<OpenedTerminal> {
        self.env.open_terminal(user, workspace, cols, rows).await
    }
}
