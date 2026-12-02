use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use axum::http::HeaderMap;
use bytes::Bytes;
use moka::future::Cache;
use orch_engine::error::{AppError, AppResult};
use orch_engine::llm::parse_thinking_effort;
use orch_engine::models::{resolve_static_model, ModelInfo};
use orch_engine::session::is_safe_session_id;
use orch_engine::traits::{LlmProvider, SessionStore};
use orch_engine::turn::{StartTurnParams, TurnCallbacks, TurnRuntimeResolver, TurnSupervisor};
use orch_engine::util::now_ms;
use orch_protocol::events::{
    BlobRef, SessionPageRequest, SessionPageResponse, SessionRecordPage, SessionStreamEvent,
};
use orch_protocol::models::{
    CloudDirListing, CloudFileContent, CloudFileListResponse, CloudProjectDto,
    CreateProjectRequest, StartTurnRequest, StartTurnResponse,
};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::backend::{BinaryStream, OpenedTerminal, OrchBackend, OrchUser};
use crate::events::UserEventHub;

pub struct PreparedTurn {
    pub initial_seq: i64,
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

    async fn prepare_turn(
        &self,
        user: &OrchUser,
        session_id: &str,
        req: &StartTurnRequest,
        model: &ModelInfo,
    ) -> AppResult<PreparedTurn>;
    async fn request_cancel(&self, _user: &OrchUser, _session_id: &str) -> AppResult<()> {
        Ok(())
    }
    async fn on_file_written(&self, _workspace_key: &str) {}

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

    async fn list_files(
        &self,
        user: &OrchUser,
        workspace: &str,
        query: Option<&str>,
        limit: usize,
    ) -> AppResult<CloudFileListResponse>;
    async fn list_tree(
        &self,
        user: &OrchUser,
        workspace: &str,
        subpath: Option<&str>,
    ) -> AppResult<CloudDirListing>;
    async fn read_text(&self, user: &OrchUser, workspace: &str, path: &str) -> AppResult<CloudFileContent>;
    async fn read_binary(&self, user: &OrchUser, workspace: &str, path: &str) -> AppResult<BinaryStream>;

    async fn redeem_terminal_header(&self, headers: &HeaderMap) -> AppResult<OrchUser>;
    async fn open_terminal(
        &self,
        user: &OrchUser,
        workspace: &str,
        cols: u16,
        rows: u16,
    ) -> AppResult<OpenedTerminal>;
}

struct ServiceTurnCallbacks<E: OrchEnvironment> {
    env: Arc<E>,
    user_id: String,
    workspace_key: String,
}

#[async_trait]
impl<E: OrchEnvironment> TurnCallbacks for ServiceTurnCallbacks<E> {
    async fn on_file_written(&self, _path: &str) {
        self.env.on_file_written(&self.workspace_key).await;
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
            if self.supervisor.is_running(&s.id) {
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
            session_id.to_string(),
            after_seq,
        ))
    }

    async fn delete_session(&self, user: &OrchUser, session_id: &str) -> AppResult<()> {
        if !is_safe_session_id(session_id) {
            return Err(AppError::bad_request("Invalid sessionId"));
        }
        self.supervisor.cancel(session_id);
        if let Some(workspace) = self.env.delete_session(user, session_id).await? {
            self.env
                .user_events()
                .emit_session_deleted(&user.id, session_id.to_string(), workspace);
        }
        Ok(())
    }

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
        let model = resolve_static_model(&req.model)
            .map(|m| m.to_model_info())
            .ok_or_else(|| AppError::bad_request(format!("Unsupported model: {}", req.model)))?;
        let thinking_effort =
            parse_thinking_effort(&req.thinking_effort, &model).map_err(AppError::bad_request)?;
        if req.prompt.trim().is_empty() && req.attachments.is_empty() {
            return Err(AppError::bad_request(
                "a prompt or at least one attachment is required",
            ));
        }

        let prepared = self.env.prepare_turn(user, session_id, &req, &model).await?;
        let callbacks: Arc<dyn TurnCallbacks> = Arc::new(ServiceTurnCallbacks {
            env: self.env.clone(),
            user_id: user.id.clone(),
            workspace_key: prepared.workspace_key,
        });

        self.supervisor
            .start_turn(StartTurnParams {
                session_id: session_id.to_string(),
                initial_seq: prepared.initial_seq,
                existing_title: prepared.existing_title,
                prompt: req.prompt.clone(),
                effective_prompt: req.prompt,
                model,
                thinking_effort,
                idempotency_key: idempotency_key.map(str::to_string),
                workspace_display: prepared.workspace_display,
                environment_note: prepared.environment_note,
                runtime: prepared.runtime,
                store: prepared.store,
                llm: prepared.llm,
                callbacks,
            })
            .await
    }

    async fn cancel_chat(&self, user: &OrchUser, session_id: &str) -> AppResult<()> {
        if !is_safe_session_id(session_id) {
            return Err(AppError::bad_request("Invalid sessionId"));
        }
        self.env.verify_session_owner(user, session_id).await?;
        self.supervisor.cancel(session_id);
        self.env.request_cancel(user, session_id).await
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

    async fn list_files(
        &self,
        user: &OrchUser,
        workspace: &str,
        query: Option<&str>,
        limit: usize,
    ) -> AppResult<CloudFileListResponse> {
        self.env.list_files(user, workspace, query, limit).await
    }

    async fn list_tree(
        &self,
        user: &OrchUser,
        workspace: &str,
        subpath: Option<&str>,
    ) -> AppResult<CloudDirListing> {
        self.env.list_tree(user, workspace, subpath).await
    }

    async fn read_text(&self, user: &OrchUser, workspace: &str, path: &str) -> AppResult<CloudFileContent> {
        self.env.read_text(user, workspace, path).await
    }

    async fn read_binary(&self, user: &OrchUser, workspace: &str, path: &str) -> AppResult<BinaryStream> {
        self.env.read_binary(user, workspace, path).await
    }

    async fn issue_terminal_ticket(&self, user: &OrchUser) -> AppResult<String> {
        let ticket = uuid::Uuid::new_v4().simple().to_string();
        self.terminal_tickets
            .insert(ticket.clone(), user.id.clone())
            .await;
        Ok(ticket)
    }

    async fn redeem_terminal_ticket(
        &self,
        ticket: Option<&str>,
        headers: &HeaderMap,
    ) -> AppResult<OrchUser> {
        if let Some(tok) = ticket.map(str::trim).filter(|t| !t.is_empty())
            && let Some(uid) = self.terminal_tickets.remove(tok).await
        {
            return Ok(OrchUser { id: uid });
        }
        self.env.redeem_terminal_header(headers).await
    }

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
