use std::future::IntoFuture;
use std::io::{Read as _, Write as _};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::header;
use axum::http::request::Parts;
use axum::response::Response;
use axum::routing::{delete, get, post};
use axum::{Extension, Json, Router};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use dashmap::DashMap;
use futures_util::stream::SplitSink;
use futures_util::{SinkExt, StreamExt};
use orch_exec::{
    ExecBackend, FileWrittenCallback, LocalExecDriver, LocalExecRegistry, WatcherGuard, WorkspaceWatcherHub,
    init_local_git_repo, user_shell,
};
use orch_harness::{
    HarnessGatewayClient, HarnessRuntimeHooks, LlmEndpointConfig, OrchHarness, TurnUsage, UserEventHub,
};
use orch_http::{OrchHttpHost, create_orch_http_router};
use orch_protocol::{
    ApiErrorDto, AuthUserDto, BudgetStatusDto, ComposioConnectRequestDto, ComposioConnectResponseDto,
    ComposioExecuteResponseDto, ComposioMetaExecuteRequestDto, ComposioMetaToolsResponseDto,
    ComposioToolkitsResponseDto, DESKTOP_WEBVIEW_ORIGINS, InteractionDto, InteractionKind, LOCAL_DEFAULT_WORKSPACE,
    OkResponseDto, OrchError, OrchResult, RegisterWorkspaceRequestDto, RunInfoDto, RunStatus, TERMINAL_MAX_COLS,
    TERMINAL_MAX_ROWS, TERMINAL_MIN_COLS, TERMINAL_MIN_ROWS, TerminalClientFrameDto, TerminalServerFrameDto,
    TranscribeTokenResponseDto, UserEventPayload, WebSearchArgsDto, WebSearchResponseDto,
};
use orch_storage::{Storage, StoredThreadRecord, UpsertWorkspaceInput, is_default_workspace};
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use subtle::ConstantTimeEq;
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use crate::auth::DesktopAuthVault;

/// Shows a desktop notification with a title and body.
pub type NotifyFn = Arc<dyn Fn(String, String) + Send + Sync>;

const CLOUD_REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const RUN_DRAIN_TIMEOUT: Duration = Duration::from_secs(5);
const NOTIFICATION_BODY_CHARS: usize = 240;
const TERMINAL_PATH: &str = "/v1/terminal/ws";
/// Vite dev server origin, allowed only in debug builds.
#[cfg(debug_assertions)]
const DEV_SERVER_ORIGIN: &str = "http://localhost:1420";

type LocalHarness = OrchHarness<LocalHooks, LocalGateway>;

#[derive(Clone)]
struct LocalCore {
    events: Arc<UserEventHub>,
    vault: Arc<DesktopAuthVault>,
    http: reqwest::Client,
    exec_registry: Arc<LocalExecRegistry>,
    drivers: Arc<DashMap<String, LocalExecDriver>>,
    watchers: WorkspaceWatcherHub,
    default_workspace_dir: PathBuf,
    notify: NotifyFn,
    shutdown: CancellationToken,
}

impl LocalCore {
    /// Local workspaces are the default directory or an absolute folder path.
    fn resolve_cwd(&self, workspace_uri: &str) -> OrchResult<PathBuf> {
        if workspace_uri == LOCAL_DEFAULT_WORKSPACE {
            return Ok(self.default_workspace_dir.clone());
        }
        let path = PathBuf::from(workspace_uri);
        if !path.is_absolute() {
            return Err(OrchError::bad_request(format!(
                "Local workspaces must be absolute folder paths: {workspace_uri}"
            )));
        }
        Ok(path)
    }

    fn driver(&self, user_id: &str, workspace_uri: &str) -> OrchResult<LocalExecDriver> {
        let key = format!("{user_id}::{workspace_uri}");
        if let Some(existing) = self.drivers.get(&key) {
            return Ok(existing.value().clone());
        }
        let root = self.resolve_cwd(workspace_uri)?;
        let events = Arc::clone(&self.events);
        let (uid, uri) = (user_id.to_string(), workspace_uri.to_string());
        let on_written: FileWrittenCallback = Arc::new(move |path: &str| {
            events.publish(
                &uid,
                UserEventPayload::WorkspaceFilesChanged {
                    workspace_uri: uri.clone(),
                    paths: vec![path.to_string()],
                    full_rescan: false,
                },
            );
        });
        let driver = LocalExecDriver::new(&root, workspace_uri, Arc::clone(&self.exec_registry), on_written)?;
        self.drivers.insert(key, driver.clone());
        Ok(driver)
    }

