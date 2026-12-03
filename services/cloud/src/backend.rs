use std::sync::Arc;

use async_trait::async_trait;
use axum::body::Body;
use axum::http::HeaderMap;
use bytes::Bytes;
use futures::StreamExt;
use orch_engine::config as hconfig;
use orch_engine::connector_tools::client::ComposioTransport;
use orch_engine::connectors::ConnectorManager;
use orch_engine::error::{AppError, AppResult};
use orch_engine::llm::{build_client_with_http, ChatClient};
use orch_engine::media;
use orch_engine::models::ModelInfo;
use orch_engine::persistence::AttachmentRef;
use orch_engine::traits::{
    LlmProvider, SessionStore, SummarizerBackend, WebSearchBackend, WorkspaceRuntime,
};
use orch_engine::turn::{ResolvedTurnRuntime, TurnRuntimeResolver, TurnSupervisor};
use orch_engine::util::safe_file_name;
use orch_protocol::events::{BlobRef, SessionPageRequest, SessionPageResponse};
use orch_protocol::models::{
    CloudDirListing, CloudFileContent, CloudFileListResponse, CloudProjectDto,
    CreateProjectRequest, StartTurnRequest,
};
use orch_runtime_cloud::{
    config as cloud_cfg, workspace, CloudBlobStore, CloudSessionStore, CloudWorkspace,
    CloudWorkspaceRuntime, E2bPtySession, SandboxLease,
};
use orchd::{BinaryStream, OpenedTerminal, OrchEnvironment, OrchService, OrchUser, PreparedTurn, TerminalSession};
use tokio::sync::mpsc;
use tokio_util::io::ReaderStream;
use tokio_util::sync::CancellationToken;

use crate::gateway::composio::InProcessComposioTransport;
use crate::gateway::tavily::InProcessWebSearchBackend;
use crate::gateway::openai::OpenAiHttp;
use crate::gateway::utility::{generate_title, InProcessSummarizerBackend};
use crate::shared::auth;
use crate::state::ServerState;

struct E2bTerminalAdapter {
    pty: E2bPtySession,
}

#[async_trait]
impl TerminalSession for E2bTerminalAdapter {
    async fn write(&self, data: Vec<u8>) -> AppResult<()> {
        self.pty.write(data).await
    }

    async fn resize(&self, cols: u16, rows: u16) -> AppResult<()> {
        self.pty.resize(cols, rows).await
    }

    fn kill(&self) {
        self.pty.kill();
    }
}

struct CloudLlmProvider {
    state: ServerState,
    user_id: String,
}

#[async_trait]
impl LlmProvider for CloudLlmProvider {
    fn chat_client(&self) -> AppResult<ChatClient> {
        Ok(build_client_with_http(
            "http://inprocess",
            OpenAiHttp {
                state: self.state.clone(),
                user_id: self.user_id.clone(),
            },
        ))
    }

    fn summarizer(&self) -> Arc<dyn SummarizerBackend> {
        Arc::new(InProcessSummarizerBackend {
            state: self.state.clone(),
            user_id: self.user_id.clone(),
        })
    }

    fn web_search(&self) -> Arc<dyn WebSearchBackend> {
        Arc::new(InProcessWebSearchBackend {
            state: self.state.clone(),
            user_id: self.user_id.clone(),
        })
    }

    fn composio_transport(&self) -> Option<Arc<dyn ComposioTransport>> {
        Some(Arc::new(InProcessComposioTransport {
            state: self.state.clone(),
            user_id: self.user_id.clone(),
        }))
    }

    async fn generate_title(&self, prompt: &str) -> AppResult<String> {
        generate_title(&self.state, &self.user_id, prompt)
            .await
            .map_err(|e| AppError::Gateway {
                status: e.status.as_u16(),
                body: e.message().to_string(),
            })
    }
}

async fn stage_attachments(
    blobs: &CloudBlobStore,
    user_id: &str,
    lease: &SandboxLease,
    refs: &[BlobRef],
) -> AppResult<Vec<AttachmentRef>> {
    if refs.is_empty() {
        return Ok(Vec::new());
    }
    let loaded = blobs.load_user_blobs(user_id, refs).await?;
    let client = &lease.manager.client;
    futures::future::try_join_all(loaded.into_iter().map(|(blob, bytes)| async move {
        let safe_name = safe_file_name(&blob.name);
        let staged_path = format!(
            "{}/{}_{}",
            cloud_cfg::UPLOAD_DIR,
            &blob.blob_id[..8.min(blob.blob_id.len())],
            safe_name
        );
        client.write_bytes(&lease.conn, &staged_path, &bytes).await?;
        let is_image = media::is_image_mime(&blob.mime_type) || media::is_image_ext(&blob.name);
        Ok(AttachmentRef {
            path: staged_path,
            name: blob.name,
            is_image,
            blob_id: Some(blob.blob_id),
            sha256: Some(blob.sha256),
            mime_type: Some(blob.mime_type),
            size_bytes: Some(bytes.len() as u64),
            width: blob.width,
            height: blob.height,
            raw_bytes: Some(bytes.to_vec()),
        })
    }))
    .await
}

