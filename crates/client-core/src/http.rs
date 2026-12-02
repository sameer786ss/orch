use std::collections::HashSet;
use std::future::Future;
#[cfg(not(target_arch = "wasm32"))]
use std::path::Path;
use std::time::Duration;

use eventsource_stream::Eventsource;
use futures::{FutureExt, StreamExt};
use orch_protocol::events::{
    BlobRef, SessionPageRequest, SessionPageResponse, SessionRecordPage, SessionStreamEvent,
    UserEvent,
};
use orch_protocol::models::{
    BootstrapResponse, BudgetDto, CloudCancelRequest, CloudChatStreamRequest, CloudDirListing,
    CloudFileContent, CloudFileListResponse, CloudProjectDto, ConnectorAccountDto,
    ConnectorAccountsResponse, ConnectorCatalogEntry, ConnectorConnectRequest, ConnectorDto,
    CreateProjectRequest, RedirectUrlResponse, TerminalTicketResponse, ToolRouterExecuteRequest,
    ToolRouterExecuteResponse, ToolRouterSessionRequest, ToolRouterSessionResponse,
    TranscribeTicketResponse,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(not(target_arch = "wasm32"))]
use tokio::io::AsyncWriteExt;
#[cfg(not(target_arch = "wasm32"))]
use tokio_util::io::ReaderStream;
use url::Url;

use crate::error::{ClientError, ClientResult};

const STREAM_IDLE_SECS: u64 = 65;
const MAX_FOLLOW_RECONNECTS: usize = 6;
const USER_EVENTS_IDLE_SECS: u64 = 75;
#[cfg(not(target_arch = "wasm32"))]
const BLOB_TRANSFER_TIMEOUT_SECS: u64 = 300;
const EXECUTE_TIMEOUT_SECS: u64 = 130;

#[cfg(not(target_arch = "wasm32"))]
pub use tokio_util::sync::CancellationToken as StreamCancel;

#[cfg(target_arch = "wasm32")]
#[derive(Clone, Default)]
pub struct StreamCancel {
    inner: std::rc::Rc<std::cell::RefCell<CancelState>>,
}

#[cfg(target_arch = "wasm32")]
#[derive(Default)]
struct CancelState {
    cancelled: bool,
    waiters: Vec<futures::channel::oneshot::Sender<()>>,
}

#[cfg(target_arch = "wasm32")]
impl StreamCancel {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_cancelled(&self) -> bool {
        self.inner.borrow().cancelled
    }

    pub fn cancel(&self) {
        let waiters = {
            let mut st = self.inner.borrow_mut();
            st.cancelled = true;
            std::mem::take(&mut st.waiters)
        };
        for tx in waiters {
            let _ = tx.send(());
        }
    }

    pub async fn cancelled(&self) {
        let rx = {
            let mut st = self.inner.borrow_mut();
            if st.cancelled {
                return;
            }
            let (tx, rx) = futures::channel::oneshot::channel();
            st.waiters.push(tx);
            rx
        };
        let _ = rx.await;
    }
}

async fn sleep_duration(dur: Duration) {
    #[cfg(not(target_arch = "wasm32"))]
    tokio::time::sleep(dur).await;
    #[cfg(target_arch = "wasm32")]
    gloo_timers::future::TimeoutFuture::new(dur.as_millis().min(u32::MAX as u128) as u32).await;
}

async fn wait_or_cancel(cancel: &StreamCancel, dur: Duration) -> bool {
    let mut cancelled = std::pin::pin!(cancel.cancelled().fuse());
    let mut timer = std::pin::pin!(sleep_duration(dur).fuse());
    futures::select! {
        _ = cancelled => true,
        _ = timer => false,
    }
}

enum NextResult<T> {
    Cancelled,
    TimedOut,
    Item(Option<T>),
}

