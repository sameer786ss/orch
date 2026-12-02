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
use orch_engine::llm::{build_client_with_http, parse_thinking_effort, ChatClient};
use orch_engine::media;
use orch_engine::models::resolve_static_model;
use orch_engine::persistence::AttachmentRef;
use orch_engine::session::is_safe_session_id;
use orch_engine::traits::{LlmProvider, SessionStore, SummarizerBackend, WebSearchBackend, WorkspaceRuntime};
use orch_engine::turn::{StartTurnParams, TurnCallbacks};
use orch_engine::util::{now_ms, safe_file_name};
use orch_protocol::events::{BlobRef, SessionPageRequest, SessionPageResponse, SessionRecordPage};
use orch_protocol::models::{
    CloudChatStreamRequest, CloudDirListing, CloudFileContent, CloudFileListResponse,
    CloudProjectDto, CreateProjectRequest,
};
use orch_runtime_cloud::{
    config as cloud_cfg, workspace, CloudSessionStore, CloudWorkspaceRuntime, E2bPtySession,
};
use tokio::sync::mpsc;
use tokio_util::io::ReaderStream;
use tokio_util::sync::CancellationToken;

use crate::gateway::composio::InProcessComposioTransport;
use crate::gateway::tavily::InProcessWebSearchBackend;
use crate::gateway::v1internal::{generate_title, InProcessSummarizerBackend, V1InternalHttp};
use crate::shared::auth;
use crate::state::ServerState;

struct E2bTerminalAdapter {
    pty: E2bPtySession,
}

