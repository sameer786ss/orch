use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use eventsource_stream::Eventsource;
use orch_protocol::{
    ApprovalDecision, AttachmentInputDto, AuthExchangeResponseDto, AuthUserDto,
    BootstrapResponseDto, BudgetStatusDto, ComposioConnectRequestDto, ComposioConnectResponseDto,
    ComposioToolkitDto, ComposioToolkitsResponseDto, CreateThreadRequestDto,
    FileContentResponseDto, FileListResponseDto, FileSearchResponseDto, InteractionDto,
    OkResponseDto, PushPlatform, PushRegisterRequestDto, RegisterWorkspaceRequestDto,
    RespondInteractionRequestDto, SendPromptRequestDto, StartRunResponseDto, SteerRunRequestDto,
    TerminalClientFrameDto, TerminalServerFrameDto, ThinkingLevel, ThreadSnapshotResponseDto,
    ThreadSummaryDto, ToolPolicyDto, TranscribeTokenResponseDto, UpdateThreadRequestDto,
    UserEventDto, WarmWorkspaceRequest, WorkspaceRefDto,
};
use reqwest::Method;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokio::sync::{RwLock, mpsc};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::http::header::AUTHORIZATION;
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::auth_http::{
    RefreshTokenError, exchange_auth_code_with_server, refresh_firebase_id_token,
    sign_in_with_firebase_custom_token,
};
use crate::models::{ClientError, ClientFirebaseTokens, ClientTerminalServerFrame};

#[uniffi::export(callback_interface)]
pub trait AuthTokenProvider: Send + Sync {
    fn bearer_token(&self, force_refresh: bool) -> Option<String>;
}

#[uniffi::export(callback_interface)]
pub trait EventStreamListener: Send + Sync {
    fn on_connected(&self, reconnected: bool);
    fn on_event(&self, event: UserEventDto);
    fn on_disconnected(&self, reason: String);
}

#[uniffi::export(callback_interface)]
pub trait TerminalListener: Send + Sync {
    fn on_frame(&self, frame: ClientTerminalServerFrame);
    fn on_closed(&self);
}

#[uniffi::export(callback_interface)]
pub trait TranscriptionListener: Send + Sync {
    fn on_transcript(&self, text: String, end_of_turn: bool, formatted: bool);
    fn on_error(&self, message: String);
    fn on_closed(&self);
}

#[derive(uniffi::Object)]
pub struct ClientStreamHandle {
    cancel: CancellationToken,
}

#[uniffi::export]
impl ClientStreamHandle {
    pub fn disconnect(&self) {
        self.cancel.cancel();
    }
}

enum TerminalCommand {
    Input(Vec<u8>),
    Resize { cols: u16, rows: u16 },
}

#[derive(uniffi::Object)]
pub struct ClientTerminalHandle {
    tx: mpsc::Sender<TerminalCommand>,
    cancel: CancellationToken,
}

#[uniffi::export(async_runtime = "tokio")]
impl ClientTerminalHandle {
    pub async fn write(&self, data: String) -> Result<(), ClientError> {
        self.write_bytes(data.into_bytes()).await
    }

    pub async fn write_bytes(&self, data: Vec<u8>) -> Result<(), ClientError> {
        self.tx
            .send(TerminalCommand::Input(data))
            .await
            .map_err(|_| ClientError::network("Terminal closed"))
    }

    pub async fn resize(&self, cols: u16, rows: u16) -> Result<(), ClientError> {
        self.tx
            .send(TerminalCommand::Resize { cols, rows })
            .await
            .map_err(|_| ClientError::network("Terminal closed"))
    }

    pub fn disconnect(&self) {
        self.cancel.cancel();
    }
}

enum AudioCommand {
    Pcm(Vec<u8>),
    Terminate,
}

#[derive(uniffi::Object)]
pub struct ClientTranscriptionHandle {
    tx: mpsc::Sender<AudioCommand>,
    cancel: CancellationToken,
}