async fn next_with_idle<S, T>(stream: &mut S, cancel: &StreamCancel, idle: Duration) -> NextResult<T>
where
    S: futures::Stream<Item = T> + Unpin,
{
    let mut cancelled = std::pin::pin!(cancel.cancelled().fuse());
    let mut timer = std::pin::pin!(sleep_duration(idle).fuse());
    let mut next_item = std::pin::pin!(stream.next().fuse());
    futures::select! {
        _ = cancelled => NextResult::Cancelled,
        _ = timer => NextResult::TimedOut,
        item = next_item => NextResult::Item(item),
    }
}

fn apply_timeout(req: reqwest::RequestBuilder, _timeout: Option<Duration>) -> reqwest::RequestBuilder {
    #[cfg(not(target_arch = "wasm32"))]
    if let Some(t) = _timeout {
        return req.timeout(t);
    }
    req
}

#[derive(Clone)]
pub struct OrchHttpClient {
    gateway_base_url: String,
    orchd_base_url: String,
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
        let gateway_base_url = base_url.into().trim_end_matches('/').to_string();
        let orchd_base_url = format!("{gateway_base_url}/cloud");
        #[cfg(not(target_arch = "wasm32"))]
        let (http, streaming_http) = {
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
            (http, streaming_http)
        };
        #[cfg(target_arch = "wasm32")]
        let (http, streaming_http) = (reqwest::Client::new(), reqwest::Client::new());