    async fn id_token(&self) -> OrchResult<String> {
        self.vault
            .get_valid_id_token()
            .await
            .ok_or_else(|| OrchError::unauthenticated("Please sign in to use cloud models"))
    }

    async fn send<T: DeserializeOwned>(&self, request: reqwest::RequestBuilder) -> OrchResult<T> {
        let resp = request
            .bearer_auth(self.id_token().await?)
            .timeout(CLOUD_REQUEST_TIMEOUT)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Cloud request failed: {e}")))?;
        let status = resp.status();
        if status.is_success() {
            return resp
                .json()
                .await
                .map_err(|e| OrchError::upstream(format!("Invalid cloud response: {e}")));
        }
        let err: ApiErrorDto = resp
            .json()
            .await
            .map_err(|_| OrchError::upstream(format!("Cloud request failed with HTTP {status}")))?;
        Err(OrchError::from_remote(status.as_u16(), &err.code, err.error))
    }

    fn cloud_url(&self, path: &str) -> String {
        format!("{}{path}", self.vault.cloud_api_url())
    }

    async fn cloud_get<T: DeserializeOwned>(&self, path: &str) -> OrchResult<T> {
        self.send(self.http.get(self.cloud_url(path))).await
    }

    async fn cloud_post<T: DeserializeOwned, B: Serialize + ?Sized>(&self, path: &str, body: &B) -> OrchResult<T> {
        self.send(self.http.post(self.cloud_url(path)).json(body)).await
    }

    async fn cloud_delete<T: DeserializeOwned>(&self, path: &str) -> OrchResult<T> {
        self.send(self.http.delete(self.cloud_url(path))).await
    }
}

/// Gateway tools are served by the cloud on the user's behalf.
struct LocalGateway {
    core: LocalCore,
}

impl HarnessGatewayClient for LocalGateway {
    async fn web_search(&self, args: WebSearchArgsDto) -> OrchResult<WebSearchResponseDto> {
        self.core.cloud_post("/v1/gateway/web-search", &args).await
    }

    async fn get_composio_meta_tools(&self, _user_id: &str) -> OrchResult<ComposioMetaToolsResponseDto> {
        self.core.cloud_post("/v1/gateway/composio/meta-tools", &json!({})).await
    }

    async fn execute_composio_meta_tool(
        &self,
        _user_id: &str,
        session_id: &str,
        tool_name: &str,
        arguments: Map<String, Value>,
    ) -> OrchResult<ComposioExecuteResponseDto> {
        let body = ComposioMetaExecuteRequestDto {
            session_id: session_id.to_string(),
            tool_name: tool_name.to_string(),
            arguments,
        };
        self.core.cloud_post("/v1/gateway/composio/meta-execute", &body).await
    }
}

struct LocalHooks {
    core: LocalCore,
}

fn truncate_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

impl HarnessRuntimeHooks for LocalHooks {
    async fn resolve_execution_driver(&self, user_id: &str, workspace_uri: &str) -> OrchResult<ExecBackend> {
        Ok(ExecBackend::Local(self.core.driver(user_id, workspace_uri)?))
    }

    /// Model calls go through the cloud gateway, which bills them.
    async fn resolve_main_llm_endpoint(&self) -> OrchResult<LlmEndpointConfig> {
        Ok(LlmEndpointConfig {
            base_url: self.core.cloud_url("/v1/gateway"),
            api_key: self.core.id_token().await?,
        })
    }

    async fn resolve_utility_llm_endpoint(&self) -> OrchResult<LlmEndpointConfig> {
        self.resolve_main_llm_endpoint().await
    }

    async fn check_budget(&self, _user_id: &str) -> OrchResult<()> {
        self.core
            .cloud_get::<BudgetStatusDto>("/v1/budget")
            .await?
            .ensure_available()
    }

    /// The cloud already billed the call; mirror the inline budget or refresh on disconnect.
    async fn on_turn_usage(&self, user_id: &str, usage: TurnUsage<'_>) {
        if let Some(budget) = usage.budget {
            self.core
                .events
                .publish(user_id, UserEventPayload::BudgetUpdated { budget });
            return;
        }
        let core = self.core.clone();
        let uid = user_id.to_string();
        tokio::spawn(async move {
            match core.cloud_get::<BudgetStatusDto>("/v1/budget").await {
                Ok(budget) => {
                    core.events.publish(&uid, UserEventPayload::BudgetUpdated { budget });
                }
                Err(err) => tracing::warn!(error = %err, "failed to refresh budget"),
            }
        });
    }