#[uniffi::export(async_runtime = "tokio")]
impl ClientTranscriptionHandle {
    pub async fn send_pcm16(&self, pcm_bytes: Vec<u8>) -> Result<(), ClientError> {
        self.tx
            .send(AudioCommand::Pcm(pcm_bytes))
            .await
            .map_err(|_| ClientError::network("Transcription session closed"))
    }

    pub async fn terminate(&self) {
        let _ = self.tx.send(AudioCommand::Terminate).await;
    }

    pub fn disconnect(&self) {
        self.cancel.cancel();
    }
}

#[derive(uniffi::Object)]
pub struct OrchMobileClient {
    base_url: RwLock<String>,
    http: reqwest::Client,
    token_provider: Arc<dyn AuthTokenProvider>,
}

fn reqwest_client_builder() -> Result<reqwest::ClientBuilder, ClientError> {
    let builder = reqwest::Client::builder();
    #[cfg(target_os = "android")]
    let builder = {
        let root_store = rustls::RootCertStore {
            roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
        };
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let tls_builder = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| ClientError::network(format!("Failed to configure TLS versions: {e}")))?;
        let mut tls_config = tls_builder
            .with_root_certificates(root_store)
            .with_no_client_auth();
        tls_config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
        builder.tls_backend_preconfigured(tls_config)
    };
    Ok(builder)
}

#[uniffi::export(async_runtime = "tokio")]
impl OrchMobileClient {
    #[uniffi::constructor]
    pub fn new(
        base_url: String,
        token_provider: Box<dyn AuthTokenProvider>,
    ) -> Result<Self, ClientError> {
        let http = reqwest_client_builder()?
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(|e| ClientError::network(format!("Failed to build HTTP client: {e}")))?;
        Ok(Self {
            base_url: RwLock::new(base_url.trim().trim_end_matches('/').to_string()),
            http,
            token_provider: Arc::from(token_provider),
        })
    }

    pub async fn set_base_url(&self, base_url: String) {
        let mut guard = self.base_url.write().await;
        *guard = base_url.trim().trim_end_matches('/').to_string();
    }

    pub async fn get_base_url(&self) -> String {
        self.base_url.read().await.clone()
    }

    pub async fn exchange_auth_code(
        &self,
        code: String,
        code_verifier: String,
    ) -> Result<AuthExchangeResponseDto, ClientError> {
        let base = self.base_url.read().await.clone();
        exchange_auth_code_with_server(&self.http, &base, &code, &code_verifier).await
    }

    pub async fn firebase_sign_in_custom_token(
        &self,
        firebase_api_key: String,
        custom_token: String,
    ) -> Result<ClientFirebaseTokens, ClientError> {
        sign_in_with_firebase_custom_token(&self.http, &firebase_api_key, &custom_token).await
    }

    pub async fn firebase_refresh_token(
        &self,
        firebase_api_key: String,
        refresh_token: String,
    ) -> Result<ClientFirebaseTokens, ClientError> {
        refresh_firebase_id_token(&self.http, &firebase_api_key, &refresh_token)
            .await
            .map_err(|e| match e {
                RefreshTokenError::Revoked => {
                    ClientError::unauthorized("Session expired. Please sign in again.")
                }
                RefreshTokenError::Transient(msg) => ClientError::network(msg),
            })
    }

    pub async fn get_me(&self) -> Result<AuthUserDto, ClientError> {
        self.request_json(Method::GET, "/v1/auth/me", &(), None::<&()>)
            .await
    }

    pub async fn logout(&self) -> Result<(), ClientError> {
        let _: OkResponseDto = self
            .request_json(Method::POST, "/v1/auth/logout", &(), None::<&()>)
            .await?;
        Ok(())
    }

    pub async fn abandon_auth(&self) -> Result<(), ClientError> {
        let _: OkResponseDto = self
            .request_json(Method::POST, "/v1/auth/abandon", &(), None::<&()>)
            .await?;
        Ok(())
    }