struct CloudTurnResolver {
    state: ServerState,
    user_id: String,
    cw: CloudWorkspace,
    doc_id: String,
    attachment_refs: Vec<BlobRef>,
    platform: Option<String>,
    llm: Arc<dyn LlmProvider>,
}

#[async_trait]
impl TurnRuntimeResolver for CloudTurnResolver {
    async fn resolve(&self) -> AppResult<ResolvedTurnRuntime> {
        let connectors_fut = async {
            if let Some(transport) = self.llm.composio_transport() {
                let mgr = ConnectorManager::new_with_shared_caches(
                    transport,
                    self.user_id.clone(),
                    self.state.connector_catalog_cache.clone(),
                    self.state.connector_accounts_cache.clone(),
                );
                Ok::<_, AppError>(
                    mgr.prepare_session(self.platform.as_deref().or(Some("web")))
                        .await
                        .unwrap_or_default(),
                )
            } else {
                Ok(Vec::new())
            }
        };

        let (lease_raw, connector_tools) = tokio::try_join!(
            self.state.sandbox_manager.acquire(&self.user_id, &self.cw),
            connectors_fut,
        )?;
        let lease = Arc::new(lease_raw);
        let attachments =
            stage_attachments(&self.state.blobs, &self.user_id, &lease, &self.attachment_refs)
                .await?;
        let ops: Arc<dyn WorkspaceRuntime> = Arc::new(CloudWorkspaceRuntime {
            lease: lease.clone(),
            repo_dir: self.cw.repo_dir.clone(),
            workspace_doc_id: self.doc_id.clone(),
        });

        Ok(ResolvedTurnRuntime {
            ops,
            attachments,
            connector_tools,
            keep_alive: Some(lease),
        })
    }
}

#[derive(Clone)]
pub struct CloudEnv {
    state: ServerState,
}

pub type CloudOrchBackend = OrchService<CloudEnv>;

impl CloudEnv {
    pub fn new_service(state: ServerState) -> Arc<CloudOrchBackend> {
        let supervisor = state.supervisor.clone();
        Arc::new(OrchService::new(Arc::new(Self { state }), supervisor))
    }

    async fn verify_session_owner_rec(
        &self,
        user_id: &str,
        session_id: &str,
    ) -> AppResult<orch_runtime_cloud::CloudSessionRecord> {
        let rec = self
            .state
            .db
            .get_session(session_id)
            .await?
            .ok_or_else(|| AppError::not_found("Session not found"))?;
        if rec.user_id != user_id {
            return Err(AppError::forbidden("Session does not belong to user"));
        }
        Ok(rec)
    }
}

#[async_trait]
impl OrchEnvironment for CloudEnv {
    fn is_draining(&self) -> bool {
        self.state.is_draining()
    }

    fn shutdown(&self) -> CancellationToken {
        self.state.shutdown.clone()
    }

    fn user_events(&self) -> &orchd::UserEventHub {
        &self.state.user_events
    }

    fn session_store(&self) -> Arc<dyn SessionStore> {
        Arc::new(CloudSessionStore::new(self.state.db.clone()))
    }

    async fn list_projects(&self, user: &OrchUser) -> AppResult<Vec<CloudProjectDto>> {
        let workspaces = self.state.db.list_workspaces(&user.id).await?;
        Ok(workspaces
            .into_iter()
            .filter(|ws| !ws.workspace_uri.eq_ignore_ascii_case(hconfig::CLOUD_SCRATCH_WORKSPACE))
            .map(CloudProjectDto::from)
            .collect())
    }

    async fn create_project(
        &self,
        user: &OrchUser,
        req: CreateProjectRequest,
    ) -> AppResult<CloudProjectDto> {
        let ws = workspace::from_create(&req.name, req.path.as_deref(), req.repo_url.as_deref())?;
        let doc_id = workspace::workspace_doc_id(&user.id, &ws.uri);
        if self.state.db.get_workspace(&doc_id).await?.is_some() {
            return Err(AppError::conflict(format!("Project '{}' already exists.", ws.name)));
        }
        let rec = self
            .state
            .db
            .save_workspace(&doc_id, &user.id, &ws.name, &ws.uri, &ws.repo_url, &ws.repo_dir, false)
            .await?;
        Ok(CloudProjectDto::from(rec))
    }

