use std::future::Future;
use std::path::Path;
use std::time::Duration;

use eventsource_stream::Eventsource;
use futures::StreamExt;
use orch_protocol::events::{
    BlobRef, SessionPageRequest, SessionPageResponse, SessionRecordPage, SessionStreamEvent,
    UserEvent,
};
use orch_protocol::models::{
    BootstrapResponse, BudgetDto, CloudCancelRequest, CloudChatStreamRequest, CloudDirListing,
    CloudFileContent, CloudFileListResponse, CloudProjectDto, ConnectorAccountDto,
    ConnectorAccountsResponse, ConnectorCatalogEntry, ConnectorConnectRequest,
    CreateProjectRequest, GithubAccountDto, GithubConnectRequest, GithubReposPageResponse,
    ModelInfo, OpenProjectRequest, RedirectUrlResponse, ToolRouterExecuteRequest,
    ToolRouterExecuteResponse, ToolRouterSessionRequest, ToolRouterSessionResponse,
    TranscribeResponse,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::AsyncWriteExt;
use tokio_util::io::ReaderStream;
use tokio_util::sync::CancellationToken;

use crate::error::{ClientError, ClientResult};

const STREAM_IDLE_SECS: u64 = 65;
const MAX_FOLLOW_RECONNECTS: usize = 6;
const USER_EVENTS_IDLE_SECS: u64 = 75;
const TRANSCRIBE_TIMEOUT_SECS: u64 = 300;
const BLOB_TRANSFER_TIMEOUT_SECS: u64 = 300;
const EXECUTE_TIMEOUT_SECS: u64 = 130;

#[derive(Clone)]
pub struct OrchHttpClient {
    base_url: String,
    http: reqwest::Client,
    streaming_http: reqwest::Client,
}

#[derive(Deserialize)]
struct ErrorEnvelope {
    error: Option<String>,
    message: Option<String>,
    code: Option<String>,
}

impl OrchHttpClient {
    pub fn new(base_url: impl Into<String>) -> ClientResult<Self> {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(ClientError::network)?;
        let streaming_http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .tcp_nodelay(true)
            .build()
            .map_err(ClientError::network)?;
        Ok(Self {
            base_url: base_url.into().trim_end_matches('/').to_string(),
            http,
            streaming_http,
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base_url)
    }

    fn segment_url(&self, prefix: &str, segment: &str, suffix: &str) -> ClientResult<reqwest::Url> {
        let mut url = reqwest::Url::parse(&self.url(prefix)).map_err(ClientError::network)?;
        {
            let mut segs = url
                .path_segments_mut()
                .map_err(|_| ClientError::other("invalid base url"))?;
            segs.push(segment);
            if !suffix.is_empty() {
                for part in suffix.split('/').filter(|p| !p.is_empty()) {
                    segs.push(part);
                }
            }
        }
        Ok(url)
    }

    async fn send(request: reqwest::RequestBuilder) -> ClientResult<reqwest::Response> {
        // Android's trust manager can fetch revocation data during the TLS handshake.
        #[cfg(target_os = "android")]
        let result = tokio_util::task::AbortOnDropHandle::new(tokio::spawn(request.send()))
            .await
            .map_err(ClientError::network)?;
        #[cfg(not(target_os = "android"))]
        let result = request.send().await;
        result.map_err(ClientError::request)
    }

    async fn check(resp: reqwest::Response) -> ClientResult<reqwest::Response> {
        if resp.status().is_success() {
            return Ok(resp);
        }
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        if let Ok(env) = serde_json::from_str::<ErrorEnvelope>(&body) {
            let msg = env
                .error
                .or(env.message)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("HTTP {status}"));
            return Err(ClientError::http(status, env.code, msg));
        }
        let msg = if body.trim().is_empty() {
            format!("HTTP {status}")
        } else {
            body
        };
        Err(ClientError::http(status, None, msg))
    }

    async fn get_json<T: DeserializeOwned>(
        &self,
        token: &str,
        url: String,
        query: &[(&str, String)],
    ) -> ClientResult<T> {
        let mut req = self.http.get(url).bearer_auth(token);
        if !query.is_empty() {
            req = req.query(query);
        }
        let resp = Self::check(Self::send(req).await?).await?;
        resp.json().await.map_err(ClientError::network)
    }

    async fn post_json<B: Serialize + ?Sized, T: DeserializeOwned>(
        &self,
        token: &str,
        url: String,
        body: &B,
    ) -> ClientResult<T> {
        self.post_json_timeout(token, url, body, None).await
    }

    async fn post_json_timeout<B: Serialize + ?Sized, T: DeserializeOwned>(
        &self,
        token: &str,
        url: String,
        body: &B,
        timeout: Option<Duration>,
    ) -> ClientResult<T> {
        let client = if timeout.is_some() {
            &self.streaming_http
        } else {
            &self.http
        };
        let mut req = client.post(url).bearer_auth(token).json(body);
        if let Some(t) = timeout {
            req = req.timeout(t);
        }
        let resp = Self::check(Self::send(req).await?).await?;
        resp.json().await.map_err(ClientError::network)
    }

    async fn delete_ok(&self, token: &str, url: String) -> ClientResult<()> {
        let request = self.http.delete(url).bearer_auth(token);
        Self::check(Self::send(request).await?).await?;
        Ok(())
    }

    async fn stream_response_to_file(resp: reqwest::Response, dest_path: &Path) -> ClientResult<u64> {
        if let Some(parent) = dest_path.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(ClientError::network)?;
        }
        let unique = uuid::Uuid::new_v4().simple().to_string();
        let tmp_path = dest_path.with_extension(format!("part-{unique}"));
        let write_result: ClientResult<u64> = async {
            let mut file = tokio::fs::File::create(&tmp_path)
                .await
                .map_err(ClientError::network)?;
            let mut stream = resp.bytes_stream();
            let mut total = 0u64;
            while let Some(chunk) = stream.next().await {
                let bytes = chunk.map_err(ClientError::network)?;
                file.write_all(&bytes).await.map_err(ClientError::network)?;
                total = total.saturating_add(bytes.len() as u64);
            }
            file.flush().await.map_err(ClientError::network)?;
            file.sync_data().await.map_err(ClientError::network)?;
            drop(file);
            tokio::fs::rename(&tmp_path, dest_path)
                .await
                .map_err(ClientError::network)?;
            Ok(total)
        }
        .await;
        if write_result.is_err() {
            let _ = tokio::fs::remove_file(&tmp_path).await;
        }
        write_result
    }

    pub async fn bootstrap(&self, token: &str) -> ClientResult<BootstrapResponse> {
        self.get_json(token, self.url("/bootstrap"), &[]).await
    }

    pub async fn models(&self) -> ClientResult<Vec<ModelInfo>> {
        let request = self.http.get(self.url("/models"));
        let resp = Self::check(Self::send(request).await?).await?;
        resp.json().await.map_err(ClientError::network)
    }

    pub async fn budget(&self, token: &str) -> ClientResult<BudgetDto> {
        self.get_json(token, self.url("/budget"), &[]).await
    }

    /// Raw binary audio upload to `POST /cloud/transcribe`.
    pub async fn transcribe_audio_bytes(
        &self,
        token: &str,
        audio_bytes: Vec<u8>,
        content_type: &str,
    ) -> ClientResult<String> {
        let req = self
            .streaming_http
            .post(self.url("/cloud/transcribe"))
            .bearer_auth(token)
            .header(reqwest::header::CONTENT_TYPE, content_type)
            .timeout(Duration::from_secs(TRANSCRIBE_TIMEOUT_SECS))
            .body(audio_bytes);
        let resp = Self::check(Self::send(req).await?).await?;
        let parsed: TranscribeResponse = resp.json().await.map_err(ClientError::network)?;
        Ok(parsed.text)
    }

    /// Streaming binary audio file upload to `POST /cloud/transcribe`.
    pub async fn transcribe_audio_file(
        &self,
        token: &str,
        file_path: &Path,
        content_type: &str,
    ) -> ClientResult<String> {
        let file = tokio::fs::File::open(file_path)
            .await
            .map_err(ClientError::network)?;
        let len = file
            .metadata()
            .await
            .map_err(ClientError::network)?
            .len();
        let stream = ReaderStream::new(file);
        let req = self
            .streaming_http
            .post(self.url("/cloud/transcribe"))
            .bearer_auth(token)
            .header(reqwest::header::CONTENT_TYPE, content_type)
            .header(reqwest::header::CONTENT_LENGTH, len)
            .timeout(Duration::from_secs(TRANSCRIBE_TIMEOUT_SECS))
            .body(reqwest::Body::wrap_stream(stream));
        let resp = Self::check(Self::send(req).await?).await?;
        let parsed: TranscribeResponse = resp.json().await.map_err(ClientError::network)?;
        Ok(parsed.text)
    }

    /// Upload binary media bytes to `POST /cloud/blobs`, returning a content-addressed `BlobRef`.
    pub async fn upload_blob_bytes(
        &self,
        token: &str,
        bytes: Vec<u8>,
        mime_type: &str,
        name: &str,
    ) -> ClientResult<BlobRef> {
        let req = self
            .streaming_http
            .post(self.url("/cloud/blobs"))
            .bearer_auth(token)
            .header(reqwest::header::CONTENT_TYPE, mime_type)
            .query(&[("name", name)])
            .timeout(Duration::from_secs(BLOB_TRANSFER_TIMEOUT_SECS))
            .body(bytes);
        let resp = Self::check(Self::send(req).await?).await?;
        resp.json().await.map_err(ClientError::network)
    }

    /// Stream a local file to `POST /cloud/blobs` without buffering the whole file in memory.
    pub async fn upload_blob_file(
        &self,
        token: &str,
        file_path: &Path,
        mime_type: &str,
        name: &str,
    ) -> ClientResult<BlobRef> {
        let file = tokio::fs::File::open(file_path)
            .await
            .map_err(ClientError::network)?;
        let len = file
            .metadata()
            .await
            .map_err(ClientError::network)?
            .len();
        let stream = ReaderStream::new(file);
        let req = self
            .streaming_http
            .post(self.url("/cloud/blobs"))
            .bearer_auth(token)
            .header(reqwest::header::CONTENT_TYPE, mime_type)
            .header(reqwest::header::CONTENT_LENGTH, len)
            .query(&[("name", name)])
            .timeout(Duration::from_secs(BLOB_TRANSFER_TIMEOUT_SECS))
            .body(reqwest::Body::wrap_stream(stream));
        let resp = Self::check(Self::send(req).await?).await?;
        resp.json().await.map_err(ClientError::network)
    }

    /// Stream `GET /cloud/blobs/{blob_id}` directly to a file on disk.
    pub async fn download_blob_to_file(
        &self,
        token: &str,
        blob_id: &str,
        dest_path: &Path,
    ) -> ClientResult<u64> {
        let url = self.segment_url("/cloud/blobs", blob_id, "")?;
        let req = self
            .streaming_http
            .get(url)
            .bearer_auth(token)
            .timeout(Duration::from_secs(BLOB_TRANSFER_TIMEOUT_SECS));
        let resp = Self::check(Self::send(req).await?).await?;
        Self::stream_response_to_file(resp, dest_path).await
    }

    /// Download `GET /cloud/blobs/{blob_id}` into memory (intended for small thumbnails/icons).
    pub async fn download_blob_bytes(&self, token: &str, blob_id: &str) -> ClientResult<Vec<u8>> {
        let url = self.segment_url("/cloud/blobs", blob_id, "")?;
        let req = self.http.get(url).bearer_auth(token);
        let resp = Self::check(Self::send(req).await?).await?;
        Ok(resp.bytes().await.map_err(ClientError::network)?.to_vec())
    }

    pub async fn composio_catalog(&self, token: &str) -> ClientResult<Vec<ConnectorCatalogEntry>> {
        self.get_json(token, self.url("/composio/catalog"), &[])
            .await
    }

    pub async fn composio_accounts(&self, token: &str) -> ClientResult<Vec<ConnectorAccountDto>> {
        let resp: ConnectorAccountsResponse = self
            .get_json(token, self.url("/composio/accounts"), &[])
            .await?;
        Ok(resp.accounts)
    }

    pub async fn composio_connect(
        &self,
        token: &str,
        toolkit: &str,
        platform: &str,
    ) -> ClientResult<String> {
        let resp: RedirectUrlResponse = self
            .post_json(
                token,
                self.url("/composio/connect"),
                &ConnectorConnectRequest {
                    toolkit: toolkit.to_string(),
                    platform: Some(platform.to_string()),
                },
            )
            .await?;
        Ok(resp.redirect_url)
    }

    pub async fn composio_disconnect(&self, token: &str, account_id: &str) -> ClientResult<()> {
        let url = self.segment_url("/composio/accounts", account_id, "")?;
        self.delete_ok(token, url.to_string()).await
    }

    pub async fn composio_session(
        &self,
        token: &str,
        platform: Option<&str>,
    ) -> ClientResult<ToolRouterSessionResponse> {
        self.post_json(
            token,
            self.url("/composio/session"),
            &ToolRouterSessionRequest {
                platform: platform.map(str::to_string),
            },
        )
        .await
    }

    pub async fn composio_execute_session_tool(
        &self,
        token: &str,
        session_id: &str,
        tool_slug: &str,
        arguments: Value,
    ) -> ClientResult<ToolRouterExecuteResponse> {
        let url = self.segment_url("/composio/session", session_id, "execute")?;
        let args = match arguments {
            Value::Object(map) => map,
            _ => serde_json::Map::new(),
        };
        self.post_json_timeout(
            token,
            url.to_string(),
            &ToolRouterExecuteRequest {
                tool_slug: tool_slug.to_string(),
                arguments: args,
            },
            Some(Duration::from_secs(EXECUTE_TIMEOUT_SECS)),
        )
        .await
    }

    pub async fn github_account(&self, token: &str) -> ClientResult<Option<GithubAccountDto>> {
        self.get_json(token, self.url("/github/account"), &[]).await
    }

    pub async fn github_connect(&self, token: &str, platform: &str) -> ClientResult<String> {
        let env: RedirectUrlResponse = self
            .post_json(
                token,
                self.url("/github/connect"),
                &GithubConnectRequest {
                    platform: platform.to_string(),
                },
            )
            .await?;
        Ok(env.redirect_url)
    }

    pub async fn github_disconnect(&self, token: &str) -> ClientResult<()> {
        self.delete_ok(token, self.url("/github/account")).await
    }

    pub async fn github_repos(
        &self,
        token: &str,
        query: &str,
        cursor: Option<&str>,
    ) -> ClientResult<GithubReposPageResponse> {
        let mut q = Vec::new();
        if !query.trim().is_empty() {
            q.push(("query", query.trim().to_string()));
        }
        if let Some(c) = cursor.filter(|s| !s.is_empty()) {
            q.push(("cursor", c.to_string()));
        }
        self.get_json(token, self.url("/github/repos"), &q).await
    }

    pub async fn cloud_projects(&self, token: &str) -> ClientResult<Vec<CloudProjectDto>> {
        self.get_json(token, self.url("/cloud/projects"), &[]).await
    }

    pub async fn open_cloud_project(
        &self,
        token: &str,
        repo_url: &str,
    ) -> ClientResult<CloudProjectDto> {
        self.post_json(
            token,
            self.url("/cloud/projects"),
            &OpenProjectRequest {
                repo_url: repo_url.to_string(),
            },
        )
        .await
    }

    pub async fn create_cloud_project(
        &self,
        token: &str,
        name: &str,
        description: Option<String>,
        private: bool,
    ) -> ClientResult<CloudProjectDto> {
        self.post_json(
            token,
            self.url("/cloud/projects/create"),
            &CreateProjectRequest {
                name: name.to_string(),
                description,
                private,
            },
        )
        .await
    }

    pub async fn delete_cloud_project(&self, token: &str, project_id: &str) -> ClientResult<()> {
        let url = self.segment_url("/cloud/projects", project_id, "")?;
        self.delete_ok(token, url.to_string()).await
    }

    pub async fn cloud_sessions(
        &self,
        token: &str,
        req: &SessionPageRequest,
    ) -> ClientResult<SessionPageResponse> {
        let mut q = Vec::new();
        if let Some(w) = req.workspace.as_deref().filter(|w| !w.is_empty()) {
            q.push(("workspace", w.to_string()));
        }
        if let Some(limit) = req.limit {
            q.push(("limit", limit.to_string()));
        }
        if let Some(cursor) = req.cursor.as_deref().filter(|c| !c.is_empty()) {
            q.push(("cursor", cursor.to_string()));
        }
        self.get_json(token, self.url("/cloud/sessions"), &q).await
    }

    pub async fn cloud_session_history(
        &self,
        token: &str,
        session_id: &str,
        limit: usize,
        before_seq: Option<i64>,
    ) -> ClientResult<SessionRecordPage> {
        let url = self.segment_url("/cloud/sessions", session_id, "history")?;
        let mut q = vec![("limit", limit.to_string())];
        if let Some(before) = before_seq {
            q.push(("before", before.to_string()));
        }
        self.get_json(token, url.to_string(), &q).await
    }

    pub async fn delete_cloud_session(&self, token: &str, session_id: &str) -> ClientResult<()> {
        let url = self.segment_url("/cloud/sessions", session_id, "")?;
        self.delete_ok(token, url.to_string()).await
    }

    pub async fn cancel_cloud_chat(&self, token: &str, session_id: &str) -> ClientResult<()> {
        let _: Value = self
            .post_json(
                token,
                self.url("/cloud/chat/cancel"),
                &CloudCancelRequest {
                    session_id: session_id.to_string(),
                },
            )
            .await?;
        Ok(())
    }

    pub async fn cloud_files_list(
        &self,
        token: &str,
        workspace: &str,
        query: &str,
        limit: usize,
    ) -> ClientResult<CloudFileListResponse> {
        let mut q = vec![
            ("workspace", workspace.to_string()),
            ("limit", limit.to_string()),
        ];
        if !query.is_empty() {
            q.push(("query", query.to_string()));
        }
        self.get_json(token, self.url("/cloud/files/list"), &q)
            .await
    }

    pub async fn cloud_files_tree(
        &self,
        token: &str,
        workspace: &str,
        path: &str,
    ) -> ClientResult<CloudDirListing> {
        let q = vec![
            ("workspace", workspace.to_string()),
            ("path", path.to_string()),
        ];
        self.get_json(token, self.url("/cloud/files/tree"), &q)
            .await
    }

    pub async fn cloud_file_text(
        &self,
        token: &str,
        workspace: &str,
        path: &str,
    ) -> ClientResult<CloudFileContent> {
        let q = vec![
            ("workspace", workspace.to_string()),
            ("path", path.to_string()),
        ];
        self.get_json(token, self.url("/cloud/files/text"), &q)
            .await
    }

    pub async fn cloud_file_binary(
        &self,
        token: &str,
        workspace: &str,
        path: &str,
    ) -> ClientResult<Vec<u8>> {
        let request = self
            .http
            .get(self.url("/cloud/files/binary"))
            .bearer_auth(token)
            .query(&[("workspace", workspace), ("path", path)]);
        let resp = Self::check(Self::send(request).await?).await?;
        Ok(resp.bytes().await.map_err(ClientError::network)?.to_vec())
    }

    /// Stream `GET /cloud/files/binary` directly to a local file without buffering in RAM.
    pub async fn cloud_file_binary_to_file(
        &self,
        token: &str,
        workspace: &str,
        path: &str,
        dest_path: &Path,
    ) -> ClientResult<u64> {
        let request = self
            .streaming_http
            .get(self.url("/cloud/files/binary"))
            .bearer_auth(token)
            .query(&[("workspace", workspace), ("path", path)])
            .timeout(Duration::from_secs(BLOB_TRANSFER_TIMEOUT_SECS));
        let resp = Self::check(Self::send(request).await?).await?;
        Self::stream_response_to_file(resp, dest_path).await
    }

    pub async fn post_local_json<B: Serialize + ?Sized, T: DeserializeOwned>(
        &self,
        token: &str,
        path: &str,
        body: &B,
        timeout: Duration,
    ) -> ClientResult<T> {
        self.post_json_timeout(token, self.url(path), body, Some(timeout))
            .await
    }

    async fn open_session_stream(
        &self,
        token: &str,
        session_id: &str,
        after_seq: i64,
    ) -> ClientResult<reqwest::Response> {
        let url = self.segment_url("/cloud/sessions", session_id, "stream")?;
        let request = self
            .streaming_http
            .get(url)
            .bearer_auth(token)
            .header(reqwest::header::ACCEPT, "text/event-stream")
            .query(&[("afterSeq", after_seq.max(0).to_string())]);
        Self::check(Self::send(request).await?).await
    }

    async fn drain_session_response<F>(
        resp: reqwest::Response,
        cancel: &CancellationToken,
        cursor: &mut i64,
        on_event: &mut F,
    ) -> Result<bool, String>
    where
        F: FnMut(SessionStreamEvent) -> bool,
    {
        let mut stream = resp.bytes_stream().eventsource();
        let idle = Duration::from_secs(STREAM_IDLE_SECS);
        loop {
            let next = tokio::select! {
                _ = cancel.cancelled() => return Ok(true),
                item = tokio::time::timeout(idle, stream.next()) => item,
            };
            match next {
                Err(_) => return Err("stream timed out".to_string()),
                Ok(None) => return Ok(false),
                Ok(Some(Err(err))) => return Err(err.to_string()),
                Ok(Some(Ok(ev))) => {
                    let trimmed = ev.data.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let Ok(parsed) = serde_json::from_str::<SessionStreamEvent>(trimmed) else {
                        continue;
                    };
                    match &parsed {
                        SessionStreamEvent::Heartbeat => {
                            // Real SSE heartbeat resets idle timeout without waking reducers.
                            continue;
                        }
                        SessionStreamEvent::Entry { record } => {
                            *cursor = (*cursor).max(record.seq);
                        }
                        SessionStreamEvent::LiveSnapshot { snapshot } => {
                            *cursor = (*cursor).max(snapshot.base_seq);
                        }
                        SessionStreamEvent::Delta { base_seq, .. } => {
                            *cursor = (*cursor).max(*base_seq);
                        }
                        SessionStreamEvent::TurnCommitted { last_seq, .. } => {
                            *cursor = (*cursor).max(*last_seq);
                        }
                        SessionStreamEvent::Done { last_seq, .. } => {
                            *cursor = (*cursor).max(*last_seq);
                            let _ = on_event(parsed);
                            return Ok(true);
                        }
                    }
                    // If the callback requests a snapshot resync (e.g. revision gap), break cleanly
                    // so `follow_cloud_session` reconnects and fetches a fresh LiveSnapshot.
                    let needs_resync = on_event(parsed);
                    if needs_resync {
                        return Ok(false);
                    }
                }
            }
        }
    }

    pub async fn start_cloud_chat<T, Fut, F>(
        &self,
        get_token: T,
        request: &CloudChatStreamRequest,
        initial_after_seq: i64,
        cancel: CancellationToken,
        mut on_event: F,
    ) -> ClientResult<()>
    where
        T: Fn() -> Fut,
        Fut: Future<Output = ClientResult<String>>,
        F: FnMut(SessionStreamEvent) -> bool,
    {
        let token = get_token().await?;
        let stream_request = self
            .streaming_http
            .post(self.url("/cloud/chat/stream"))
            .bearer_auth(&token)
            .header(reqwest::header::ACCEPT, "text/event-stream")
            .json(request);
        let resp = Self::check(Self::send(stream_request).await?).await?;
        let mut cursor = initial_after_seq.max(0);
        match Self::drain_session_response(resp, &cancel, &mut cursor, &mut on_event).await {
            Ok(true) => Ok(()),
            Ok(false) | Err(_) => {
                if cancel.is_cancelled() {
                    return Ok(());
                }
                self.follow_cloud_session(get_token, &request.session_id, cursor, cancel, on_event)
                    .await
            }
        }
    }

    pub async fn follow_cloud_session<T, Fut, F>(
        &self,
        get_token: T,
        session_id: &str,
        after_seq: i64,
        cancel: CancellationToken,
        mut on_event: F,
    ) -> ClientResult<()>
    where
        T: Fn() -> Fut,
        Fut: Future<Output = ClientResult<String>>,
        F: FnMut(SessionStreamEvent) -> bool,
    {
        let mut cursor = after_seq.max(0);
        let mut attempt = 0usize;
        loop {
            if cancel.is_cancelled() {
                return Ok(());
            }
            let token = get_token().await?;
            match self.open_session_stream(&token, session_id, cursor).await {
                Ok(resp) => {
                    attempt = 0;
                    match Self::drain_session_response(resp, &cancel, &mut cursor, &mut on_event)
                        .await
                    {
                        Ok(true) => return Ok(()),
                        Ok(false) => {}
                        Err(err) => {
                            tracing::warn!(
                                session = session_id,
                                error = %err,
                                "session stream interrupted, reconnecting"
                            );
                        }
                    }
                }
                Err(err) if err.is_auth() || err.status == Some(404) => return Err(err),
                Err(err) => {
                    attempt += 1;
                    if attempt > MAX_FOLLOW_RECONNECTS {
                        return Err(err);
                    }
                }
            }
            let backoff = Duration::from_millis((500u64 << attempt.min(4)).min(8_000));
            tokio::select! {
                _ = cancel.cancelled() => return Ok(()),
                _ = tokio::time::sleep(backoff) => {}
            }
        }
    }

    pub async fn run_user_events_loop<T, Fut, F>(
        &self,
        get_token: T,
        cancel: CancellationToken,
        mut on_event: F,
    ) where
        T: Fn() -> Fut,
        Fut: Future<Output = ClientResult<String>>,
        F: FnMut(UserEvent),
    {
        let mut backoff_ms = 1_000u64;
        let mut connected_once = false;
        let mut last_seq = 0u64;

        loop {
            if cancel.is_cancelled() {
                return;
            }
            let token = match get_token().await {
                Ok(t) if !t.is_empty() => t,
                _ => {
                    tokio::select! {
                        _ = cancel.cancelled() => return,
                        _ = tokio::time::sleep(Duration::from_secs(3)) => continue,
                    }
                }
            };
            let request = self
                .streaming_http
                .get(self.url("/cloud/events"))
                .bearer_auth(&token)
                .header(reqwest::header::ACCEPT, "text/event-stream");
            let open = Self::send(request).await;
            let Ok(resp) = open else {
                tokio::select! {
                    _ = cancel.cancelled() => return,
                    _ = tokio::time::sleep(Duration::from_millis(backoff_ms)) => {
                        backoff_ms = (backoff_ms * 2).min(30_000);
                        continue;
                    }
                }
            };
            if !resp.status().is_success() {
                tokio::select! {
                    _ = cancel.cancelled() => return,
                    _ = tokio::time::sleep(Duration::from_millis(backoff_ms)) => {
                        backoff_ms = (backoff_ms * 2).min(30_000);
                        continue;
                    }
                }
            }
            backoff_ms = 1_000;
            if connected_once {
                on_event(UserEvent::ResyncRequired {
                    seq: last_seq,
                    reason: "reconnected".to_string(),
                });
            }
            connected_once = true;

            let mut stream = resp.bytes_stream().eventsource();
            let idle = Duration::from_secs(USER_EVENTS_IDLE_SECS);
            loop {
                let next = tokio::select! {
                    _ = cancel.cancelled() => return,
                    item = tokio::time::timeout(idle, stream.next()) => item,
                };
                match next {
                    Ok(Some(Ok(ev))) => {
                        let trimmed = ev.data.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        if let Ok(parsed) = serde_json::from_str::<UserEvent>(trimmed) {
                            match &parsed {
                                UserEvent::Heartbeat => continue,
                                UserEvent::SessionChanged { seq, .. }
                                | UserEvent::SessionDeleted { seq, .. }
                                | UserEvent::ProjectsChanged { seq }
                                | UserEvent::GithubChanged { seq }
                                | UserEvent::BudgetChanged { seq }
                                | UserEvent::ResyncRequired { seq, .. } => {
                                    last_seq = last_seq.max(*seq);
                                }
                            }
                            on_event(parsed);
                        }
                    }
                    Ok(None) | Ok(Some(Err(_))) | Err(_) => break,
                }
            }
            tokio::select! {
                _ = cancel.cancelled() => return,
                _ = tokio::time::sleep(Duration::from_millis(backoff_ms)) => {
                    backoff_ms = (backoff_ms * 2).min(30_000);
                }
            }
        }
    }
}