#[async_trait]
impl orchd::TerminalSession for E2bTerminalAdapter {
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
            V1InternalHttp {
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

struct CloudTurnCallbacks {
    state: ServerState,
    user_id: String,
    workspace_uri: String,
    workspace_doc_id: String,
}

#[async_trait]
impl TurnCallbacks for CloudTurnCallbacks {
    async fn on_file_written(&self, _path: &str) {
        self.state
            .sandbox_manager
            .file_index_cache
            .invalidate(&self.workspace_doc_id)
            .await;
    }

    async fn on_session_changed(
        &self,
        session_id: &str,
        running: bool,
        title: Option<String>,
        last_seq: i64,
    ) {
        self.state.user_events.emit_session_changed(
            &self.user_id,
            session_id.to_string(),
            self.workspace_uri.clone(),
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
        self.state.user_events.emit_session_changed(
            &self.user_id,
            session_id.to_string(),
            self.workspace_uri.clone(),
            running,
            Some(title),
            last_seq,
            now_ms(),
        );
    }
}

#[derive(Clone)]
pub struct CloudOrchBackend {
    state: ServerState,
}

impl CloudOrchBackend {
    pub fn new(state: ServerState) -> Self {
        Self { state }
    }

    fn session_store(&self, session_id: &str) -> Arc<dyn SessionStore> {
        Arc::new(CloudSessionStore::new(
            self.state.db.clone(),
            self.state.storage.for_session(session_id),
        ))
    }

    async fn verify_session_owner(
        &self,
        user_id: &str,
        session_id: &str,
    ) -> AppResult<orch_runtime_cloud::CloudSessionRecord> {
        if !is_safe_session_id(session_id) {
            return Err(AppError::bad_request("Invalid sessionId"));
        }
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

    async fn stage_attachments(
        &self,
        user_id: &str,
        lease: &orch_runtime_cloud::SandboxLease,
        refs: &[BlobRef],
    ) -> AppResult<Vec<AttachmentRef>> {
        if refs.is_empty() {
            return Ok(Vec::new());
        }
        let loaded = self.state.blobs.load_user_blobs(user_id, refs).await?;
        let client = &self.state.sandbox_manager.client;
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
}

#[async_trait]
impl orchd::OrchBackend for CloudOrchBackend {
    fn is_draining(&self) -> bool {
        self.state.is_draining()
    }

    fn shutdown(&self) -> CancellationToken {
        self.state.shutdown.clone()
    }

    fn user_events(&self) -> &orchd::UserEventHub {
        &self.state.user_events
    }

    async fn list_projects(&self, user: &orchd::OrchUser) -> AppResult<Vec<CloudProjectDto>> {
        let workspaces = self.state.db.list_workspaces(&user.id).await?;
        Ok(workspaces
            .into_iter()
            .filter(|ws| !ws.workspace_uri.eq_ignore_ascii_case(hconfig::CLOUD_SCRATCH_WORKSPACE))
            .map(CloudProjectDto::from)
            .collect())
    }

    async fn create_project(
        &self,
        user: &orchd::OrchUser,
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
        self.state.user_events.emit_projects_changed(&user.id);
        Ok(CloudProjectDto::from(rec))
    }

    async fn delete_project(&self, user: &orchd::OrchUser, project_id: &str) -> AppResult<()> {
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
            self.state.supervisor.cancel(sid);
            let _ = self.state.db.request_cancel(sid).await;
        }
        self.state
            .sandbox_manager
            .destroy_workspace(&rec.doc_id, &rec.sandbox_id)
            .await?;
        self.state
            .db
            .delete_workspace_atomic(&rec.doc_id, &user.id, &rec.workspace_uri)
            .await?;
        self.state.user_events.emit_projects_changed(&user.id);
        Ok(())
    }

    async fn list_sessions(
        &self,
        user: &orchd::OrchUser,
        req: SessionPageRequest,
    ) -> AppResult<SessionPageResponse> {
        let workspace_filter = req
            .workspace
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|w| workspace::normalize(w).map(|cw| cw.uri))
            .transpose()?;
        let mut page = self
            .state
            .db
            .list_sessions_page(
                &user.id,
                workspace_filter.as_deref(),
                req.limit.unwrap_or(50),
                req.cursor.as_deref(),
            )
            .await?;
        for s in &mut page.items {
            if self.state.supervisor.is_running(&s.id) {
                s.running = true;
            }
        }
        Ok(page)
    }

    async fn session_history(
        &self,
        user: &orchd::OrchUser,
        session_id: &str,
        limit: usize,
        before: Option<i64>,
    ) -> AppResult<SessionRecordPage> {
        self.verify_session_owner(&user.id, session_id).await?;
        self.session_store(session_id)
            .get_history(session_id, limit, before)
            .await
    }

    async fn stream_session(
        &self,
        user: &orchd::OrchUser,
        session_id: &str,
        after_seq: i64,
    ) -> AppResult<mpsc::Receiver<Bytes>> {
        self.verify_session_owner(&user.id, session_id).await?;
        Ok(self.state.supervisor.stream_session(
            self.session_store(session_id),
            session_id.to_string(),
            after_seq,
        ))
    }

    async fn delete_session(&self, user: &orchd::OrchUser, session_id: &str) -> AppResult<()> {
        let rec = self.verify_session_owner(&user.id, session_id).await?;
        self.state.supervisor.cancel(session_id);
        let _ = self.state.db.request_cancel(session_id).await;
        self.state.db.delete_session_atomic(session_id).await?;
        self.state
            .user_events
            .emit_session_deleted(&user.id, session_id.to_string(), rec.workspace_path);
        Ok(())
    }

    async fn start_chat(
        &self,
        user: &orchd::OrchUser,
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

        if self.state.supervisor.active_run(&req.session_id).is_some()
            && let Some(existing) = self.state.db.get_session(&req.session_id).await?
        {
            if existing.user_id != user.id {
                return Err(AppError::forbidden("Session does not belong to user"));
            }
            if let Some(rx) = self.state.supervisor.check_or_attach_idempotent(
                self.session_store(&req.session_id),
                &req.session_id,
                req.idempotency_key.as_deref(),
            )? {
                return Ok(rx);
            }
        }

        let cw = workspace::normalize(&req.workspace)?;
        let llm: Arc<dyn LlmProvider> = Arc::new(CloudLlmProvider {
            state: self.state.clone(),
            user_id: user.id.clone(),
        });
        let platform = req.platform.as_deref().or(Some("web"));
        let connectors_fut = async {
            if let Some(transport) = llm.composio_transport() {
                let mgr = ConnectorManager::new_with_shared_caches(
                    transport,
                    user.id.clone(),
                    self.state.connector_catalog_cache.clone(),
                    self.state.connector_accounts_cache.clone(),
                );
                Ok::<_, AppError>(mgr.prepare_session(platform).await.unwrap_or_default())
            } else {
                Ok(Vec::new())
            }
        };
        let budget_fut = async {
            self.state
                .require_budget(&user.id)
                .await
                .map_err(|e| AppError::Gateway {
                    status: e.status.as_u16(),
                    body: e.message().to_string(),
                })
        };

        let (_, lease_raw, (session_rec, _), connector_tools) = tokio::try_join!(
            budget_fut,
            self.state.sandbox_manager.acquire(&user.id, &cw),
            self.state
                .db
                .ensure_session(&req.session_id, &cw.uri, &user.id, &cw.repo_url, &model.id),
            connectors_fut,
        )?;
        let lease = Arc::new(lease_raw);

        let attachments = self
            .stage_attachments(&user.id, &lease, &req.attachments)
            .await?;

        let doc_id = workspace::workspace_doc_id(&user.id, &cw.uri);
        let ops: Arc<dyn WorkspaceRuntime> = Arc::new(CloudWorkspaceRuntime {
            lease: lease.clone(),
            repo_dir: cw.repo_dir.clone(),
            workspace_doc_id: doc_id.clone(),
        });
        let store = self.session_store(&req.session_id);
        let callbacks: Arc<dyn TurnCallbacks> = Arc::new(CloudTurnCallbacks {
            state: self.state.clone(),
            user_id: user.id.clone(),
            workspace_uri: cw.uri.clone(),
            workspace_doc_id: doc_id,
        });

        let existing_title = (!session_rec.title.is_empty()).then_some(session_rec.title.clone());
        self.state
            .supervisor
            .start_turn(StartTurnParams {
                session_id: req.session_id,
                initial_seq: session_rec.last_seq(),
                existing_title,
                prompt: req.prompt.clone(),
                effective_prompt: req.prompt,
                attachments,
                model,
                thinking_effort,
                idempotency_key: req.idempotency_key,
                workspace_display: Some(cw.repo_dir),
                environment_note: Some("Cloud Linux Workspace".to_string()),
                connector_tools,
                ops,
                store,
                llm,
                callbacks,
                keep_alive: Some(lease),
            })
            .await
    }

    async fn cancel_chat(&self, user: &orchd::OrchUser, session_id: &str) -> AppResult<()> {
        self.verify_session_owner(&user.id, session_id).await?;
        self.state.supervisor.cancel(session_id);
        self.state.db.request_cancel(session_id).await?;
        Ok(())
    }

    async fn upload_blob(
        &self,
        user: &orchd::OrchUser,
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

    async fn download_blob(
        &self,
        user: &orchd::OrchUser,
        blob_id: &str,
    ) -> AppResult<orchd::BinaryStream> {
        let dl = self
            .state
            .blobs
            .download_blob_stream(&user.id, blob_id)
            .await?;
        let reader = ReaderStream::new(dl.stream.into_async_read());
        Ok(orchd::BinaryStream {
            body: Body::from_stream(reader),
            content_type: dl.mime_type,
            content_length: None,
            etag: Some(format!("\"{}\"", dl.sha256)),
            cache_control: Some("private, max-age=31536000, immutable".to_string()),
        })
    }

    async fn list_files(
        &self,
        user: &orchd::OrchUser,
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
        user: &orchd::OrchUser,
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
        user: &orchd::OrchUser,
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
        user: &orchd::OrchUser,
        workspace: &str,
        path: &str,
    ) -> AppResult<orchd::BinaryStream> {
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
        Ok(orchd::BinaryStream {
            body: Body::from_stream(stream),
            content_type: mime,
            content_length: Some(size),
            etag: None,
            cache_control: Some("private, max-age=30".to_string()),
        })
    }

    async fn issue_terminal_ticket(&self, user: &orchd::OrchUser) -> AppResult<String> {
        let ticket = uuid::Uuid::new_v4().simple().to_string();
        self.state
            .terminal_tickets
            .insert(ticket.clone(), user.id.clone())
            .await;
        Ok(ticket)
    }

    async fn redeem_terminal_ticket(
        &self,
        ticket: Option<&str>,
        headers: &HeaderMap,
    ) -> AppResult<orchd::OrchUser> {
        if let Some(tok) = ticket.map(str::trim).filter(|t| !t.is_empty()) {
            if let Some(uid) = self.state.terminal_tickets.remove(tok).await {
                return Ok(orchd::OrchUser { id: uid });
            }
        }
        let verified = auth::verify_headers(&self.state, headers)
            .await
            .map_err(|_| AppError::Unauthorized)?;
        Ok(orchd::OrchUser { id: verified.id })
    }

    async fn open_terminal(
        &self,
        user: &orchd::OrchUser,
        workspace: &str,
        cols: u16,
        rows: u16,
    ) -> AppResult<orchd::OpenedTerminal> {
        let cw = workspace::normalize(workspace)?;
        let lease = Arc::new(self.state.sandbox_manager.acquire(&user.id, &cw).await?);
        let mut pty = self
            .state
            .sandbox_manager
            .open_pty(lease, &cw.repo_dir, cols, rows)
            .await?;
        let output_rx = std::mem::replace(&mut pty.output_rx, mpsc::channel(1).1);
        Ok(orchd::OpenedTerminal {
            session: Arc::new(E2bTerminalAdapter { pty }),
            output_rx,
        })
    }
}
