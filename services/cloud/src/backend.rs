use std::path::PathBuf;
use std::sync::Arc;

use async_trait::async_trait;
use axum::body::Body;
use bytes::Bytes;
use orch_core::config::CLOUD_SCRATCH_WORKSPACE;
use orch_core::error::{AppError, AppResult};
use orch_core::llm::{
    build_client_with_http, build_gemini_client_with_http, AttachmentRef, ChatClient,
};
use orch_core::media;
use orch_core::models::ModelInfo;
use orch_core::tools::{ConnectorArgs, WebSearchArgs};
use orch_core::traits::{LlmProvider, RemoteShell, SessionStore};
use rig::operation::Completion;
use rig::DynModel;
use rig_tools::workspace::Workspace;
use orch_core::turn::{ResolvedTurnRuntime, TurnRuntimeResolver, TurnSupervisor};
use orch_core::util::safe_file_name;
use orch_core::wire::events::{BlobRef, SessionPageRequest, SessionPageResponse};
use orch_core::wire::models::{CloudDirListing, CloudProjectDto, CreateProjectRequest, StartTurnRequest};
use crate::runtime::{
    workspace, CloudBlobStore, CloudSessionStore, CloudWorkspace,
    E2bPtySession, E2bRemoteShell, E2bWorkspace, LazySandbox, SandboxTarget, StagedUpload,
};
use orch_core::server::{
    BinaryStream, OpenedTerminal, OrchEnvironment, OrchService, OrchUser, PreparedTurn,
    TerminalSession, WorkspaceHandle,
};
use tokio::sync::mpsc;
use tokio_util::io::ReaderStream;
use tokio_util::sync::CancellationToken;

use crate::gateway;
use crate::gateway::openai::OpenAiHttp;
use crate::gateway::utility::UtilityHttp;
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

    fn summary_model(&self) -> AppResult<DynModel<Completion>> {
        Ok(build_gemini_client_with_http(
            "http://inprocess",
            UtilityHttp {
                state: self.state.clone(),
            },
        )
        .completion(crate::shared::config::UTILITY_MODEL)
        .into())
    }

    async fn web_search(&self, args: WebSearchArgs) -> AppResult<serde_json::Value> {
        gateway::tavily::execute_search(&self.state, args)
            .await
            .map_err(|e| AppError::Connector(e.message().to_string()))
    }

    async fn connector(
        &self,
        args: ConnectorArgs,
        platform: Option<&str>,
    ) -> AppResult<serde_json::Value> {
        gateway::composio::execute_connector(&self.state, &self.user_id, args, platform)
            .await
            .map_err(|e| AppError::Connector(e.message().to_string()))
    }
}

async fn prepare_attachments(
    blobs: &CloudBlobStore,
    user_id: &str,
    repo_dir: &str,
    refs: &[BlobRef],
) -> AppResult<(Vec<AttachmentRef>, Vec<StagedUpload>)> {
    if refs.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    let loaded = blobs.load_user_blobs(user_id, refs).await?;
    let mut attachments = Vec::with_capacity(loaded.len());
    let mut staged = Vec::with_capacity(loaded.len());
    for (blob, bytes) in loaded {
        let safe_name = safe_file_name(&blob.name);
        let short_id = &blob.blob_id[..8.min(blob.blob_id.len())];
        let rel_path = format!(".orch_uploads/{short_id}_{safe_name}");
        let staged_path = format!("{repo_dir}/{rel_path}");
        let is_image = media::is_image_mime(&blob.mime_type) || media::is_image_ext(&blob.name);
        attachments.push(AttachmentRef {
            path: rel_path,
            name: blob.name,
            is_image,
            blob_id: Some(blob.blob_id),
            sha256: Some(blob.sha256),
            mime_type: Some(blob.mime_type),
            size_bytes: Some(bytes.len() as u64),
            width: blob.width,
            height: blob.height,
            raw_bytes: Some(bytes.to_vec()),
        });
        staged.push(StagedUpload {
            path: staged_path,
            bytes,
        });
    }
    Ok((attachments, staged))
}

struct CloudTurnResolver {
    state: ServerState,
    user_id: String,
    cw: CloudWorkspace,
    attachment_refs: Vec<BlobRef>,
}

