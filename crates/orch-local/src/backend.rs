use std::path::{Path, PathBuf};
use std::sync::Arc;

use async_trait::async_trait;
use axum::body::Body;
use bytes::Bytes;
use orch_core::config::{MAX_DIR_ENTRIES, SKIP_DIRS};
use orch_core::error::{AppError, AppResult};
use orch_core::models::ModelInfo;
use orch_core::traits::SessionStore;
use orch_core::turn::{ResolvedTurnRuntime, TurnRuntimeResolver, TurnSupervisor};
use orch_core::util::display_relative;
use orch_core::wire::events::{BlobRef, SessionPageRequest, SessionPageResponse};
use orch_core::wire::models::{CloudDirListing, CloudProjectDto, CloudTreeEntry, CreateProjectRequest, StartTurnRequest};
use crate::{spawn_local_pty, GatewayLlmProvider, LocalBlobStore, LocalPtySession, SqliteMemory};
use rig_tools::workspace::{Local, Workspace};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use orch_core::server::backend::{BinaryStream, OpenedTerminal, OrchUser, TerminalSession};
use orch_core::server::hub::UserEventHub;
use orch_core::server::files::place_in_workspace;
use orch_core::server::service::{OrchEnvironment, OrchService, PreparedTurn, WorkspaceHandle};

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
    ws_path: PathBuf,
    blobs: LocalBlobStore,
    attachment_refs: Vec<BlobRef>,
}

#[async_trait]
impl TurnRuntimeResolver for LocalTurnResolver {
    async fn resolve(&self) -> AppResult<ResolvedTurnRuntime> {
        let attachments = if self.attachment_refs.is_empty() {
            Vec::new()
        } else {
            self.blobs
                .resolve_attachments(&self.ws_path, &self.attachment_refs)
                .await?
        };
        let root = Local.canonical(&self.ws_path);
        Ok(ResolvedTurnRuntime {
            workspace: Arc::new(Local),
            root: Some(root),
            remote_shell: None,
            attachments,
            keep_alive: None,
        })
    }
}

pub struct LocalEnv {
    pub memory: Arc<SqliteMemory>,
    pub blobs: LocalBlobStore,
    pub llm: Arc<GatewayLlmProvider>,
    pub scratch_dir: PathBuf,
    pub user_events: UserEventHub,
    pub shutdown: CancellationToken,
}

pub type LocalOrchBackend = OrchService<LocalEnv>;

impl LocalEnv {
    pub fn new_service(
        memory: SqliteMemory,
        blobs: LocalBlobStore,
        llm: GatewayLlmProvider,
        scratch_dir: PathBuf,
        shutdown: CancellationToken,
    ) -> Arc<LocalOrchBackend> {
        let supervisor = TurnSupervisor::new(shutdown.clone());
        let env = Arc::new(Self {
            memory: Arc::new(memory),
            blobs,
            llm: Arc::new(llm),
            scratch_dir,
            user_events: UserEventHub::new(),
            shutdown,
        });
        Arc::new(OrchService::new(env, supervisor))
    }

    fn resolve_scratch_dir(&self) -> AppResult<PathBuf> {
        std::fs::create_dir_all(&self.scratch_dir)
            .map_err(|e| AppError::other(format!("Failed to prepare scratch directory: {e}")))?;
        Ok(Local.canonical(&self.scratch_dir))
    }

    fn resolve_workspace_dir(&self, workspace: &str) -> AppResult<PathBuf> {
        let trimmed = workspace.trim();
        if trimmed.is_empty()
            || trimmed.eq_ignore_ascii_case("local://scratch")
            || trimmed.eq_ignore_ascii_case(orch_core::config::CLOUD_SCRATCH_WORKSPACE)
            || trimmed.eq_ignore_ascii_case("scratch")
        {
            return self.resolve_scratch_dir();
        }
        let path = PathBuf::from(trimmed);
        if !path.is_dir() {
            return Err(AppError::not_found(format!("Workspace directory not found: {trimmed}")));
        }
        Ok(Local.canonical(&path))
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

    async fn resolve_model(&self, model_id: &str) -> AppResult<ModelInfo> {
        self.llm.resolve_model(model_id).await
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
        let canonical_dir = Local.canonical(dir);
        let canonical_str = canonical_dir.to_string_lossy().into_owned();
        let name = if req.name.trim().is_empty() {
            canonical_dir
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| canonical_str.clone())
        } else {
            req.name.trim().to_string()
        };
        Ok(CloudProjectDto::from(self.memory.upsert_project(&name, &canonical_str).await?))
    }