    fn on_interaction_created(&self, _user_id: &str, thread: &StoredThreadRecord, interaction: &InteractionDto) {
        let (title, body) = match &interaction.kind {
            InteractionKind::Approval { command, .. } => (
                format!("Orch · Approve command ({})", thread.workspace_label),
                truncate_chars(command, NOTIFICATION_BODY_CHARS),
            ),
            InteractionKind::Question { question, .. } => (
                format!("Orch · Question ({})", thread.workspace_label),
                truncate_chars(question, NOTIFICATION_BODY_CHARS),
            ),
        };
        (self.core.notify)(title, body);
    }

    fn on_run_finished(&self, _user_id: &str, thread: &StoredThreadRecord, run: &RunInfoDto) {
        let (title, body) = match run.status {
            RunStatus::Completed => (
                format!("Orch · {}", thread.title),
                "Finished working on your request.".to_string(),
            ),
            RunStatus::Failed => (
                format!("Orch · Run failed ({})", thread.workspace_label),
                truncate_chars(
                    run.error_message.as_deref().unwrap_or("The agent run failed."),
                    NOTIFICATION_BODY_CHARS,
                ),
            ),
            _ => return,
        };
        (self.core.notify)(title, body);
    }

    fn on_error(&self, message: &str, context: &str) {
        tracing::error!(area = "harness", context, error = message, "harness error");
    }
}

struct LocalHost {
    harness: Arc<LocalHarness>,
    core: LocalCore,
    /// Per-launch secret that every request to the loopback API must present.
    token: String,
}

impl LocalHost {
    /// Bearer header, or the `token` query parameter on the terminal WebSocket
    /// (browsers cannot set headers on WebSocket handshakes).
    fn presented_token<'a>(parts: &'a Parts) -> Option<std::borrow::Cow<'a, str>> {
        if let Some(value) = parts.headers.get(header::AUTHORIZATION) {
            let raw = value.to_str().ok()?.trim();
            let (scheme, token) = raw.split_once(' ')?;
            return scheme
                .eq_ignore_ascii_case("bearer")
                .then(|| std::borrow::Cow::Borrowed(token.trim()));
        }
        if parts.uri.path() != TERMINAL_PATH {
            return None;
        }
        url::form_urlencoded::parse(parts.uri.query()?.as_bytes())
            .find(|(name, _)| name == "token")
            .map(|(_, value)| value)
    }
}

impl OrchHttpHost for LocalHost {
    type Hooks = LocalHooks;
    type Gateway = LocalGateway;

    fn harness(&self) -> &Arc<LocalHarness> {
        &self.harness
    }

    fn shutdown(&self) -> &CancellationToken {
        &self.core.shutdown
    }

    async fn authenticate(&self, parts: &Parts) -> OrchResult<AuthUserDto> {
        let valid = Self::presented_token(parts)
            .is_some_and(|token| bool::from(token.as_bytes().ct_eq(self.token.as_bytes())));
        if !valid {
            return Err(OrchError::unauthenticated("Missing or invalid local API token"));
        }
        self.core
            .vault
            .get_tokens()
            .await
            .map(|t| t.user)
            .ok_or_else(|| OrchError::unauthenticated("Please sign in to Orch"))
    }

    async fn get_budget(&self, _user_id: &str) -> OrchResult<BudgetStatusDto> {
        self.core.cloud_get("/v1/budget").await
    }

    async fn register_workspace(
        &self,
        user_id: &str,
        body: &RegisterWorkspaceRequestDto,
    ) -> OrchResult<UpsertWorkspaceInput> {
        let workspace_uri = body
            .workspace_uri
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(LOCAL_DEFAULT_WORKSPACE)
            .to_string();
        if body.repo_url.is_some() {
            return Err(OrchError::bad_request("Repository cloning is only available for cloud workspaces"));
        }
        let dir = self.core.resolve_cwd(&workspace_uri)?;
        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(|e| OrchError::bad_request(format!("Cannot create workspace folder {}: {e}", dir.display())))?;
        if body.init_git && !tokio::fs::try_exists(dir.join(".git")).await.unwrap_or(false) {
            init_local_git_repo(&dir).await?;
        }
        Ok(UpsertWorkspaceInput {
            user_id: user_id.to_string(),
            label: (!is_default_workspace(&workspace_uri)).then(|| body.label.trim().to_string()),
            workspace_uri,
            repo_url: None,
        })
    }