        Ok(Self {
            gateway_base_url,
            orchd_base_url,
            http,
            streaming_http,
        })
    }

    pub fn raw_client(&self) -> &reqwest::Client {
        &self.http
    }

    pub fn gateway_base_url(&self) -> &str {
        &self.gateway_base_url
    }

    pub fn orchd_base_url(&self) -> &str {
        &self.orchd_base_url
    }

    fn gateway_url(&self, path: &str) -> String {
        format!("{}{path}", self.gateway_base_url)
    }

    fn orchd_url(&self, path: &str) -> String {
        format!("{}{path}", self.orchd_base_url)
    }

    fn to_ws_base(http_base: &str) -> String {
        if let Some(rest) = http_base.strip_prefix("https://") {
            format!("wss://{rest}")
        } else if let Some(rest) = http_base.strip_prefix("http://") {
            format!("ws://{rest}")
        } else {
            http_base.to_string()
        }
    }

    fn segment_url(base: &str, prefix: &str, segment: &str, suffix: &str) -> ClientResult<Url> {
        let mut url = Url::parse(&format!("{base}{prefix}")).map_err(ClientError::network)?;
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
        let msg = if body.trim().is_empty() { format!("HTTP {status}") } else { body };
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
        let client = if timeout.is_some() { &self.streaming_http } else { &self.http };
        let req = apply_timeout(client.post(url).bearer_auth(token).json(body), timeout);
        let resp = Self::check(Self::send(req).await?).await?;
        resp.json().await.map_err(ClientError::network)
    }

    async fn delete_ok(&self, token: &str, url: String) -> ClientResult<()> {
        let request = self.http.delete(url).bearer_auth(token);
        Self::check(Self::send(request).await?).await?;
        Ok(())
    }

    #[cfg(not(target_arch = "wasm32"))]
    async fn stream_response_to_file(resp: reqwest::Response, dest_path: &Path) -> ClientResult<u64> {
        if let Some(parent) = dest_path.parent() {
            tokio::fs::create_dir_all(parent).await.map_err(ClientError::network)?;
        }
        let unique = uuid::Uuid::new_v4().simple().to_string();
        let tmp_path = dest_path.with_extension(format!("part-{unique}"));
        let write_result: ClientResult<u64> = async {
            let mut file = tokio::fs::File::create(&tmp_path).await.map_err(ClientError::network)?;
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
            tokio::fs::rename(&tmp_path, dest_path).await.map_err(ClientError::network)?;
            Ok(total)
        }
        .await;
        if write_result.is_err() {
            let _ = tokio::fs::remove_file(&tmp_path).await;
        }
        write_result
    }

    pub async fn bootstrap(&self, token: &str) -> ClientResult<BootstrapResponse> {
        self.get_json(token, self.gateway_url("/bootstrap"), &[]).await
    }

    pub async fn budget(&self, token: &str) -> ClientResult<BudgetDto> {
        self.get_json(token, self.gateway_url("/budget"), &[]).await
    }

    pub async fn issue_transcribe_ticket(&self, token: &str) -> ClientResult<String> {
        let req = self.http.post(self.gateway_url("/transcribe/ticket")).bearer_auth(token);
        let resp = Self::check(Self::send(req).await?).await?;
        let parsed: TranscribeTicketResponse = resp.json().await.map_err(ClientError::network)?;
        Ok(parsed.ticket)
    }

    pub fn transcribe_ws_url(&self, ticket: Option<&str>, lang: &str) -> ClientResult<String> {
        let ws_base = Self::to_ws_base(&self.gateway_base_url);
        let mut url = Url::parse(&format!("{ws_base}/transcribe/stream")).map_err(ClientError::network)?;
        {
            let mut qp = url.query_pairs_mut();
            if !lang.is_empty() {
                qp.append_pair("lang", lang);
            }
            if let Some(t) = ticket.filter(|t| !t.is_empty()) {
                qp.append_pair("ticket", t);
            }
        }
        Ok(url.to_string())
    }

    pub async fn upload_blob_bytes(
        &self,
        token: &str,
        bytes: Vec<u8>,
        mime_type: &str,
        name: &str,
    ) -> ClientResult<BlobRef> {
        let req = self
            .streaming_http
            .post(self.orchd_url("/blobs"))
            .bearer_auth(token)
            .header(reqwest::header::CONTENT_TYPE, mime_type)
            .query(&[("name", name)])
            .body(bytes);
        let resp = Self::check(Self::send(req).await?).await?;
        resp.json().await.map_err(ClientError::network)
    }

    pub async fn download_blob_bytes(&self, token: &str, blob_id: &str) -> ClientResult<Vec<u8>> {
        let url = Self::segment_url(&self.orchd_base_url, "/blobs", blob_id, "")?;
        let req = self.streaming_http.get(url.as_str()).bearer_auth(token);
        let resp = Self::check(Self::send(req).await?).await?;
        Ok(resp.bytes().await.map_err(ClientError::network)?.to_vec())
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub async fn upload_blob_file(
        &self,
        token: &str,
        file_path: &Path,
        mime_type: &str,
        name: &str,
    ) -> ClientResult<BlobRef> {
        let file = tokio::fs::File::open(file_path).await.map_err(ClientError::network)?;
        let len = file.metadata().await.map_err(ClientError::network)?.len();
        let stream = ReaderStream::new(file);
        let req = self
            .streaming_http
            .post(self.orchd_url("/blobs"))
            .bearer_auth(token)
            .header(reqwest::header::CONTENT_TYPE, mime_type)
            .header(reqwest::header::CONTENT_LENGTH, len)
            .query(&[("name", name)])
            .timeout(Duration::from_secs(BLOB_TRANSFER_TIMEOUT_SECS))
            .body(reqwest::Body::wrap_stream(stream));
        let resp = Self::check(Self::send(req).await?).await?;
        resp.json().await.map_err(ClientError::network)
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub async fn download_blob_to_file(
        &self,
        token: &str,
        blob_id: &str,
        dest_path: &Path,
    ) -> ClientResult<u64> {
        let url = Self::segment_url(&self.orchd_base_url, "/blobs", blob_id, "")?;
        let req = self
            .streaming_http
            .get(url.as_str())
            .bearer_auth(token)
            .timeout(Duration::from_secs(BLOB_TRANSFER_TIMEOUT_SECS));
        let resp = Self::check(Self::send(req).await?).await?;
        Self::stream_response_to_file(resp, dest_path).await
    }

    pub async fn composio_catalog(&self, token: &str) -> ClientResult<Vec<ConnectorCatalogEntry>> {
        self.get_json(token, self.gateway_url("/composio/catalog"), &[]).await
    }

    pub async fn composio_accounts(&self, token: &str) -> ClientResult<Vec<ConnectorAccountDto>> {
        let resp: ConnectorAccountsResponse =
            self.get_json(token, self.gateway_url("/composio/accounts"), &[]).await?;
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
                self.gateway_url("/composio/connect"),
                &ConnectorConnectRequest {
                    toolkit: toolkit.to_string(),
                    platform: Some(platform.to_string()),
                },
            )
            .await?;
        Ok(resp.redirect_url)
    }

    pub async fn composio_disconnect(&self, token: &str, account_id: &str) -> ClientResult<()> {
        let url = Self::segment_url(&self.gateway_base_url, "/composio/accounts", account_id, "")?;
        self.delete_ok(token, url.to_string()).await
    }

    pub async fn connectors_list(&self, token: &str) -> ClientResult<Vec<ConnectorDto>> {
        let (catalog, accounts) = futures::try_join!(
            self.composio_catalog(token),
            self.composio_accounts(token),
        )?;
        let active: HashSet<String> = accounts
            .into_iter()
            .filter(|a| a.status.is_empty() || a.status.eq_ignore_ascii_case("ACTIVE"))
            .map(|a| a.toolkit.to_ascii_lowercase())
            .collect();
        Ok(catalog
            .into_iter()
            .map(|c| ConnectorDto {
                connected: active.contains(&c.id.to_ascii_lowercase()),
                id: c.id,
                name: c.name,
                description: c.description,
                category: c.category,
                icon_url: c.icon_url,
                tool_count: c.tool_count,
            })
            .collect())
    }

    pub async fn connector_disconnect(&self, token: &str, toolkit_or_account_id: &str) -> ClientResult<()> {
        let accounts = self.composio_accounts(token).await?;
        let matched: Vec<String> = accounts
            .into_iter()
            .filter(|a| a.toolkit.eq_ignore_ascii_case(toolkit_or_account_id) || a.id == toolkit_or_account_id)
            .map(|a| a.id)
            .collect();
        if matched.is_empty() {
            return self.composio_disconnect(token, toolkit_or_account_id).await;
        }
        for acc_id in matched {
            self.composio_disconnect(token, &acc_id).await?;
        }
        Ok(())
    }

    pub async fn composio_session(
        &self,
        token: &str,
        platform: Option<&str>,
    ) -> ClientResult<ToolRouterSessionResponse> {
        self.post_json(
            token,
            self.gateway_url("/composio/session"),
            &ToolRouterSessionRequest { platform: platform.map(str::to_string) },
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
        let url = Self::segment_url(&self.gateway_base_url, "/composio/session", session_id, "execute")?;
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

    pub async fn cloud_projects(&self, token: &str) -> ClientResult<Vec<CloudProjectDto>> {
        self.get_json(token, self.orchd_url("/projects"), &[]).await
    }

    pub async fn create_cloud_project(
        &self,
        token: &str,
        name: &str,
        path: Option<String>,
        repo_url: Option<String>,
    ) -> ClientResult<CloudProjectDto> {
        self.post_json(
            token,
            self.orchd_url("/projects"),
            &CreateProjectRequest { name: name.to_string(), path, repo_url },
        )
        .await
    }

    pub async fn delete_cloud_project(&self, token: &str, project_id: &str) -> ClientResult<()> {
        let url = Self::segment_url(&self.orchd_base_url, "/projects", project_id, "")?;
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
        self.get_json(token, self.orchd_url("/sessions"), &q).await
    }

    pub async fn cloud_session_history(
        &self,
        token: &str,
        session_id: &str,
        limit: usize,
        before_seq: Option<i64>,
    ) -> ClientResult<SessionRecordPage> {
        let url = Self::segment_url(&self.orchd_base_url, "/sessions", session_id, "history")?;
        let mut q = vec![("limit", limit.to_string())];
        if let Some(before) = before_seq {
            q.push(("before", before.to_string()));
        }
        self.get_json(token, url.to_string(), &q).await
    }

    pub async fn delete_cloud_session(&self, token: &str, session_id: &str) -> ClientResult<()> {
        let url = Self::segment_url(&self.orchd_base_url, "/sessions", session_id, "")?;
        self.delete_ok(token, url.to_string()).await
    }

    pub async fn cancel_cloud_chat(&self, token: &str, session_id: &str) -> ClientResult<()> {
        let _: Value = self
            .post_json(
                token,
                self.orchd_url("/chat/cancel"),
                &CloudCancelRequest { session_id: session_id.to_string() },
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
        self.get_json(token, self.orchd_url("/files/list"), &q).await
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
        self.get_json(token, self.orchd_url("/files/tree"), &q).await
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
        self.get_json(token, self.orchd_url("/files/text"), &q).await
    }

    pub async fn cloud_file_binary(
        &self,
        token: &str,
        workspace: &str,
        path: &str,
    ) -> ClientResult<Vec<u8>> {
        let request = self
            .http
            .get(self.orchd_url("/files/binary"))
            .bearer_auth(token)
            .query(&[("workspace", workspace), ("path", path)]);
        let resp = Self::check(Self::send(request).await?).await?;
        Ok(resp.bytes().await.map_err(ClientError::network)?.to_vec())
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub async fn cloud_file_binary_to_file(
        &self,
        token: &str,
        workspace: &str,
        path: &str,
        dest_path: &Path,
    ) -> ClientResult<u64> {
        let request = self
            .streaming_http
            .get(self.orchd_url("/files/binary"))
            .bearer_auth(token)
            .query(&[("workspace", workspace), ("path", path)])
            .timeout(Duration::from_secs(BLOB_TRANSFER_TIMEOUT_SECS));
        let resp = Self::check(Self::send(request).await?).await?;
        Self::stream_response_to_file(resp, dest_path).await
    }

    pub async fn issue_terminal_ticket(&self, token: &str) -> ClientResult<String> {
        let req = self.http.post(self.orchd_url("/terminal/ticket")).bearer_auth(token);
        let resp = Self::check(Self::send(req).await?).await?;
        let parsed: TerminalTicketResponse = resp.json().await.map_err(ClientError::network)?;
        Ok(parsed.ticket)
    }

    pub fn terminal_ws_url(
        &self,
        workspace: &str,
        cols: u16,
        rows: u16,
        ticket: &str,
    ) -> ClientResult<String> {
        let ws_base = Self::to_ws_base(&self.orchd_base_url);
        let mut url = Url::parse(&format!("{ws_base}/terminal")).map_err(ClientError::network)?;
        url.query_pairs_mut()
            .append_pair("workspace", workspace)
            .append_pair("cols", &cols.to_string())
            .append_pair("rows", &rows.to_string())
            .append_pair("ticket", ticket);
        Ok(url.to_string())
    }

    pub async fn post_local_json<B: Serialize + ?Sized, T: DeserializeOwned>(
        &self,
        token: &str,
        path: &str,
        body: &B,
        timeout: Duration,
    ) -> ClientResult<T> {
        self.post_json_timeout(token, self.gateway_url(path), body, Some(timeout))
            .await
    }

    async fn open_session_stream(
        &self,
        token: &str,
        session_id: &str,
        after_seq: i64,
    ) -> ClientResult<reqwest::Response> {
        let url = Self::segment_url(&self.orchd_base_url, "/sessions", session_id, "stream")?;
        let request = self
            .streaming_http
            .get(url.as_str())
            .bearer_auth(token)
            .header(reqwest::header::ACCEPT, "text/event-stream")
            .query(&[("afterSeq", after_seq.max(0).to_string())]);
        Self::check(Self::send(request).await?).await
    }

    async fn drain_session_response<F>(
        resp: reqwest::Response,
        cancel: &StreamCancel,
        cursor: &mut i64,
        on_event: &mut F,
    ) -> Result<bool, String>
    where
        F: FnMut(SessionStreamEvent) -> bool,
    {
        let mut stream = resp.bytes_stream().eventsource();
        let idle = Duration::from_secs(STREAM_IDLE_SECS);
        loop {
            match next_with_idle(&mut stream, cancel, idle).await {
                NextResult::Cancelled => return Ok(true),
                NextResult::TimedOut => return Err("stream timed out".to_string()),
                NextResult::Item(None) => return Ok(false),
                NextResult::Item(Some(Err(err))) => return Err(err.to_string()),
                NextResult::Item(Some(Ok(ev))) => {
                    let trimmed = ev.data.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let Ok(parsed) = serde_json::from_str::<SessionStreamEvent>(trimmed) else {
                        continue;
                    };
                    match &parsed {
                        SessionStreamEvent::Heartbeat => continue,
                        SessionStreamEvent::Entry { record } => *cursor = (*cursor).max(record.seq),
                        SessionStreamEvent::LiveSnapshot { snapshot } => {
                            *cursor = (*cursor).max(snapshot.base_seq);
                        }
                        SessionStreamEvent::Delta { base_seq, .. } => *cursor = (*cursor).max(*base_seq),
                        SessionStreamEvent::TurnCommitted { last_seq, .. } => {
                            *cursor = (*cursor).max(*last_seq);
                        }
                        SessionStreamEvent::Done { last_seq, .. } => {
                            *cursor = (*cursor).max(*last_seq);
                            let _ = on_event(parsed);
                            return Ok(true);
                        }
                    }
                    if on_event(parsed) {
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
        cancel: StreamCancel,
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
            .post(self.orchd_url("/chat/stream"))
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
        cancel: StreamCancel,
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
                    match Self::drain_session_response(resp, &cancel, &mut cursor, &mut on_event).await {
                        Ok(true) => return Ok(()),
                        Ok(false) | Err(_) => {}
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
            if wait_or_cancel(&cancel, backoff).await {
                return Ok(());
            }
        }
    }

    pub async fn run_user_events_loop<T, Fut, F>(
        &self,
        get_token: T,
        cancel: StreamCancel,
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
                    if wait_or_cancel(&cancel, Duration::from_secs(3)).await {
                        return;
                    }
                    continue;
                }
            };
            let request = self
                .streaming_http
                .get(self.orchd_url("/events"))
                .bearer_auth(&token)
                .header(reqwest::header::ACCEPT, "text/event-stream");
            let Ok(resp) = Self::send(request).await else {
                if wait_or_cancel(&cancel, Duration::from_millis(backoff_ms)).await {
                    return;
                }
                backoff_ms = (backoff_ms * 2).min(30_000);
                continue;
            };
            if !resp.status().is_success() {
                if wait_or_cancel(&cancel, Duration::from_millis(backoff_ms)).await {
                    return;
                }
                backoff_ms = (backoff_ms * 2).min(30_000);
                continue;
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
                match next_with_idle(&mut stream, &cancel, idle).await {
                    NextResult::Cancelled => return,
                    NextResult::Item(Some(Ok(ev))) => {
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
                                | UserEvent::BudgetChanged { seq }
                                | UserEvent::ResyncRequired { seq, .. } => {
                                    last_seq = last_seq.max(*seq);
                                }
                            }
                            on_event(parsed);
                        }
                    }
                    NextResult::Item(None) | NextResult::Item(Some(Err(_))) | NextResult::TimedOut => {
                        break;
                    }
                }
            }
            if wait_or_cancel(&cancel, Duration::from_millis(backoff_ms)).await {
                return;
            }
            backoff_ms = (backoff_ms * 2).min(30_000);
        }
    }
}