    pub async fn bootstrap(&self) -> Result<BootstrapResponseDto, ClientError> {
        self.request_json(Method::GET, "/v1/bootstrap", &(), None::<&()>)
            .await
    }

    pub async fn get_budget(&self) -> Result<BudgetStatusDto, ClientError> {
        self.request_json(Method::GET, "/v1/budget", &(), None::<&()>)
            .await
    }

    pub async fn list_workspaces(&self) -> Result<Vec<WorkspaceRefDto>, ClientError> {
        self.request_json(Method::GET, "/v1/workspaces", &(), None::<&()>)
            .await
    }

    pub async fn register_workspace(
        &self,
        workspace_uri: Option<String>,
        label: String,
        repo_url: Option<String>,
        init_git: bool,
    ) -> Result<WorkspaceRefDto, ClientError> {
        let body = RegisterWorkspaceRequestDto {
            workspace_uri,
            label,
            repo_url,
            init_git,
        };
        self.request_json(Method::POST, "/v1/workspaces", &(), Some(&body))
            .await
    }

    pub async fn delete_workspace(&self, workspace_uri: String) -> Result<(), ClientError> {
        let _: OkResponseDto = self
            .request_json(
                Method::DELETE,
                "/v1/workspaces",
                &[("workspaceUri", workspace_uri)],
                None::<&()>,
            )
            .await?;
        Ok(())
    }

    pub async fn warm_workspace(&self, workspace_uri: String) -> Result<(), ClientError> {
        let body = WarmWorkspaceRequest { workspace_uri };
        self.request_empty(Method::POST, "/v1/workspaces/warm", &(), Some(&body))
            .await
    }

    pub async fn list_threads(&self) -> Result<Vec<ThreadSummaryDto>, ClientError> {
        self.request_json(Method::GET, "/v1/threads", &(), None::<&()>)
            .await
    }

    pub async fn create_thread(
        &self,
        workspace_uri: Option<String>,
        model_id: Option<String>,
        thinking_level: Option<ThinkingLevel>,
    ) -> Result<ThreadSummaryDto, ClientError> {
        let body = CreateThreadRequestDto {
            workspace_uri,
            model_id,
            thinking_level,
            title: None,
        };
        self.request_json(Method::POST, "/v1/threads", &(), Some(&body))
            .await
    }

    pub async fn get_thread(&self, thread_id: String) -> Result<ThreadSnapshotResponseDto, ClientError> {
        let path = format!("/v1/threads/{}", url_encode_segment(&thread_id));
        self.request_json(Method::GET, &path, &(), None::<&()>)
            .await
    }

    pub async fn update_thread(
        &self,
        thread_id: String,
        title: Option<String>,
        model_id: Option<String>,
        thinking_level: Option<ThinkingLevel>,
    ) -> Result<ThreadSummaryDto, ClientError> {
        let path = format!("/v1/threads/{}", url_encode_segment(&thread_id));
        let body = UpdateThreadRequestDto {
            title,
            model_id,
            thinking_level,
        };
        self.request_json(Method::PATCH, &path, &(), Some(&body))
            .await
    }

    pub async fn delete_thread(&self, thread_id: String) -> Result<(), ClientError> {
        let path = format!("/v1/threads/{}", url_encode_segment(&thread_id));
        let _: OkResponseDto = self
            .request_json(Method::DELETE, &path, &(), None::<&()>)
            .await?;
        Ok(())
    }

    pub async fn start_run(
        &self,
        thread_id: String,
        text: String,
        attachments: Vec<AttachmentInputDto>,
        model_id: Option<String>,
        thinking_level: Option<ThinkingLevel>,
    ) -> Result<StartRunResponseDto, ClientError> {
        let path = format!("/v1/threads/{}/runs", url_encode_segment(&thread_id));
        let body = SendPromptRequestDto {
            text,
            attachments,
            model_id,
            thinking_level,
        };
        self.request_json(Method::POST, &path, &(), Some(&body))
            .await
    }