    async fn delete_project(
        &self,
        user: &OrchUser,
        project_id: &str,
        supervisor: &TurnSupervisor,
    ) -> AppResult<()> {
        let rec = self
            .state
            .db
            .get_workspace(project_id)
            .await?
            .ok_or_else(|| AppError::not_found("Project not found"))?;
        if rec.user_id != user.id {
            return Err(AppError::forbidden("Project does not belong to user"));
        }
        if rec.workspace_uri.eq_ignore_ascii_case(hconfig::CLOUD_SCRATCH_WORKSPACE) {
            return Err(AppError::bad_request("Cannot delete the scratch workspace"));
        }
        let session_ids = self
            .state
            .db
            .list_all_session_ids_for_workspace(&user.id, &rec.workspace_uri)
            .await?;
        for sid in &session_ids {
            supervisor.cancel(sid);
            let _ = self.state.db.request_cancel(sid).await;
        }
        self.state
            .sandbox_manager
            .destroy_workspace(&rec.id, &rec.sandbox_id)
            .await?;
        self.state
            .db
            .delete_workspace_atomic(&rec.id, &user.id, &rec.workspace_uri)
            .await?;
        Ok(())
    }

    async fn warm_project(&self, user: &OrchUser, project_id: &str) -> AppResult<()> {
        let rec = self
            .state
            .db
            .get_workspace(project_id)
            .await?
            .ok_or_else(|| AppError::not_found("Project not found"))?;
        if rec.user_id != user.id {
            return Err(AppError::forbidden("Project does not belong to user"));
        }
        let cw = CloudWorkspace {
            uri: rec.workspace_uri,
            name: rec.name,
            repo_dir: rec.repo_dir,
            repo_url: rec.repo_url,
            is_scratch: false,
        };
        let mgr = self.state.sandbox_manager.clone();
        let uid = user.id.clone();
        tokio::spawn(async move {
            let _ = mgr.acquire(&uid, &cw).await;
        });
        Ok(())
    }

