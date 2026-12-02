use std::sync::Arc;

use async_trait::async_trait;
use axum::body::Body;
use axum::http::HeaderMap;
use bytes::Bytes;
use orch_engine::error::AppResult;
use orch_protocol::events::{
    BlobRef, SessionPageRequest, SessionPageResponse, SessionRecordPage, SessionStreamEvent,
};
use orch_protocol::models::{
    CloudDirListing, CloudFileContent, CloudFileListResponse, CloudProjectDto,
    CreateProjectRequest, StartTurnRequest, StartTurnResponse,
};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::events::UserEventHub;

#[derive(Debug, Clone)]
pub struct OrchUser {
    pub id: String,
}

pub struct BinaryStream {
    pub body: Body,
    pub content_type: String,
    pub content_length: Option<u64>,
    pub etag: Option<String>,
    pub cache_control: Option<String>,
}

#[async_trait]
pub trait TerminalSession: Send + Sync {
    async fn write(&self, data: Vec<u8>) -> AppResult<()>;
    async fn resize(&self, cols: u16, rows: u16) -> AppResult<()>;
    fn kill(&self);
}

pub struct OpenedTerminal {
    pub session: Arc<dyn TerminalSession>,
    pub output_rx: mpsc::Receiver<Bytes>,
}

#[async_trait]
pub trait OrchBackend: Send + Sync + 'static {
    fn is_draining(&self) -> bool {
        false
    }
    fn shutdown(&self) -> CancellationToken;
    fn user_events(&self) -> &UserEventHub;

    async fn list_projects(&self, user: &OrchUser) -> AppResult<Vec<CloudProjectDto>>;
    async fn create_project(&self, user: &OrchUser, req: CreateProjectRequest) -> AppResult<CloudProjectDto>;
    async fn delete_project(&self, user: &OrchUser, project_id: &str) -> AppResult<()>;
    async fn warm_project(&self, _user: &OrchUser, _project_id: &str) -> AppResult<()> {
        Ok(())
    }

    async fn list_sessions(&self, user: &OrchUser, req: SessionPageRequest) -> AppResult<SessionPageResponse>;
    async fn session_history(
        &self,
        user: &OrchUser,
        session_id: &str,
        limit: usize,
        before: Option<i64>,
    ) -> AppResult<SessionRecordPage>;
    async fn stream_session(
        &self,
        user: &OrchUser,
        session_id: &str,
        after_seq: i64,
    ) -> AppResult<mpsc::Receiver<SessionStreamEvent>>;
    async fn delete_session(&self, user: &OrchUser, session_id: &str) -> AppResult<()>;

    async fn start_turn(
        &self,
        user: &OrchUser,
        session_id: &str,
        idempotency_key: Option<&str>,
        req: StartTurnRequest,
    ) -> AppResult<StartTurnResponse>;
    async fn cancel_chat(&self, user: &OrchUser, session_id: &str) -> AppResult<()>;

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

    async fn issue_terminal_ticket(&self, user: &OrchUser) -> AppResult<String>;
    async fn redeem_terminal_ticket(&self, ticket: Option<&str>, headers: &HeaderMap) -> AppResult<OrchUser>;
    async fn open_terminal(
        &self,
        user: &OrchUser,
        workspace: &str,
        cols: u16,
        rows: u16,
    ) -> AppResult<OpenedTerminal>;
}