    pub async fn steer_run(
        &self,
        thread_id: String,
        text: String,
        attachments: Vec<AttachmentInputDto>,
    ) -> Result<(), ClientError> {
        let path = format!("/v1/threads/{}/steer", url_encode_segment(&thread_id));
        let body = SteerRunRequestDto { text, attachments };
        let _: OkResponseDto = self
            .request_json(Method::POST, &path, &(), Some(&body))
            .await?;
        Ok(())
    }

    pub async fn cancel_run(&self, run_id: String) -> Result<(), ClientError> {
        let path = format!("/v1/runs/{}/cancel", url_encode_segment(&run_id));
        let _: OkResponseDto = self
            .request_json(Method::POST, &path, &(), None::<&()>)
            .await?;
        Ok(())
    }

    pub async fn respond_interaction(
        &self,
        interaction_id: String,
        decision: Option<ApprovalDecision>,
        answer: Option<String>,
        action_token: Option<String>,
    ) -> Result<InteractionDto, ClientError> {
        let path = format!("/v1/interactions/{}/respond", url_encode_segment(&interaction_id));
        let body = RespondInteractionRequestDto {
            decision,
            answer,
            action_token,
        };
        self.request_json(Method::POST, &path, &(), Some(&body))
            .await
    }

    pub async fn list_tool_policies(&self) -> Result<Vec<ToolPolicyDto>, ClientError> {
        self.request_json(Method::GET, "/v1/policies", &(), None::<&()>)
            .await
    }

    pub async fn delete_tool_policy(&self, policy_id: String) -> Result<(), ClientError> {
        let path = format!("/v1/policies/{}", url_encode_segment(&policy_id));
        let _: OkResponseDto = self
            .request_json(Method::DELETE, &path, &(), None::<&()>)
            .await?;
        Ok(())
    }

    pub async fn list_files(
        &self,
        workspace_uri: String,
        dir: Option<String>,
    ) -> Result<FileListResponseDto, ClientError> {
        let mut query = vec![("workspaceUri", workspace_uri)];
        if let Some(d) = dir.filter(|s| !s.is_empty()) {
            query.push(("dir", d));
        }
        self.request_json(Method::GET, "/v1/files", &query, None::<&()>)
            .await
    }

    pub async fn read_file_content(
        &self,
        workspace_uri: String,
        path: String,
    ) -> Result<FileContentResponseDto, ClientError> {
        self.request_json(
            Method::GET,
            "/v1/files/content",
            &[("workspaceUri", workspace_uri), ("path", path)],
            None::<&()>,
        )
        .await
    }

    pub async fn download_file(
        &self,
        workspace_uri: String,
        path: String,
    ) -> Result<Vec<u8>, ClientError> {
        let resp = self
            .send_authed(
                Method::GET,
                "/v1/files/content",
                &[
                    ("workspaceUri", workspace_uri),
                    ("path", path),
                    ("raw", "true".to_string()),
                ],
                None::<&()>,
            )
            .await?;
        let status = resp.status();
        if !status.is_success() {
            return Err(parse_http_error(resp).await);
        }
        resp.bytes()
            .await
            .map(|b| b.to_vec())
            .map_err(|e| ClientError::network(format!("Download failed: {e}")))
    }

    pub async fn search_files(
        &self,
        workspace_uri: String,
        query_text: String,
    ) -> Result<FileSearchResponseDto, ClientError> {
        self.request_json(
            Method::GET,
            "/v1/files/search",
            &[("workspaceUri", workspace_uri), ("query", query_text)],
            None::<&()>,
        )
        .await
    }