    async fn delete_workspace(&self, user_id: &str, workspace_uri: &str, _sandbox_id: Option<&str>) -> OrchResult<()> {
        self.core.drivers.remove(&format!("{user_id}::{workspace_uri}"));
        self.core.watchers.remove_workspace(workspace_uri);
        Ok(())
    }

    fn watch_workspace(&self, user_id: &str, workspace_uri: &str) -> OrchResult<Option<WatcherGuard>> {
        let dir = self.core.resolve_cwd(workspace_uri)?;
        self.core.watchers.acquire(user_id, workspace_uri, &dir).map(Some)
    }

    fn report_error(&self, err: &OrchError, context: &str) {
        tracing::error!(area = "http", context, code = err.code(), error = %err, "request failed");
    }
}

/// Cloud gateway endpoints the desktop UI calls through the loopback server.
fn gateway_proxy_router(core: LocalCore) -> Router {
    Router::new()
        .route("/v1/gateway/transcribe/token", post(proxy_transcribe_token))
        .route("/v1/gateway/composio/toolkits", get(proxy_composio_toolkits))
        .route("/v1/gateway/composio/connect", post(proxy_composio_connect))
        .route("/v1/gateway/composio/connections/{id}", delete(proxy_composio_disconnect))
        .with_state(core)
}

async fn proxy_transcribe_token(State(core): State<LocalCore>) -> OrchResult<Json<TranscribeTokenResponseDto>> {
    Ok(Json(core.cloud_post("/v1/gateway/transcribe/token", &json!({})).await?))
}

async fn proxy_composio_toolkits(State(core): State<LocalCore>) -> OrchResult<Json<ComposioToolkitsResponseDto>> {
    Ok(Json(core.cloud_get("/v1/gateway/composio/toolkits").await?))
}

async fn proxy_composio_connect(
    State(core): State<LocalCore>,
    Json(body): Json<ComposioConnectRequestDto>,
) -> OrchResult<Json<ComposioConnectResponseDto>> {
    Ok(Json(core.cloud_post("/v1/gateway/composio/connect", &body).await?))
}

async fn proxy_composio_disconnect(
    State(core): State<LocalCore>,
    AxumPath(id): AxumPath<String>,
) -> OrchResult<Json<OkResponseDto>> {
    let id: String = url::form_urlencoded::byte_serialize(id.as_bytes()).collect();
    Ok(Json(core.cloud_delete(&format!("/v1/gateway/composio/connections/{id}")).await?))
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct TerminalQuery {
    #[serde(default)]
    workspace_uri: Option<String>,
    #[serde(default)]
    cols: Option<u16>,
    #[serde(default)]
    rows: Option<u16>,
}

/// Interactive shell in a local workspace folder. Runs behind the API guard.
async fn terminal_ws(
    State(host): State<Arc<LocalHost>>,
    Extension(user): Extension<AuthUserDto>,
    Query(query): Query<TerminalQuery>,
    ws: WebSocketUpgrade,
) -> OrchResult<Response> {
    let workspace_uri = query
        .workspace_uri
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(LOCAL_DEFAULT_WORKSPACE);
    if !is_default_workspace(workspace_uri)
        && host
            .harness
            .storage
            .get_workspace(&user.id, workspace_uri)
            .await?
            .is_none()
    {
        return Err(OrchError::not_found(format!("Workspace not found: {workspace_uri}")));
    }
    let cwd = host.core.driver(&user.id, workspace_uri)?.cwd().to_path_buf();
    let cols = query.cols.unwrap_or(80).clamp(TERMINAL_MIN_COLS, TERMINAL_MAX_COLS);
    let rows = query.rows.unwrap_or(24).clamp(TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS);
    let shutdown = host.core.shutdown.clone();
    Ok(ws.on_upgrade(move |socket| serve_terminal(socket, cwd, cols, rows, shutdown)))
}

struct ShellSession {
    master: Box<dyn MasterPty + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    output_rx: mpsc::Receiver<Vec<u8>>,
    input_tx: mpsc::Sender<Vec<u8>>,
    exit_rx: oneshot::Receiver<i32>,
}

const fn pty_size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

/// Starts the user's shell on a new PTY. Blocking PTY reads, writes and the wait run on their own threads.
fn spawn_shell(cwd: &Path, cols: u16, rows: u16) -> Result<ShellSession, String> {
    let pair = native_pty_system()
        .openpty(pty_size(cols, rows))
        .map_err(|e| format!("Failed to open a terminal: {e}"))?;
    let mut cmd = if cfg!(windows) {
        let mut c = CommandBuilder::new("powershell.exe");
        c.arg("-NoLogo");
        c
    } else {
        let mut c = CommandBuilder::new(user_shell());
        c.arg("-l");
        c
    };
    cmd.cwd(cwd);
    cmd.env("TERM", "xterm-256color");
    let mut child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Failed to start the shell: {e}"))?;
    drop(pair.slave);
    let killer = child.clone_killer();
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("Failed to read the terminal: {e}"))?;
    let mut writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("Failed to write to the terminal: {e}"))?;

    let (output_tx, output_rx) = mpsc::channel::<Vec<u8>>(64);
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 || output_tx.blocking_send(buf[..n].to_vec()).is_err() {
                break;
            }
        }
    });
    let (input_tx, mut input_rx) = mpsc::channel::<Vec<u8>>(64);
    std::thread::spawn(move || {
        while let Some(data) = input_rx.blocking_recv() {
            if writer.write_all(&data).and_then(|()| writer.flush()).is_err() {
                break;
            }
        }
    });
    let (exit_tx, exit_rx) = oneshot::channel();
    std::thread::spawn(move || {
        if let Ok(status) = child.wait() {
            let _ = exit_tx.send(status.exit_code().cast_signed());
        }
    });

    Ok(ShellSession {
        master: pair.master,
        killer,
        output_rx,
        input_tx,
        exit_rx,
    })
}