    async fn delete_project(
        &self,
        user: &OrchUser,
        project_id: &str,
        supervisor: &TurnSupervisor,
    ) -> AppResult<()> {
        let proj = self
            .memory
            .get_project(project_id)
            .await?
            .ok_or_else(|| AppError::not_found("Project not found"))?;
        let session_ids = self
            .memory
            .list_session_ids_for_workspace(&proj.workspace)
            .await?;
        for sid in &session_ids {
            supervisor.cancel(&user.id, sid);
        }
        self.memory
            .delete_sessions_for_workspace(&proj.workspace)
            .await?;
        for sid in &session_ids {
            supervisor.evict(&user.id, sid);
        }
        self.memory.delete_project(project_id).await?;
        Ok(())
    }

    async fn list_sessions(
        &self,
        _user: &OrchUser,
        req: SessionPageRequest,
    ) -> AppResult<SessionPageResponse> {
        let limit = req.limit.unwrap_or(50);
        let normalized_ws = match req.workspace.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            None => None,
            Some(w)
                if w.eq_ignore_ascii_case("local://scratch")
                    || w.eq_ignore_ascii_case(orch_core::config::CLOUD_SCRATCH_WORKSPACE)
                    || w.eq_ignore_ascii_case("scratch") =>
            {
                Some(self.resolve_scratch_dir()?.to_string_lossy().into_owned())
            }
            Some(w) => {
                let p = Path::new(w);
                if p.exists() {
                    Some(Local.canonical(p).to_string_lossy().into_owned())
                } else {
                    Some(w.to_string())
                }
            }
        };
        self.memory
            .list_sessions_page(normalized_ws.as_deref(), limit, req.cursor.as_deref())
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
        _user: &OrchUser,
        session_id: &str,
        req: &StartTurnRequest,
        _model: &ModelInfo,
    ) -> AppResult<PreparedTurn> {
        let ws_path = self.resolve_workspace_dir(&req.workspace)?;
        let ws_str = ws_path.to_string_lossy().into_owned();

        let summary = self.memory.ensure_session(session_id, &ws_str).await?;
        let conversation = self.memory.load_conversation(session_id).await?;
        let initial_seq = orch_core::projection::last_seq_of(&conversation);

        let runtime: Arc<dyn TurnRuntimeResolver> = Arc::new(LocalTurnResolver {
            ws_path,
            blobs: self.blobs.clone(),
            attachment_refs: req.attachments.clone(),
        });

        Ok(PreparedTurn {
            initial_seq,
            conversation,
            existing_title: summary.title,
            workspace_key: ws_str.clone(),
            workspace_display: Some(ws_str),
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

    async fn open_workspace(&self, _user: &OrchUser, workspace: &str) -> AppResult<WorkspaceHandle> {
        let root = self.resolve_workspace_dir(workspace)?;
        Ok(WorkspaceHandle {
            key: root.to_string_lossy().into_owned(),
            root,
            workspace: Arc::new(Local),
            keep_alive: None,
        })
    }

    async fn list_tree(
        &self,
        _user: &OrchUser,
        workspace: &str,
        subpath: Option<&str>,
    ) -> AppResult<CloudDirListing> {
        let root = self.resolve_workspace_dir(workspace)?;
        let ws: Arc<dyn Workspace> = Arc::new(Local);
        let dir = place_in_workspace(&ws, &root, subpath.unwrap_or("."))?;
        let mut rd = tokio::fs::read_dir(&dir)
            .await
            .map_err(|e| AppError::not_found(format!("Failed to open directory: {e}")))?;
        let mut entries = Vec::new();
        let mut truncated = false;
        while let Some(entry) = rd
            .next_entry()
            .await
            .map_err(|e| AppError::other(format!("Failed to read dir: {e}")))?
        {
            let name = entry.file_name().to_string_lossy().into_owned();
            if SKIP_DIRS.contains(&name.as_str()) {
                continue;
            }
            let is_dir = entry.file_type().await.map(|ft| ft.is_dir()).unwrap_or(false);
            let rel = display_relative(&root, &entry.path());
            entries.push(CloudTreeEntry { name, path: rel, is_dir });
            if entries.len() >= MAX_DIR_ENTRIES {
                truncated = true;
                break;
            }
        }
        entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
        Ok(CloudDirListing { entries, truncated })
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