    pub async fn list_composio_toolkits(&self) -> Result<Vec<ComposioToolkitDto>, ClientError> {
        let dto: ComposioToolkitsResponseDto = self
            .request_json(
                Method::GET,
                "/v1/gateway/composio/toolkits",
                &(),
                None::<&()>,
            )
            .await?;
        Ok(dto.toolkits)
    }

    pub async fn connect_composio(
        &self,
        toolkit: String,
        callback_url: Option<String>,
    ) -> Result<ComposioConnectResponseDto, ClientError> {
        let body = ComposioConnectRequestDto {
            toolkit,
            callback_url,
        };
        self.request_json(
            Method::POST,
            "/v1/gateway/composio/connect",
            &(),
            Some(&body),
        )
        .await
    }

    pub async fn disconnect_composio(&self, connection_id: String) -> Result<(), ClientError> {
        let path = format!(
            "/v1/gateway/composio/connections/{}",
            url_encode_segment(&connection_id)
        );
        let _: OkResponseDto = self
            .request_json(Method::DELETE, &path, &(), None::<&()>)
            .await?;
        Ok(())
    }

    pub async fn create_transcribe_token(&self) -> Result<TranscribeTokenResponseDto, ClientError> {
        self.request_json(
            Method::POST,
            "/v1/gateway/transcribe/token",
            &(),
            None::<&()>,
        )
        .await
    }

    pub async fn register_push_token(
        &self,
        fcm_token: String,
        device_label: Option<String>,
    ) -> Result<(), ClientError> {
        let body = PushRegisterRequestDto {
            platform: PushPlatform::AndroidFcm,
            fcm_token: Some(fcm_token),
            web_subscription: None,
            device_label,
        };
        let _: OkResponseDto = self
            .request_json(Method::POST, "/v1/push/register", &(), Some(&body))
            .await?;
        Ok(())
    }

    pub async fn open_event_stream(
        &self,
        workspace_uri: Option<String>,
        since_seq: Option<u64>,
        listener: Box<dyn EventStreamListener>,
    ) -> Arc<ClientStreamHandle> {
        let cancel = CancellationToken::new();
        let child_cancel = cancel.clone();
        let base_url = self.base_url.read().await.clone();
        let http = self.http.clone();
        let provider = Arc::clone(&self.token_provider);
        let listener: Arc<dyn EventStreamListener> = Arc::from(listener);

        tokio::spawn(async move {
            let mut last_id = since_seq.map(|s| s.to_string());
            let mut attempt: u32 = 0;
            let mut connected_once = false;

            loop {
                if child_cancel.is_cancelled() {
                    break;
                }
                let force = attempt > 0;
                let token = match fetch_token(&provider, force).await {
                    Some(t) => t,
                    None => {
                        listener.on_disconnected("Authentication required".to_string());
                        if !sleep_backoff(&child_cancel, attempt).await {
                            break;
                        }
                        attempt = attempt.saturating_add(1).min(6);
                        continue;
                    }
                };

                let mut url_str = format!("{base_url}/v1/events");
                if let Some(ws) = workspace_uri.as_deref().filter(|s| !s.is_empty())
                    && let Ok(mut u) = Url::parse(&url_str)
                {
                    u.query_pairs_mut().append_pair("workspaceUri", ws);
                    url_str = u.to_string();
                }

                let stream_client = match reqwest_client_builder()
                    .and_then(|b| {
                        b.connect_timeout(Duration::from_secs(15))
                            .build()
                            .map_err(|e| ClientError::network(format!("Failed to build stream client: {e}")))
                    })
                {
                    Ok(c) => c,
                    Err(_) => http.clone(),
                };
                let mut stream_req = stream_client
                    .get(&url_str)
                    .bearer_auth(&token)
                    .header("Accept", "text/event-stream");
                if let Some(id) = &last_id {
                    stream_req = stream_req.header("Last-Event-ID", id);
                }

                let resp = tokio::select! {
                    () = child_cancel.cancelled() => break,
                    res = stream_req.send() => res,
                };

                match resp {
                    Ok(res) if res.status().is_success() => {
                        attempt = 0;
                        let reconnected = connected_once;
                        connected_once = true;
                        listener.on_connected(reconnected);
                        let mut sse = res.bytes_stream().eventsource();
                        loop {
                            let next = tokio::select! {
                                () = child_cancel.cancelled() => None,
                                item = sse.next() => item,
                            };
                            let Some(item) = next else {
                                break;
                            };
                            match item {
                                Ok(ev) => {
                                    if !ev.id.is_empty() {
                                        last_id = Some(ev.id);
                                    }
                                    if ev.event == "heartbeat" || ev.data.trim() == "heartbeat" {
                                        continue;
                                    }
                                    if ev.data.trim().is_empty() {
                                        continue;
                                    }
                                    if let Ok(dto) = serde_json::from_str::<UserEventDto>(&ev.data) {
                                        listener.on_event(dto);
                                    }
                                }
                                Err(err) => {
                                    listener.on_disconnected(err.to_string());
                                    break;
                                }
                            }
                        }
                    }
                    Ok(res) => {
                        let status = res.status().as_u16();
                        let err = parse_http_error(res).await;
                        listener.on_disconnected(err.to_string());
                        if status == 401 {
                            let _ = fetch_token(&provider, true).await;
                        }
                    }
                    Err(err) => {
                        listener.on_disconnected(err.to_string());
                    }
                }

                if !sleep_backoff(&child_cancel, attempt).await {
                    break;
                }
                attempt = attempt.saturating_add(1).min(6);
            }
        });

        Arc::new(ClientStreamHandle { cancel })
    }