    async fn list_sessions(
        &self,
        user: &OrchUser,
        req: SessionPageRequest,
    ) -> AppResult<SessionPageResponse> {
        let workspace_filter = req
            .workspace
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|w| workspace::normalize(w).map(|cw| cw.uri))
            .transpose()?;
        self.state
            .db
            .list_sessions_page(
                &user.id,
                workspace_filter.as_deref(),
                req.limit.unwrap_or(50),
                req.cursor.as_deref(),
            )
            .await
    }

    async fn verify_session_owner(&self, user: &OrchUser, session_id: &str) -> AppResult<()> {
        self.verify_session_owner_rec(&user.id, session_id).await?;
        Ok(())
    }

    async fn delete_session(&self, user: &OrchUser, session_id: &str) -> AppResult<Option<String>> {
        let rec = self.verify_session_owner_rec(&user.id, session_id).await?;
        let _ = self.state.db.request_cancel(session_id).await;
        self.state.db.delete_session_atomic(session_id).await?;
        Ok(Some(rec.workspace_uri))
    }

    async fn prepare_turn(
        &self,
        user: &OrchUser,
        session_id: &str,
        req: &StartTurnRequest,
        model: &ModelInfo,
    ) -> AppResult<PreparedTurn> {
        let cw = workspace::normalize(&req.workspace)?;
        let budget_fut = async {
            self.state
                .require_budget(&user.id)
                .await
                .map_err(|e| AppError::Gateway {
                    status: e.status.as_u16(),
                    body: e.message().to_string(),
                })
        };
        let (_, (session_rec, _)) = tokio::try_join!(
            budget_fut,
            self.state
                .db
                .ensure_session(session_id, &cw.uri, &user.id, &cw.repo_url, &model.id),
        )?;

        let llm: Arc<dyn LlmProvider> = Arc::new(CloudLlmProvider {
            state: self.state.clone(),
            user_id: user.id.clone(),
        });
        let doc_id = workspace::workspace_doc_id(&user.id, &cw.uri);
        let runtime: Arc<dyn TurnRuntimeResolver> = Arc::new(CloudTurnResolver {
            state: self.state.clone(),
            user_id: user.id.clone(),
            cw: cw.clone(),
            doc_id: doc_id.clone(),
            attachment_refs: req.attachments.clone(),
            platform: req.platform.clone(),
            llm: llm.clone(),
        });

        Ok(PreparedTurn {
            initial_seq: session_rec.last_seq(),
            existing_title: (!session_rec.title.is_empty()).then_some(session_rec.title.clone()),
            workspace_key: cw.uri,
            workspace_display: Some(cw.repo_dir),
            environment_note: Some("Cloud Linux Workspace".to_string()),
            runtime,
            store: self.session_store(),
            llm,
        })
    }

    async fn request_cancel(&self, _user: &OrchUser, session_id: &str) -> AppResult<()> {
        self.state.db.request_cancel(session_id).await
    }

    async fn on_file_written(&self, workspace_key: &str) {
        self.state
            .sandbox_manager
            .file_index_cache
            .invalidate(workspace_key)
            .await;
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
        self.state
            .blobs
            .upload_blob(&user.id, name, mime_type, width, height, bytes)
            .await
    }

    async fn download_blob(&self, user: &OrchUser, blob_id: &str) -> AppResult<BinaryStream> {
        let dl = self
            .state
            .blobs
            .download_blob_stream(&user.id, blob_id)
            .await?;
        let reader = ReaderStream::new(dl.stream.into_async_read());
        Ok(BinaryStream {
            body: Body::from_stream(reader),
            content_type: dl.mime_type,
            content_length: None,
            etag: Some(format!("\"{}\"", dl.sha256)),
            cache_control: Some("private, max-age=31536000, immutable".to_string()),
        })
    }

    async fn list_files(
        &self,
        user: &OrchUser,
        workspace: &str,
        query: Option<&str>,
        limit: usize,
    ) -> AppResult<CloudFileListResponse> {
        let cw = workspace::normalize(workspace)?;
        let lease = self.state.sandbox_manager.acquire(&user.id, &cw).await?;
        self.state
            .sandbox_manager
            .list_files(&user.id, &lease, &cw, query, limit)
            .await
    }

    async fn list_tree(
        &self,
        user: &OrchUser,
        workspace: &str,
        subpath: Option<&str>,
    ) -> AppResult<CloudDirListing> {
        let cw = workspace::normalize(workspace)?;
        let lease = self.state.sandbox_manager.acquire(&user.id, &cw).await?;
        self.state
            .sandbox_manager
            .list_tree(&lease, &cw, subpath)
            .await
    }

    async fn read_text(
        &self,
        user: &OrchUser,
        workspace: &str,
        path: &str,
    ) -> AppResult<CloudFileContent> {
        let cw = workspace::normalize(workspace)?;
        let lease = self.state.sandbox_manager.acquire(&user.id, &cw).await?;
        self.state
            .sandbox_manager
            .read_text_preview(&lease, &cw, path)
            .await
    }

    async fn read_binary(
        &self,
        user: &OrchUser,
        workspace: &str,
        path: &str,
    ) -> AppResult<BinaryStream> {
        let cw = workspace::normalize(workspace)?;
        let lease = self.state.sandbox_manager.acquire(&user.id, &cw).await?;
        let (resp, mime, size) = self
            .state
            .sandbox_manager
            .read_binary_preview(&lease, &cw, path)
            .await?;
        let stream = futures::stream::unfold(
            (resp.bytes_stream(), lease),
            |(mut inner, lease)| async move {
                inner
                    .next()
                    .await
                    .map(|chunk| (chunk.map_err(|err| std::io::Error::other(err.to_string())), (inner, lease)))
            },
        );
        Ok(BinaryStream {
            body: Body::from_stream(stream),
            content_type: mime,
            content_length: Some(size),
            etag: None,
            cache_control: Some("private, max-age=30".to_string()),
        })
    }

    async fn redeem_terminal_header(&self, headers: &HeaderMap) -> AppResult<OrchUser> {
        let verified = auth::verify_headers(&self.state, headers)
            .await
            .map_err(|_| AppError::Unauthorized)?;
        Ok(OrchUser { id: verified.id })
    }

    async fn open_terminal(
        &self,
        user: &OrchUser,
        workspace: &str,
        cols: u16,
        rows: u16,
    ) -> AppResult<OpenedTerminal> {
        let cw = workspace::normalize(workspace)?;
        let lease = Arc::new(self.state.sandbox_manager.acquire(&user.id, &cw).await?);
        let mut pty = self
            .state
            .sandbox_manager
            .open_pty(lease, &cw.repo_dir, cols, rows)
            .await?;
        let output_rx = std::mem::replace(&mut pty.output_rx, mpsc::channel(1).1);
        Ok(OpenedTerminal {
            session: Arc::new(E2bTerminalAdapter { pty }),
            output_rx,
        })
    }
}
