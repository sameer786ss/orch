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
use orch_engine::models::ModelInfo;
use orch_engine::traits::{LlmProvider, SessionStore, WorkspaceRuntime};
use orch_engine::turn::{ResolvedTurnRuntime, TurnRuntimeResolver, TurnSupervisor};
use orch_protocol::events::{BlobRef, SessionPageRequest, SessionPageResponse};
use orch_protocol::models::{
    CloudDirListing, CloudFileContent, CloudFileListResponse, CloudProjectDto,
    CreateProjectRequest, StartTurnRequest,
};
use orch_runtime_local::{
    build_file_index, list_workspace_dir, read_binary_preview, read_text_preview,
    search_file_index, spawn_local_pty, CommandManager, FileIndex, GatewayLlmProvider,
    LocalBlobStore, LocalPtySession, LocalWorkspaceRuntime, SqliteMemory,
};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::backend::{BinaryStream, OpenedTerminal, OrchUser, TerminalSession};
use crate::events::UserEventHub;
use crate::service::{OrchEnvironment, OrchService, PreparedTurn};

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

struct LocalTurnResolver {
    ws_path: Option<PathBuf>,
    commands: CommandManager,
    blobs: LocalBlobStore,
    attachment_refs: Vec<BlobRef>,
    llm: Arc<GatewayLlmProvider>,
    user_id: String,
    platform: Option<String>,
    catalog_cache: ConnectorCatalogCache,
    accounts_cache: ConnectorAccountsCache,
}

#[async_trait]
impl TurnRuntimeResolver for LocalTurnResolver {
    async fn resolve(&self) -> AppResult<ResolvedTurnRuntime> {
        let attachments = if self.attachment_refs.is_empty() {
            Vec::new()
        } else {
            let stage_root = self.ws_path.clone().unwrap_or_else(std::env::temp_dir);
            self.blobs
                .resolve_attachments(&stage_root, &self.attachment_refs)
                .await?
        };
        let connector_tools = if let Some(transport) = self.llm.composio_transport() {
            let mgr = ConnectorManager::new_with_shared_caches(
                transport,
                self.user_id.clone(),
                self.catalog_cache.clone(),
                self.accounts_cache.clone(),
            );
            mgr.prepare_session(self.platform.as_deref().or(Some("desktop")))
                .await
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let ops: Arc<dyn WorkspaceRuntime> = Arc::new(LocalWorkspaceRuntime::new(
            self.ws_path.clone(),
            self.commands.clone(),
        ));
        Ok(ResolvedTurnRuntime {
            ops,
            attachments,
            connector_tools,
            keep_alive: None,
        })
    }
}

pub struct LocalEnv {
    pub memory: Arc<SqliteMemory>,
    pub blobs: LocalBlobStore,
    pub commands: CommandManager,
    pub llm: Arc<GatewayLlmProvider>,
    pub user_events: UserEventHub,
    pub file_index_cache: Cache<String, Arc<FileIndex>>,
    pub connector_catalog_cache: ConnectorCatalogCache,
    pub connector_accounts_cache: ConnectorAccountsCache,
    pub shutdown: CancellationToken,
}

pub type LocalOrchBackend = OrchService<LocalEnv>;

impl LocalEnv {
    pub fn new_service(
        memory: SqliteMemory,
        blobs: LocalBlobStore,
        llm: GatewayLlmProvider,
        shutdown: CancellationToken,
    ) -> Arc<LocalOrchBackend> {
        let supervisor = TurnSupervisor::new(shutdown.clone());
        let env = Arc::new(Self {
            memory: Arc::new(memory),
            blobs,
            commands: CommandManager::new(),
            llm: Arc::new(llm),
            user_events: UserEventHub::new(),
            file_index_cache: Cache::builder()
                .time_to_live(Duration::from_secs(30))
                .max_capacity(64)
                .build(),
            connector_catalog_cache: new_catalog_cache(),
            connector_accounts_cache: new_accounts_cache(),
            shutdown,
        });
        Arc::new(OrchService::new(env, supervisor))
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
impl OrchEnvironment for LocalEnv {
    fn shutdown(&self) -> CancellationToken {
        self.shutdown.clone()
    }

    fn user_events(&self) -> &UserEventHub {
        &self.user_events
    }

    fn session_store(&self) -> Arc<dyn SessionStore> {
        self.memory.clone()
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
        _user: &OrchUser,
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
        Ok(CloudProjectDto::from(self.memory.upsert_project(&name, raw_path).await?))
    }

    async fn delete_project(
        &self,
        _user: &OrchUser,
        project_id: &str,
        supervisor: &TurnSupervisor,
    ) -> AppResult<()> {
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
            supervisor.cancel(&sid);
        }
        self.memory.delete_project(project_id).await?;
        self.file_index_cache.invalidate(&proj.workspace).await;
        Ok(())
    }

    async fn list_sessions(
        &self,
        _user: &OrchUser,
        req: SessionPageRequest,
    ) -> AppResult<SessionPageResponse> {
        let limit = req.limit.unwrap_or(50);
        self.memory
            .list_sessions_page(req.workspace.as_deref(), limit, req.cursor.as_deref())
            .await
    }

    async fn verify_session_owner(&self, _user: &OrchUser, _session_id: &str) -> AppResult<()> {
        Ok(())
    }

    async fn delete_session(&self, _user: &OrchUser, session_id: &str) -> AppResult<Option<String>> {
        let existing = self.memory.get_session(session_id).await?;
        self.memory.delete_session(session_id).await?;
        Ok(existing.map(|s| s.workspace_path.unwrap_or_default()))
    }

    async fn prepare_turn(
        &self,
        user: &OrchUser,
        session_id: &str,
        req: &StartTurnRequest,
        _model: &ModelInfo,
    ) -> AppResult<PreparedTurn> {
        let ws_path = if req.workspace.trim().is_empty() {
            None
        } else {
            Some(self.resolve_workspace_dir(&req.workspace)?)
        };
        let ws_str = ws_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();

        let summary = self.memory.ensure_session(session_id, &ws_str).await?;
        let initial_seq = self.memory.latest_seq(session_id).await?;

        let runtime: Arc<dyn TurnRuntimeResolver> = Arc::new(LocalTurnResolver {
            ws_path,
            commands: self.commands.clone(),
            blobs: self.blobs.clone(),
            attachment_refs: req.attachments.clone(),
            llm: self.llm.clone(),
            user_id: user.id.clone(),
            platform: req.platform.clone(),
            catalog_cache: self.connector_catalog_cache.clone(),
            accounts_cache: self.connector_accounts_cache.clone(),
        });

        Ok(PreparedTurn {
            initial_seq,
            existing_title: summary.title,
            workspace_key: ws_str.clone(),
            workspace_display: (!ws_str.is_empty()).then_some(ws_str),
            environment_note: Some(format!(
                "Local Desktop Environment ({} / {})",
                std::env::consts::OS,
                std::env::consts::ARCH
            )),
            runtime,
            store: self.memory.clone(),
            llm: self.llm.clone(),
        })
    }

    async fn on_file_written(&self, workspace_key: &str) {
        self.file_index_cache.invalidate(workspace_key).await;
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

    async fn redeem_terminal_header(&self, _headers: &HeaderMap) -> AppResult<OrchUser> {
        Err(AppError::Unauthorized)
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