    pub async fn open_terminal(
        &self,
        workspace_uri: String,
        cols: u16,
        rows: u16,
        listener: Box<dyn TerminalListener>,
    ) -> Result<Arc<ClientTerminalHandle>, ClientError> {
        let base_url = self.base_url.read().await.clone();
        let token = fetch_token(&self.token_provider, false)
            .await
            .ok_or_else(|| ClientError::unauthorized("Sign in required"))?;

        let ws_base = base_url
            .replacen("https://", "wss://", 1)
            .replacen("http://", "ws://", 1);
        let mut url = Url::parse(&format!("{ws_base}/v1/terminal/ws"))
            .map_err(|e| ClientError::invalid_input(format!("Invalid terminal URL: {e}")))?;
        {
            let mut q = url.query_pairs_mut();
            q.append_pair("workspaceUri", &workspace_uri)
                .append_pair("cols", &cols.to_string())
                .append_pair("rows", &rows.to_string());
        }

        let mut req = url
            .as_str()
            .into_client_request()
            .map_err(|e| ClientError::invalid_input(e.to_string()))?;
        let auth_header = HeaderValue::from_str(&format!("Bearer {token}"))
            .map_err(|e| ClientError::invalid_input(e.to_string()))?;
        req.headers_mut().insert(AUTHORIZATION, auth_header);

        let (ws_stream, _) = connect_async(req)
            .await
            .map_err(|e| ClientError::network(format!("Terminal connection failed: {e}")))?;

        let (mut write, mut read) = ws_stream.split();
        let (tx, mut rx) = mpsc::channel::<TerminalCommand>(64);
        let cancel = CancellationToken::new();
        let child_cancel = cancel.clone();
        let listener: Arc<dyn TerminalListener> = Arc::from(listener);

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    () = child_cancel.cancelled() => {
                        let _ = write.close().await;
                        break;
                    }
                    outgoing = rx.recv() => {
                        match outgoing {
                            Some(TerminalCommand::Input(bytes)) => {
                                if write.send(Message::Binary(bytes.into())).await.is_err() {
                                    break;
                                }
                            }
                            Some(TerminalCommand::Resize { cols, rows }) => {
                                let frame = TerminalClientFrameDto::Resize { cols, rows };
                                if let Ok(text) = serde_json::to_string(&frame)
                                    && write.send(Message::Text(text.into())).await.is_err()
                                {
                                    break;
                                }
                            }
                            None => {
                                let _ = write.close().await;
                                break;
                            }
                        }
                    }
                    incoming = read.next() => {
                        match incoming {
                            Some(Ok(Message::Binary(bytes))) => {
                                listener.on_frame(ClientTerminalServerFrame::Output {
                                    data: bytes.to_vec(),
                                });
                            }
                            Some(Ok(Message::Text(text))) => {
                                if let Ok(frame) = serde_json::from_str::<TerminalServerFrameDto>(&text) {
                                    listener.on_frame(frame.into());
                                }
                            }
                            Some(Ok(Message::Close(_))) | None => break,
                            Some(Ok(_)) => {}
                            Some(Err(err)) => {
                                listener.on_frame(ClientTerminalServerFrame::Error {
                                    message: err.to_string(),
                                });
                                break;
                            }
                        }
                    }
                }
            }
            listener.on_closed();
        });

        Ok(Arc::new(ClientTerminalHandle { tx, cancel }))
    }

    pub async fn open_transcription(
        &self,
        token: String,
        sample_rate: u32,
        listener: Box<dyn TranscriptionListener>,
    ) -> Result<Arc<ClientTranscriptionHandle>, ClientError> {
        let mut url = Url::parse("wss://streaming.assemblyai.com/v3/ws")
            .map_err(|e| ClientError::invalid_input(e.to_string()))?;
        {
            let mut q = url.query_pairs_mut();
            q.append_pair("token", &token)
                .append_pair("sample_rate", &sample_rate.to_string())
                .append_pair("format_turns", "true");
        }

        let req = url
            .as_str()
            .into_client_request()
            .map_err(|e| ClientError::invalid_input(e.to_string()))?;

        let (ws_stream, _) = connect_async(req)
            .await
            .map_err(|e| ClientError::network(format!("Transcription connection failed: {e}")))?;

        let (mut write, mut read) = ws_stream.split();
        let (tx, mut rx) = mpsc::channel::<AudioCommand>(64);
        let cancel = CancellationToken::new();
        let child_cancel = cancel.clone();
        let listener: Arc<dyn TranscriptionListener> = Arc::from(listener);

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    () = child_cancel.cancelled() => {
                        let _ = write.close().await;
                        break;
                    }
                    cmd = rx.recv() => {
                        match cmd {
                            Some(AudioCommand::Pcm(bytes)) => {
                                if write.send(Message::Binary(bytes.into())).await.is_err() {
                                    break;
                                }
                            }
                            Some(AudioCommand::Terminate) => {
                                let msg = json!({ "type": "Terminate" }).to_string();
                                let _ = write.send(Message::Text(msg.into())).await;
                            }
                            None => {
                                let _ = write.close().await;
                                break;
                            }
                        }
                    }
                    incoming = read.next() => {
                        match incoming {
                            Some(Ok(Message::Text(text))) => {
                                if let Ok(v) = serde_json::from_str::<Value>(&text) {
                                    let msg_type = v.get("type").and_then(Value::as_str).unwrap_or_default();
                                    if msg_type == "Turn" {
                                        let transcript = v
                                            .get("transcript")
                                            .and_then(Value::as_str)
                                            .unwrap_or_default()
                                            .to_string();
                                        let end_of_turn = v
                                            .get("end_of_turn")
                                            .and_then(Value::as_bool)
                                            .unwrap_or(false);
                                        let formatted = v
                                            .get("turn_is_formatted")
                                            .and_then(Value::as_bool)
                                            .unwrap_or(false);
                                        listener.on_transcript(transcript, end_of_turn, formatted);
                                    } else if msg_type == "Termination" {
                                        break;
                                    } else if let Some(err) = v.get("error").and_then(Value::as_str) {
                                        listener.on_error(err.to_string());
                                    }
                                }
                            }
                            Some(Ok(Message::Close(_))) | None => break,
                            Some(Ok(_)) => {}
                            Some(Err(err)) => {
                                listener.on_error(err.to_string());
                                break;
                            }
                        }
                    }
                }
            }
            listener.on_closed();
        });

        Ok(Arc::new(ClientTranscriptionHandle { tx, cancel }))
    }
}