#[async_trait]
impl TurnRuntimeResolver for CloudTurnResolver {
    async fn resolve(&self) -> AppResult<ResolvedTurnRuntime> {
        let (attachments, staged) = prepare_attachments(
            &self.state.blobs,
            &self.user_id,
            &self.cw.repo_dir,
            &self.attachment_refs,
        )
        .await?;
        let lazy = Arc::new(LazySandbox::new(
            self.state.sandbox_manager.clone(),
            self.user_id.clone(),
            self.cw.clone(),
            staged,
        ));
        let target = SandboxTarget::Lazy(lazy.clone());
        let workspace: Arc<dyn Workspace> = Arc::new(E2bWorkspace {
            target: target.clone(),
            repo_dir: self.cw.repo_dir.clone(),
            rt: tokio::runtime::Handle::current(),
        });
        let remote_shell: Arc<dyn RemoteShell> = Arc::new(E2bRemoteShell {
            target,
            default_cwd: self.cw.repo_dir.clone(),
        });

        Ok(ResolvedTurnRuntime {
            workspace,
            root: Some(PathBuf::from(&self.cw.repo_dir)),
            remote_shell: Some(remote_shell),
            attachments,
            keep_alive: Some(lazy),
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
    ) -> AppResult<crate::runtime::CloudSessionRecord> {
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

    fn user_events(&self) -> &orch_core::server::UserEventHub {
        &self.state.user_events
    }

    fn session_store(&self) -> Arc<dyn SessionStore> {
        Arc::new(CloudSessionStore::new(self.state.db.clone()))
    }

    async fn resolve_model(&self, model_id: &str) -> AppResult<ModelInfo> {
        crate::models::resolve_server_model(model_id)
            .map(crate::models::ServerModelInfo::to_model_info)
            .ok_or_else(|| AppError::bad_request(format!("Unsupported model: {model_id}")))
    }

    async fn list_projects(&self, user: &OrchUser) -> AppResult<Vec<CloudProjectDto>> {
        let workspaces = self.state.db.list_workspaces(&user.id).await?;
        Ok(workspaces
            .into_iter()
            .filter(|ws| !ws.workspace_uri.eq_ignore_ascii_case(CLOUD_SCRATCH_WORKSPACE))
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
        if rec.workspace_uri.eq_ignore_ascii_case(CLOUD_SCRATCH_WORKSPACE) {
            return Err(AppError::bad_request("Cannot delete the scratch workspace"));
        }
        let session_ids = self
            .state
            .db
            .list_all_session_ids_for_workspace(&user.id, &rec.workspace_uri)
            .await?;
        for sid in &session_ids {
            supervisor.cancel(&user.id, sid);
            supervisor.evict(&user.id, sid);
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

    #[tracing::instrument(name = "cloud.warm_project", skip(self, user), fields(user_id = %user.id, project_id = %project_id))]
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
        let hub = Arc::new(sentry::Hub::new_from_top(sentry::Hub::current()));
        let span = tracing::info_span!("cloud.warm_project_acquire", user_id = %uid, workspace = %cw.uri);
        tokio::spawn(sentry::SentryFutureExt::bind_hub(
            tracing::Instrument::instrument(
                async move {
                    let _ = mgr.acquire(&uid, &cw).await;
                },
                span,
            ),
            hub,
        ));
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
        self.state.db.delete_session_atomic(session_id).await?;
        Ok(Some(rec.workspace_uri))
    }

    #[tracing::instrument(
        name = "cloud.prepare_turn",
        skip(self, user, req, _model),
        fields(user_id = %user.id, session_id = %session_id, workspace = %req.workspace, model = %req.model)
    )]
    async fn prepare_turn(
        &self,
        user: &OrchUser,
        session_id: &str,
        req: &StartTurnRequest,
        _model: &ModelInfo,
    ) -> AppResult<PreparedTurn> {
        let cw = workspace::normalize(&req.workspace)?;
        sentry::configure_scope(|scope| {
            scope.set_tag("orch.session_id", session_id);
            scope.set_tag("orch.workspace", &cw.uri);
            scope.set_tag("orch.model", &req.model);
        });
        let budget_fut = async {
            self.state
                .require_budget(&user.id)
                .await
                .map_err(|e| AppError::Gateway {
                    status: e.status.as_u16(),
                    body: e.message().to_string(),
                })
        };
        let (_, (session_rec, created)) = tokio::try_join!(
            budget_fut,
            self.state.db.ensure_session(session_id, &cw.uri, &user.id),
        )?;

        let llm: Arc<dyn LlmProvider> = Arc::new(CloudLlmProvider {
            state: self.state.clone(),
            user_id: user.id.clone(),
        });
        let runtime: Arc<dyn TurnRuntimeResolver> = Arc::new(CloudTurnResolver {
            state: self.state.clone(),
            user_id: user.id.clone(),
            cw: cw.clone(),
            attachment_refs: req.attachments.clone(),
        });

        let store = self.session_store();
        let conversation = if created {
            rig::conversation::Conversation::new()
        } else {
            store.load_conversation(session_id).await?
        };
        let initial_seq = orch_core::projection::last_seq_of(&conversation);

        Ok(PreparedTurn {
            initial_seq,
            conversation,
            existing_title: (!session_rec.title.is_empty()).then_some(session_rec.title.clone()),
            workspace_key: cw.uri,
            workspace_display: Some(cw.repo_dir),
            environment_note: Some(if cw.is_scratch {
                "Cloud Scratch Workspace (reusable across general chats)".to_string()
            } else {
                "Cloud Linux Workspace".to_string()
            }),
            runtime,
            store,
            llm,
        })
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

    #[tracing::instrument(name = "cloud.open_workspace", skip(self, user), fields(user_id = %user.id, workspace = %workspace))]
    async fn open_workspace(&self, user: &OrchUser, workspace: &str) -> AppResult<WorkspaceHandle> {
        let cw = workspace::normalize(workspace)?;
        let lease = Arc::new(self.state.sandbox_manager.acquire(&user.id, &cw).await?);
        let ws: Arc<dyn Workspace> = Arc::new(E2bWorkspace {
            target: SandboxTarget::Ready(lease.clone()),
            repo_dir: cw.repo_dir.clone(),
            rt: tokio::runtime::Handle::current(),
        });
        Ok(WorkspaceHandle {
            key: cw.uri,
            root: PathBuf::from(&cw.repo_dir),
            workspace: ws,
            keep_alive: Some(lease),
        })
    }

    #[tracing::instrument(name = "cloud.list_tree", skip(self, user), fields(user_id = %user.id, workspace = %workspace, subpath = ?subpath))]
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

    #[tracing::instrument(name = "cloud.open_terminal", skip(self, user), fields(user_id = %user.id, workspace = %workspace, cols = cols, rows = rows))]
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