async fn send_frame(tx: &mut SplitSink<WebSocket, Message>, frame: &TerminalServerFrameDto) {
    if let Ok(text) = serde_json::to_string(frame) {
        let _ = tx.send(Message::Text(text.into())).await;
    }
}

enum TerminalStep {
    Output(Option<Vec<u8>>),
    Exited(Option<i32>),
    Client(Option<Result<Message, axum::Error>>),
    Shutdown,
}

async fn serve_terminal(socket: WebSocket, cwd: PathBuf, cols: u16, rows: u16, shutdown: CancellationToken) {
    let (mut tx, mut rx) = socket.split();
    let mut shell = match spawn_shell(&cwd, cols, rows) {
        Ok(shell) => shell,
        Err(message) => {
            tracing::warn!(error = message, cwd = %cwd.display(), "failed to open local terminal");
            send_frame(&mut tx, &TerminalServerFrameDto::Error { message }).await;
            let _ = tx.close().await;
            return;
        }
    };

    let mut output_open = true;
    let mut exited = false;
    loop {
        let step = tokio::select! {
            () = shutdown.cancelled() => TerminalStep::Shutdown,
            chunk = shell.output_rx.recv(), if output_open => TerminalStep::Output(chunk),
            code = &mut shell.exit_rx => TerminalStep::Exited(code.ok()),
            msg = rx.next() => TerminalStep::Client(msg),
        };
        match step {
            TerminalStep::Output(Some(bytes)) => {
                if tx.send(Message::Binary(Bytes::from(bytes))).await.is_err() {
                    break;
                }
            }
            TerminalStep::Output(None) => output_open = false,
            TerminalStep::Exited(code) => {
                exited = true;
                // Forward output the shell printed right before exiting.
                while let Ok(bytes) = shell.output_rx.try_recv() {
                    if tx.send(Message::Binary(Bytes::from(bytes))).await.is_err() {
                        break;
                    }
                }
                let frame = match code {
                    Some(code) => TerminalServerFrameDto::Exit { code },
                    None => TerminalServerFrameDto::Error {
                        message: "Terminal session ended unexpectedly".to_string(),
                    },
                };
                send_frame(&mut tx, &frame).await;
                break;
            }
            TerminalStep::Client(Some(Ok(Message::Binary(input)))) => {
                if shell.input_tx.send(input.to_vec()).await.is_err() {
                    break;
                }
            }
            TerminalStep::Client(Some(Ok(Message::Text(text)))) => {
                let Ok(TerminalClientFrameDto::Resize { cols, rows }) = serde_json::from_str(&text) else {
                    break;
                };
                let size = pty_size(
                    cols.clamp(TERMINAL_MIN_COLS, TERMINAL_MAX_COLS),
                    rows.clamp(TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS),
                );
                if shell.master.resize(size).is_err() {
                    break;
                }
            }
            TerminalStep::Client(Some(Ok(Message::Ping(_) | Message::Pong(_)))) => {}
            TerminalStep::Client(Some(Ok(Message::Close(_)) | Err(_)) | None) | TerminalStep::Shutdown => break,
        }
    }

    if !exited && let Err(err) = shell.killer.kill() {
        tracing::warn!(error = %err, "failed to kill local terminal shell");
    }
    let _ = tx.close().await;
}