impl OrchMobileClient {
    async fn send_authed<Q: Serialize + ?Sized, B: Serialize + ?Sized>(
        &self,
        method: Method,
        path: &str,
        query: &Q,
        body: Option<&B>,
    ) -> Result<reqwest::Response, ClientError> {
        let base = self.base_url.read().await.clone();
        let url = format!("{base}{path}");
        let token = fetch_token(&self.token_provider, false).await;
        let first = self
            .build_and_send(&method, &url, query, body, token.as_deref())
            .await?;
        if first.status().as_u16() == 401
            && let Some(refreshed) = fetch_token(&self.token_provider, true).await
            && Some(refreshed.as_str()) != token.as_deref()
        {
            return self
                .build_and_send(&method, &url, query, body, Some(refreshed.as_str()))
                .await;
        }
        Ok(first)
    }

    async fn build_and_send<Q: Serialize + ?Sized, B: Serialize + ?Sized>(
        &self,
        method: &Method,
        url: &str,
        query: &Q,
        body: Option<&B>,
        token: Option<&str>,
    ) -> Result<reqwest::Response, ClientError> {
        let mut req = self.http.request(method.clone(), url).query(query);
        if let Some(t) = token {
            req = req.bearer_auth(t);
        }
        if let Some(payload) = body {
            req = req.json(payload);
        }
        req.send()
            .await
            .map_err(|e| ClientError::network(format!("Request failed: {e}")))
    }

