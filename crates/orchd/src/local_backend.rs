use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use axum::body::Body;
use axum::http::HeaderMap;
use bytes::Bytes;
use moka::future::Cache;
use orch_engine::connectors::{
    new_accounts_cache, new_catalog_cache, ConnectorAccountsCache, ConnectorCatalogCache,
    ConnectorManager,
};
use orch_engine::error::{AppError, AppResult};
use orch_engine::llm::parse_thinking_effort;
use orch_engine::models::resolve_static_model;
use orch_engine::session::is_safe_session_id;
use orch_engine::traits::{LlmProvider, SessionStore, WorkspaceRuntime};
use orch_engine::turn::{StartTurnParams, TurnCallbacks, TurnSupervisor};
use orch_engine::util::now_ms;
use orch_protocol::events::{BlobRef, SessionPageRequest, SessionPageResponse, SessionRecordPage};
use orch_protocol::models::{
    CloudChatStreamRequest, CloudDirListing, CloudFileContent, CloudFileListResponse,
    CloudProjectDto, CreateProjectRequest,
};
use orch_runtime_local::{
    build_file_index, list_workspace_dir, read_binary_preview, read_text_preview,
    search_file_index, spawn_local_pty, CommandManager, FileIndex, GatewayLlmProvider,
    LocalBlobStore, LocalPtySession, LocalWorkspaceRuntime, SqliteMemory,
};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::backend::{BinaryStream, OpenedTerminal, OrchBackend, OrchUser, TerminalSession};
use crate::events::UserEventHub;

struct LocalTerminalAdapter {
    pty: LocalPtySession,
}

#[async_trait]
impl TerminalSession for LocalTerminalAdapter {
    async fn write(&self, data: Vec<u8>) -> AppResult<()> {
        self.pty.write(&data)
    }

    async fn resize(&self, cols: u16, rows: u16) -> AppResult<()> {
        self.pty.resize(cols, rows)
    }

    fn kill(&self) {
        self.pty.kill();
    }
}

struct LocalTurnCallbacks {
    user_events: UserEventHub,
    file_index_cache: Cache<String, Arc<FileIndex>>,
    workspace: String,
    user_id: String,
}

#[async_trait]
impl TurnCallbacks for LocalTurnCallbacks {
    async fn on_file_written(&self, _path: &str) {
        self.file_index_cache.invalidate(&self.workspace).await;
    }

    async fn on_session_changed(
        &self,
        session_id: &str,
        running: bool,
        title: Option<String>,
        last_seq: i64,
    ) {
        self.user_events.emit_session_changed(
            &self.user_id,
            session_id.to_string(),
            self.workspace.clone(),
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
        self.user_events.emit_session_changed(
            &self.user_id,
            session_id.to_string(),
            self.workspace.clone(),
            running,
            Some(title),
            last_seq,
            now_ms(),
        );
    }
}

pub struct LocalOrchBackend {
    pub memory: Arc<SqliteMemory>,
    pub blobs: LocalBlobStore,
    pub commands: CommandManager,
    pub supervisor: TurnSupervisor,
    pub llm: Arc<GatewayLlmProvider>,
    pub user_events: UserEventHub,
    pub file_index_cache: Cache<String, Arc<FileIndex>>,
    pub terminal_tickets: Cache<String, String>,
    pub connector_catalog_cache: ConnectorCatalogCache,
    pub connector_accounts_cache: ConnectorAccountsCache,
    pub shutdown: CancellationToken,
}

impl LocalOrchBackend {
    pub fn new(
        memory: SqliteMemory,
        blobs: LocalBlobStore,
        llm: GatewayLlmProvider,
        shutdown: CancellationToken,
    ) -> Self {
        Self {
            memory: Arc::new(memory),
            blobs,
            commands: CommandManager::new(),
            supervisor: TurnSupervisor::new(shutdown.clone()),
            llm: Arc::new(llm),
            user_events: UserEventHub::new(),
            file_index_cache: Cache::builder()
                .time_to_live(Duration::from_secs(30))
                .max_capacity(64)
                .build(),
            terminal_tickets: Cache::builder()
                .time_to_live(Duration::from_secs(30))
                .max_capacity(128)
                .build(),
            connector_catalog_cache: new_catalog_cache(),
            connector_accounts_cache: new_accounts_cache(),
            shutdown,
        }
    }

    fn resolve_workspace_dir(&self, workspace: &str) -> AppResult<PathBuf> {
        let trimmed = workspace.trim();
        if trimmed.is_empty() {
            return Err(AppError::bad_request("workspace path is required"));
        }
        let path = PathBuf::from(trimmed);
        if !path.is_dir() {
            return Err(AppError::not_found(format!("Workspace directory not found: {trimmed}")));
        }
        Ok(path)
    }