pub struct LocalServer {
    pub base_url: String,
    pub token: String,
    harness: Arc<LocalHarness>,
    exec_registry: Arc<LocalExecRegistry>,
    shutdown: CancellationToken,
}

impl LocalServer {
    /// Ends streams and terminals, lets runs persist their final state, then kills background commands.
    pub async fn stop(&self) {
        self.shutdown.cancel();
        if tokio::time::timeout(RUN_DRAIN_TIMEOUT, self.harness.dispose_all()).await.is_err() {
            tracing::warn!("active runs did not finish before the drain timeout");
        }
        self.exec_registry.kill_all();
    }
}

fn random_token() -> OrchResult<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| OrchError::internal(format!("System randomness unavailable: {e}")))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub async fn start_local_server(
    db_path: &Path,
    default_workspace_dir: PathBuf,
    vault: Arc<DesktopAuthVault>,
    notify: NotifyFn,
) -> OrchResult<LocalServer> {
    if let Some(parent) = db_path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| OrchError::internal(format!("Failed to create the data directory: {e}")))?;
    }
    tokio::fs::create_dir_all(&default_workspace_dir)
        .await
        .map_err(|e| OrchError::internal(format!("Failed to create the default workspace directory: {e}")))?;
    let storage = Storage::open_sqlite(db_path).await?;

    let events = Arc::new(UserEventHub::default());
    let watcher_events = Arc::clone(&events);
    let watchers = WorkspaceWatcherHub::new(Arc::new(move |user_id, workspace_uri, paths, full_rescan| {
        watcher_events.publish(
            user_id,
            UserEventPayload::WorkspaceFilesChanged {
                workspace_uri: workspace_uri.to_string(),
                paths,
                full_rescan,
            },
        );
    }));
    let http = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| OrchError::internal(format!("Failed to build the cloud HTTP client: {e}")))?;
    let exec_registry = Arc::new(LocalExecRegistry::default());
    let shutdown = CancellationToken::new();

    let core = LocalCore {
        events: Arc::clone(&events),
        vault,
        http,
        exec_registry: Arc::clone(&exec_registry),
        drivers: Arc::new(DashMap::new()),
        watchers,
        default_workspace_dir,
        notify,
        shutdown: shutdown.clone(),
    };
    let harness = Arc::new(OrchHarness::new(
        storage,
        events,
        LOCAL_DEFAULT_WORKSPACE,
        LocalHooks { core: core.clone() },
        LocalGateway { core: core.clone() },
    )?);
    harness.reconcile_interrupted_runs().await?;

    let token = random_token()?;
    let host = Arc::new(LocalHost {
        harness: Arc::clone(&harness),
        core: core.clone(),
        token: token.clone(),
    });

    #[cfg_attr(not(debug_assertions), allow(unused_mut))]
    let mut origins: Vec<&str> = DESKTOP_WEBVIEW_ORIGINS.to_vec();
    #[cfg(debug_assertions)]
    origins.push(DEV_SERVER_ORIGIN);

    let terminal = Router::new()
        .route(TERMINAL_PATH, get(terminal_ws))
        .with_state(Arc::clone(&host));
    let app = create_orch_http_router(
        host,
        &origins,
        Router::new(),
        gateway_proxy_router(core).merge(terminal),
    );

    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .map_err(|e| OrchError::internal(format!("Failed to bind the local server: {e}")))?;
    let port = listener
        .local_addr()
        .map_err(|e| OrchError::internal(format!("Failed to read the local server address: {e}")))?
        .port();
    let server = axum::serve(listener, app)
        .with_graceful_shutdown(shutdown.clone().cancelled_owned())
        .into_future();
    tokio::spawn(async move {
        if let Err(err) = server.await {
            tracing::error!(error = %err, "local server stopped");
        }
    });

    Ok(LocalServer {
        base_url: format!("http://127.0.0.1:{port}"),
        token,
        harness,
        exec_registry,
        shutdown,
    })
}