    async fn request_json<Q: Serialize + ?Sized, B: Serialize + ?Sized, R: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        query: &Q,
        body: Option<&B>,
    ) -> Result<R, ClientError> {
        let resp = self.send_authed(method, path, query, body).await?;
        if !resp.status().is_success() {
            return Err(parse_http_error(resp).await);
        }
        resp.json::<R>()
            .await
            .map_err(|e| ClientError::serialization(format!("Invalid server response: {e}")))
    }

    async fn request_empty<Q: Serialize + ?Sized, B: Serialize + ?Sized>(
        &self,
        method: Method,
        path: &str,
        query: &Q,
        body: Option<&B>,
    ) -> Result<(), ClientError> {
        let resp = self.send_authed(method, path, query, body).await?;
        if !resp.status().is_success() {
            return Err(parse_http_error(resp).await);
        }
        Ok(())
    }
}

async fn fetch_token(provider: &Arc<dyn AuthTokenProvider>, force: bool) -> Option<String> {
    let provider = Arc::clone(provider);
    tokio::task::spawn_blocking(move || provider.bearer_token(force))
        .await
        .ok()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

async fn sleep_backoff(cancel: &CancellationToken, attempt: u32) -> bool {
    let secs = (1_u64 << attempt.min(5)).min(30);
    tokio::select! {
        () = cancel.cancelled() => false,
        () = tokio::time::sleep(Duration::from_secs(secs)) => true,
    }
}

async fn parse_http_error(resp: reqwest::Response) -> ClientError {
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if let Ok(value) = serde_json::from_str::<Value>(&text) {
        let code = value
            .get("code")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        if let Some(msg) = value.get("error").and_then(Value::as_str) {
            return ClientError::api(status.as_u16(), code, msg);
        }
    }
    let fallback = if text.trim().is_empty() {
        format!("Request failed ({status})")
    } else {
        text.trim().to_string()
    };
    ClientError::api(status.as_u16(), None, fallback)
}

fn url_encode_segment(segment: &str) -> String {
    url::form_urlencoded::byte_serialize(segment.as_bytes()).collect()
}