    async fn load_index(&self, workspace: &str) -> AppResult<Arc<FileIndex>> {
        let dir = self.resolve_workspace_dir(workspace)?;
        let key = workspace.to_string();
        self.file_index_cache
            .try_get_with(key, async move {
                let idx = tokio::task::spawn_blocking(move || build_file_index(&dir))
                    .await
                    .map_err(|e| AppError::other(format!("Index task failed: {e}")))?;
                Ok::<_, AppError>(Arc::new(idx))
            })
            .await
            .map_err(|e| AppError::other(e.to_string()))
    }
}

#[async_trait]
impl OrchBackend for LocalOrchBackend {
    fn shutdown(&self) -> CancellationToken {
        self.shutdown.clone()
    }

    fn user_events(&self) -> &UserEventHub {
        &self.user_events
    }

    async fn list_projects(&self, _user: &OrchUser) -> AppResult<Vec<CloudProjectDto>> {
        Ok(self
            .memory
            .list_projects()
            .await?
            .into_iter()
            .map(CloudProjectDto::from)
            .collect())
    }

    async fn create_project(
        &self,
        user: &OrchUser,
        req: CreateProjectRequest,
    ) -> AppResult<CloudProjectDto> {
        let raw_path = req
            .path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::bad_request("Local project path is required"))?;
        let dir = Path::new(raw_path);
        if !dir.is_dir() {
            return Err(AppError::bad_request(format!("Directory does not exist: {raw_path}")));
        }
        let name = if req.name.trim().is_empty() {
            dir.file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| raw_path.to_string())
        } else {
            req.name.trim().to_string()
        };
        let rec = self.memory.upsert_project(&name, raw_path).await?;
        self.user_events.emit_projects_changed(&user.id);
        Ok(CloudProjectDto::from(rec))
    }

    async fn delete_project(&self, user: &OrchUser, project_id: &str) -> AppResult<()> {
        let proj = self
            .memory
            .get_project(project_id)
            .await?
            .ok_or_else(|| AppError::not_found("Project not found"))?;
        let deleted_sessions = self
            .memory
            .delete_sessions_for_workspace(&proj.workspace)
            .await?;
        for sid in deleted_sessions {
            self.supervisor.cancel(&sid);
        }
        self.memory.delete_project(project_id).await?;
        self.file_index_cache.invalidate(&proj.workspace).await;
        self.user_events.emit_projects_changed(&user.id);
        Ok(())
    }

    async fn list_sessions(
        &self,
        _user: &OrchUser,
        req: SessionPageRequest,
    ) -> AppResult<SessionPageResponse> {
        let limit = req.limit.unwrap_or(50);
        let mut page = self
            .memory
            .list_sessions_page(req.workspace.as_deref(), limit, req.cursor.as_deref())
            .await?;
        for s in &mut page.items {
            s.running = self.supervisor.is_running(&s.id);
        }
        Ok(page)
    }

    async fn session_history(
        &self,
        _user: &OrchUser,
        session_id: &str,
        limit: usize,
        before: Option<i64>,
    ) -> AppResult<SessionRecordPage> {
        if !is_safe_session_id(session_id) {
            return Err(AppError::bad_request("Invalid sessionId"));
        }
        self.memory.get_history(session_id, limit, before).await
    }

    async fn stream_session(
        &self,
        _user: &OrchUser,
        session_id: &str,
        after_seq: i64,
    ) -> AppResult<mpsc::Receiver<Bytes>> {
        if !is_safe_session_id(session_id) {
            return Err(AppError::bad_request("Invalid sessionId"));
        }
        let store: Arc<dyn SessionStore> = self.memory.clone();
        Ok(self
            .supervisor
            .stream_session(store, session_id.to_string(), after_seq))
    }

    async fn delete_session(&self, user: &OrchUser, session_id: &str) -> AppResult<()> {
        if !is_safe_session_id(session_id) {
            return Err(AppError::bad_request("Invalid sessionId"));
        }
        self.supervisor.cancel(session_id);
        let existing = self.memory.get_session(session_id).await?;
        self.memory.delete_session(session_id).await?;
        if let Some(s) = existing {
            self.user_events.emit_session_deleted(
                &user.id,
                session_id.to_string(),
                s.workspace_path.unwrap_or_default(),
            );
        }
        Ok(())
    }

    async fn start_chat(
        &self,
        user: &OrchUser,
        req: CloudChatStreamRequest,
    ) -> AppResult<mpsc::Receiver<Bytes>> {
        if !is_safe_session_id(&req.session_id) {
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

        let ws_path = if req.workspace.trim().is_empty() {
            None
        } else {
            Some(self.resolve_workspace_dir(&req.workspace)?)
        };
        let ws_str = ws_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();

        if let Some(rx) = self.supervisor.check_or_attach_idempotent(
            self.memory.clone(),
            &req.session_id,
            req.idempotency_key.as_deref(),
        )? {
            return Ok(rx);
        }

        let summary = self.memory.ensure_session(&req.session_id, &ws_str).await?;
        let initial_seq = self.memory.latest_seq(&req.session_id).await?;

        let attachments = if req.attachments.is_empty() {
            Vec::new()
        } else {
            let stage_root = ws_path
                .clone()
                .unwrap_or_else(std::env::temp_dir);
            self.blobs.resolve_attachments(&stage_root, &req.attachments).await?
        };

        let connector_tools = if let Some(transport) = self.llm.composio_transport() {
            let mgr = ConnectorManager::new_with_shared_caches(
                transport,
                user.id.clone(),
                self.connector_catalog_cache.clone(),
                self.connector_accounts_cache.clone(),
            );
            mgr.prepare_session(req.platform.as_deref().or(Some("desktop")))
                .await
                .unwrap_or_default()
        } else {
            Vec::new()
        };

        let ops: Arc<dyn WorkspaceRuntime> = Arc::new(LocalWorkspaceRuntime::new(
            ws_path.clone(),
            self.commands.clone(),
        ));
        let store: Arc<dyn SessionStore> = self.memory.clone();
        let callbacks: Arc<dyn TurnCallbacks> = Arc::new(LocalTurnCallbacks {
            user_events: self.user_events.clone(),
            file_index_cache: self.file_index_cache.clone(),
            workspace: ws_str.clone(),
            user_id: user.id.clone(),
        });

        self.supervisor
            .start_turn(StartTurnParams {
                session_id: req.session_id,
                initial_seq,
                existing_title: summary.title,
                prompt: req.prompt.clone(),
                effective_prompt: req.prompt,
                attachments,
                model,
                thinking_effort,
                idempotency_key: req.idempotency_key,
                workspace_display: (!ws_str.is_empty()).then_some(ws_str),
                environment_note: Some(format!(
                    "Local Desktop Environment ({} / {})",
                    std::env::consts::OS,
                    std::env::consts::ARCH
                )),
                connector_tools,
                ops,
                store,
                llm: self.llm.clone(),
                callbacks,
                keep_alive: None,
            })
            .await
    }

    async fn cancel_chat(&self, _user: &OrchUser, session_id: &str) -> AppResult<()> {
        self.supervisor.cancel(session_id);
        Ok(())
    }

    async fn upload_blob(
        &self,
        _user: &OrchUser,
        name: Option<&str>,
        mime_type: Option<&str>,
        _width: Option<u32>,
        _height: Option<u32>,
        bytes: Bytes,
    ) -> AppResult<BlobRef> {
        let name = name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("attachment.bin");
        let mime = mime_type
            .map(|s| s.split(';').next().unwrap_or(s).trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("application/octet-stream");
        self.blobs.put_blob(name, mime, &bytes).await
    }

    async fn download_blob(&self, _user: &OrchUser, blob_id: &str) -> AppResult<BinaryStream> {
        let (bytes, mime, _name) = self.blobs.get_blob(blob_id).await?;
        let len = bytes.len() as u64;
        Ok(BinaryStream {
            body: Body::from(bytes),
            content_type: mime,
            content_length: Some(len),
            etag: None,
            cache_control: Some("private, max-age=31536000, immutable".to_string()),
        })
    }

    async fn list_files(
        &self,
        _user: &OrchUser,
        workspace: &str,
        query: Option<&str>,
        limit: usize,
    ) -> AppResult<CloudFileListResponse> {
        let idx = self.load_index(workspace).await?;
        let capped = limit.clamp(1, 2000);
        let files = search_file_index(&idx, query.unwrap_or(""), capped);
        let truncated = idx.truncated || files.len() >= capped;
        Ok(CloudFileListResponse { files, truncated })
    }

    async fn list_tree(
        &self,
        _user: &OrchUser,
        workspace: &str,
        subpath: Option<&str>,
    ) -> AppResult<CloudDirListing> {
        let dir = self.resolve_workspace_dir(workspace)?;
        list_workspace_dir(&dir, subpath).await
    }

    async fn read_text(
        &self,
        _user: &OrchUser,
        workspace: &str,
        path: &str,
    ) -> AppResult<CloudFileContent> {
        let dir = self.resolve_workspace_dir(workspace)?;
        read_text_preview(&dir, path).await
    }

    async fn read_binary(
        &self,
        _user: &OrchUser,
        workspace: &str,
        path: &str,
    ) -> AppResult<BinaryStream> {
        let dir = self.resolve_workspace_dir(workspace)?;
        let (bytes, mime) = read_binary_preview(&dir, path).await?;
        let len = bytes.len() as u64;
        Ok(BinaryStream {
            body: Body::from(bytes),
            content_type: mime,
            content_length: Some(len),
            etag: None,
            cache_control: Some("private, max-age=30".to_string()),
        })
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
        _headers: &HeaderMap,
    ) -> AppResult<OrchUser> {
        let tok = ticket
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .ok_or(AppError::Unauthorized)?;
        let uid = self
            .terminal_tickets
            .remove(tok)
            .await
            .ok_or(AppError::Unauthorized)?;
        Ok(OrchUser { id: uid })
    }

    async fn open_terminal(
        &self,
        _user: &OrchUser,
        workspace: &str,
        cols: u16,
        rows: u16,
    ) -> AppResult<OpenedTerminal> {
        let dir = self.resolve_workspace_dir(workspace)?;
        let mut pty = spawn_local_pty(&dir, cols, rows)?;
        let output_rx = std::mem::replace(&mut pty.output_rx, mpsc::channel(1).1);
        Ok(OpenedTerminal {
            session: Arc::new(LocalTerminalAdapter { pty }),
            output_rx,
        })
    }
}
