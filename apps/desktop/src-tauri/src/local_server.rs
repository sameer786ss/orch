use std::io::{Read as _, Write as _};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use axum::Router;
use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::request::Parts;
use axum::response::Response;
use axum::routing::{delete, get, post};
use axum::{Json, serve};
use dashmap::DashMap;
use futures_util::{SinkExt, StreamExt};
use orch_exec::{
    ExecBackend, LocalExecDriver, LocalExecRegistry, WatcherGuard, WorkspaceWatcherHub,
    init_local_git_repo,
};
use orch_harness::{
    HarnessGatewayClient, HarnessRuntimeHooks, LlmEndpointConfig, OrchHarness, UserEventHub,
};
use orch_http::{OrchHttpHost, create_orch_http_router};
use orch_protocol::{
    AuthUserDto, BudgetStatusDto, ComposioConnectRequestDto, ComposioConnectResponseDto,
    ComposioExecuteResponseDto, ComposioMetaToolsResponseDto, ComposioToolkitsResponseDto,
    DEFAULT_WORKSPACE_LABEL, InteractionDto, LOCAL_DEFAULT_WORKSPACE, OkResponseDto, OrchError,
    OrchResult, RegisterWorkspaceRequestDto, RunInfoDto, RunStatus, TERMINAL_MAX_COLS,
    TERMINAL_MAX_ROWS, TERMINAL_MIN_COLS, TERMINAL_MIN_ROWS, TerminalClientFrameDto,
    TerminalServerFrameDto, ThreadStatusDto, TranscribeTokenResponseDto, UserEventDto,
    WebSearchArgsDto, WebSearchResponseDto, WorkspaceRefDto, error_codes, is_billed_model,
};
use orch_storage::{SqliteStorage, StorageBackend, StoredThreadRecord};
use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use url::Url;

use crate::auth::DesktopAuthVault;

pub type LocalNotifyInteractionFn =
    Arc<dyn Fn(&StoredThreadRecord, &InteractionDto) + Send + Sync>;
pub type LocalDismissInteractionFn = Arc<dyn Fn(&str) + Send + Sync>;
pub type LocalNotifyRunFn = Arc<dyn Fn(&StoredThreadRecord, &RunInfoDto) + Send + Sync>;

#[derive(Clone)]
pub struct LocalServerCore {
    #[allow(dead_code)]
    pub storage: SqliteStorage,
    pub events: Arc<UserEventHub>,
    pub vault: Arc<DesktopAuthVault>,
    pub http: reqwest::Client,
    pub exec_registry: Arc<LocalExecRegistry>,
    pub drivers: Arc<DashMap<String, LocalExecDriver>>,
    pub watchers: WorkspaceWatcherHub,
    pub default_workspace_dir: PathBuf,
    pub draining: Arc<AtomicBool>,
    pub on_notify_interaction: LocalNotifyInteractionFn,
    pub on_dismiss_interaction: LocalDismissInteractionFn,
    pub on_notify_run: LocalNotifyRunFn,
}

impl LocalServerCore {
    async fn require_fresh_token(&self) -> OrchResult<String> {
        let Some(tok) = self.vault.get_valid_id_token().await else {
            return Err(OrchError::unauthenticated(
                "Please sign in to use cloud models",
            ));
        };
        Ok(tok)
    }

    fn resolve_cwd(&self, workspace_uri: &str) -> OrchResult<PathBuf> {
        let trimmed = workspace_uri.trim();
        if trimmed.is_empty() || trimmed == LOCAL_DEFAULT_WORKSPACE || trimmed == "default" {
            return Ok(self.default_workspace_dir.clone());
        }
        if trimmed.starts_with("file://") {
            let parsed = Url::parse(trimmed)
                .map_err(|_| OrchError::bad_request("Invalid file:// workspace URI"))?;
            return parsed
                .to_file_path()
                .map_err(|()| OrchError::bad_request("Invalid file:// workspace URI"));
        }
        if let Some(rest) = trimmed.strip_prefix("local://") {
            return Ok(PathBuf::from(rest));
        }
        Ok(PathBuf::from(trimmed))
    }

    fn resolve_driver_sync(&self, user_id: &str, workspace_uri: &str) -> OrchResult<LocalExecDriver> {
        let key = format!("{user_id}::{workspace_uri}");
        if let Some(existing) = self.drivers.get(&key) {
            return Ok(existing.value().clone());
        }
        let root_dir = self.resolve_cwd(workspace_uri)?;
        let events = Arc::clone(&self.events);
        let uid = user_id.to_string();
        let uri = workspace_uri.to_string();
        let on_written = Arc::new(move |rel_path: &str| {
            let uri_ev = uri.clone();
            let path_ev = rel_path.to_string();
            events.publish_user(&uid, |seq| UserEventDto::WorkspaceFilesChanged {
                seq,
                workspace_uri: uri_ev,
                paths: vec![path_ev],
            });
        });

        let driver = LocalExecDriver::new(
            root_dir,
            workspace_uri,
            Arc::clone(&self.exec_registry),
            Some(on_written),
        )?;
        self.drivers.insert(key, driver.clone());
        Ok(driver)
    }

    async fn cloud_get<T: for<'de> serde::Deserialize<'de>>(&self, path: &str) -> OrchResult<T> {
        let token = self.require_fresh_token().await?;
        let url = format!("{}{path}", self.vault.cloud_api_url());
        let resp = self
            .http
            .get(&url)
            .bearer_auth(&token)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Cloud request failed: {e}")))?;
        parse_cloud_response(resp).await
    }

    async fn cloud_post<B: serde::Serialize, T: for<'de> serde::Deserialize<'de>>(
        &self,
        path: &str,
        body: Option<&B>,
    ) -> OrchResult<T> {
        let token = self.require_fresh_token().await?;
        let url = format!("{}{path}", self.vault.cloud_api_url());
        let mut req = self.http.post(&url).bearer_auth(&token);
        if let Some(b) = body {
            req = req.json(b);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Cloud request failed: {e}")))?;
        parse_cloud_response(resp).await
    }

    async fn cloud_delete<T: for<'de> serde::Deserialize<'de>>(&self, path: &str) -> OrchResult<T> {
        let token = self.require_fresh_token().await?;
        let url = format!("{}{path}", self.vault.cloud_api_url());
        let resp = self
            .http
            .delete(&url)
            .bearer_auth(&token)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("Cloud request failed: {e}")))?;
        parse_cloud_response(resp).await
    }
}

async fn parse_cloud_response<T: for<'de> serde::Deserialize<'de>>(
    resp: reqwest::Response,
) -> OrchResult<T> {
    let status = resp.status();
    if status.is_success() {
        return resp
            .json::<T>()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid cloud JSON response: {e}")));
    }
    let err_val: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    let msg = err_val
        .get("error")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format!("HTTP {status}"));
    match status.as_u16() {
        400 => Err(OrchError::bad_request(msg)),
        401 => Err(OrchError::unauthenticated(msg)),
        403 => Err(OrchError::forbidden(msg, error_codes::BAD_REQUEST)),
        404 => Err(OrchError::not_found(msg)),
        409 => Err(OrchError::conflict(msg)),
        429 => Err(OrchError::rate_limited(msg, error_codes::BUDGET_EXCEEDED)),
        503 => Err(OrchError::unavailable(msg)),
        _ => Err(OrchError::upstream(msg)),
    }
}

#[derive(Clone)]
pub struct LocalGatewayProxy {
    core: LocalServerCore,
}

impl HarnessGatewayClient for LocalGatewayProxy {
    async fn web_search(&self, args: WebSearchArgsDto) -> OrchResult<WebSearchResponseDto> {
        self.core
            .cloud_post("/v1/gateway/web-search", Some(&args))
            .await
    }

    async fn get_composio_meta_tools(
        &self,
        _user_id: &str,
    ) -> OrchResult<ComposioMetaToolsResponseDto> {
        self.core
            .cloud_post::<Value, _>("/v1/gateway/composio/meta-tools", None)
            .await
    }

    async fn execute_composio_meta_tool(
        &self,
        _user_id: &str,
        session_id: &str,
        tool_name: &str,
        arguments: Map<String, Value>,
    ) -> OrchResult<ComposioExecuteResponseDto> {
        let body = json!({
            "sessionId": session_id,
            "toolName": tool_name,
            "arguments": arguments
        });
        self.core
            .cloud_post("/v1/gateway/composio/meta-execute", Some(&body))
            .await
    }

    async fn list_connected_toolkits(&self, _user_id: &str) -> OrchResult<Vec<String>> {
        let res: ComposioToolkitsResponseDto = self
            .core
            .cloud_get("/v1/gateway/composio/toolkits")
            .await?;
        Ok(res
            .toolkits
            .into_iter()
            .filter(|t| t.connected)
            .map(|t| t.name)
            .collect())
    }
}

pub struct LocalHarnessHooks {
    core: LocalServerCore,
}

impl HarnessRuntimeHooks for LocalHarnessHooks {
    async fn resolve_execution_driver(
        &self,
        user_id: &str,
        workspace_uri: &str,
    ) -> OrchResult<ExecBackend> {
        Ok(ExecBackend::Local(
            self.core.resolve_driver_sync(user_id, workspace_uri)?,
        ))
    }

    async fn resolve_main_llm_endpoint(&self) -> OrchResult<LlmEndpointConfig> {
        Ok(LlmEndpointConfig {
            base_url: format!("{}/v1/gateway", self.core.vault.cloud_api_url()),
            api_key: self.core.require_fresh_token().await?,
        })
    }

    async fn resolve_utility_llm_endpoint(&self) -> OrchResult<LlmEndpointConfig> {
        self.resolve_main_llm_endpoint().await
    }

    async fn check_budget_before_run(&self, _user_id: &str) -> OrchResult<()> {
        let status: BudgetStatusDto = self.core.cloud_get("/v1/budget").await?;
        if status.exceeded {
            return Err(OrchError::rate_limited(
                format!(
                    "Monthly free compute credit of ${:.2} reached. Resets on the 1st of next month.",
                    status.limit_usd
                ),
                error_codes::BUDGET_EXCEEDED,
            ));
        }
        Ok(())
    }

    async fn on_turn_usage(
        &self,
        user_id: &str,
        _thread_id: &str,
        _prompt_tokens: i64,
        _completion_tokens: i64,
        model_id: &str,
    ) {
        if !is_billed_model(Some(model_id)) {
            return;
        }
        if let Ok(budget) = self.core.cloud_get::<BudgetStatusDto>("/v1/budget").await {
            self.core.events.publish_user(user_id, |seq| {
                UserEventDto::BudgetUpdated { seq, budget }
            });
        }
    }

    async fn on_interaction_created(
        &self,
        _user_id: &str,
        thread: &StoredThreadRecord,
        interaction: &InteractionDto,
    ) {
        (self.core.on_notify_interaction)(thread, interaction);
    }

    async fn on_interaction_resolved(&self, _user_id: &str, interaction: &InteractionDto) {
        (self.core.on_dismiss_interaction)(interaction.id());
    }

    async fn on_run_finished(
        &self,
        _user_id: &str,
        thread: &StoredThreadRecord,
        run: &RunInfoDto,
    ) {
        if matches!(run.status, RunStatus::Completed | RunStatus::Failed) {
            (self.core.on_notify_run)(thread, run);
        }
    }

    async fn on_status_updated(
        &self,
        _user_id: &str,
        _thread: &StoredThreadRecord,
        _status: Option<&ThreadStatusDto>,
    ) {
    }

    fn on_error(&self, message: &str, context: &str) {
        tracing::error!(area = "desktop-harness", context, error = message);
    }
}

pub struct LocalHttpHost {
    core: LocalServerCore,
}

impl OrchHttpHost for LocalHttpHost {
    fn is_draining(&self) -> bool {
        self.core.draining.load(Ordering::Relaxed)
    }

    async fn authenticate(&self, _parts: &Parts) -> OrchResult<AuthUserDto> {
        self.core
            .vault
            .get_tokens()
            .await
            .map(|t| t.user)
            .ok_or_else(|| OrchError::unauthenticated("Unauthorized"))
    }

    async fn get_budget(&self, _user_id: &str) -> OrchResult<BudgetStatusDto> {
        self.core.cloud_get("/v1/budget").await
    }

    async fn register_workspace(
        &self,
        _user_id: &str,
        body: RegisterWorkspaceRequestDto,
    ) -> OrchResult<WorkspaceRefDto> {
        let workspace_uri = body
            .workspace_uri
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(LOCAL_DEFAULT_WORKSPACE)
            .to_string();
        let resolved = self.core.resolve_cwd(&workspace_uri)?;
        tokio::fs::create_dir_all(&resolved).await.map_err(|e| {
            OrchError::internal(format!("Failed to create workspace directory: {e}"))
        })?;
        if body.init_git == Some(true) && !resolved.join(".git").exists() {
            init_local_git_repo(&resolved).await?;
        }
        let label = if workspace_uri == LOCAL_DEFAULT_WORKSPACE {
            DEFAULT_WORKSPACE_LABEL.to_string()
        } else {
            let trimmed = body.label.trim();
            if !trimmed.is_empty() {
                trimmed.to_string()
            } else {
                resolved
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(DEFAULT_WORKSPACE_LABEL)
                    .to_string()
            }
        };
        Ok(WorkspaceRefDto {
            workspace_uri,
            label,
            repo_url: None,
            last_used_at: orch_storage::now_iso(),
        })
    }

    async fn delete_workspace(
        &self,
        user_id: &str,
        workspace_uri: &str,
        _sandbox_id: Option<&str>,
    ) -> OrchResult<()> {
        self.core
            .drivers
            .remove(&format!("{user_id}::{workspace_uri}"));
        self.core.watchers.remove_workspace(workspace_uri);
        Ok(())
    }

    async fn resolve_driver(
        &self,
        user_id: &str,
        workspace_uri: &str,
    ) -> OrchResult<ExecBackend> {
        Ok(ExecBackend::Local(
            self.core.resolve_driver_sync(user_id, workspace_uri)?,
        ))
    }

    fn on_user_events_subscribe(
        &self,
        user_id: &str,
        workspace_uri: Option<&str>,
    ) -> Option<WatcherGuard> {
        let uri = workspace_uri?;
        let cwd = self.core.resolve_cwd(uri).ok()?;
        Some(self.core.watchers.acquire(user_id, uri, &cwd))
    }
}

fn desktop_gateway_proxy_router(core: LocalServerCore) -> Router {
    Router::new()
        .route(
            "/v1/gateway/transcribe/token",
            post(proxy_transcribe_token),
        )
        .route(
            "/v1/gateway/composio/toolkits",
            get(proxy_composio_toolkits),
        )
        .route(
            "/v1/gateway/composio/connect",
            post(proxy_composio_connect),
        )
        .route(
            "/v1/gateway/composio/connections/{id}",
            delete(proxy_composio_disconnect),
        )
        .with_state(core)
}

async fn proxy_transcribe_token(
    State(core): State<LocalServerCore>,
) -> OrchResult<Json<TranscribeTokenResponseDto>> {
    Ok(Json(
        core.cloud_post::<Value, _>("/v1/gateway/transcribe/token", None)
            .await?,
    ))
}

async fn proxy_composio_toolkits(
    State(core): State<LocalServerCore>,
) -> OrchResult<Json<ComposioToolkitsResponseDto>> {
    Ok(Json(core.cloud_get("/v1/gateway/composio/toolkits").await?))
}

async fn proxy_composio_connect(
    State(core): State<LocalServerCore>,
    Json(body): Json<ComposioConnectRequestDto>,
) -> OrchResult<Json<ComposioConnectResponseDto>> {
    Ok(Json(
        core.cloud_post("/v1/gateway/composio/connect", Some(&body))
            .await?,
    ))
}

async fn proxy_composio_disconnect(
    State(core): State<LocalServerCore>,
    AxumPath(id): AxumPath<String>,
) -> OrchResult<Json<OkResponseDto>> {
    Ok(Json(
        core.cloud_delete(&format!("/v1/gateway/composio/connections/{id}"))
            .await?,
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LocalTerminalQuery {
    #[serde(default)]
    workspace_uri: Option<String>,
    #[serde(default)]
    cols: Option<u16>,
    #[serde(default)]
    rows: Option<u16>,
}

async fn handle_local_terminal_ws(
    State(core): State<LocalServerCore>,
    Query(query): Query<LocalTerminalQuery>,
    ws: WebSocketUpgrade,
) -> OrchResult<Response> {
    let uri = query
        .workspace_uri
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(LOCAL_DEFAULT_WORKSPACE);
    let cwd = core.resolve_cwd(uri)?;
    tokio::fs::create_dir_all(&cwd).await.map_err(|e| {
        OrchError::internal(format!("Failed to create terminal workspace dir: {e}"))
    })?;
    let cols = query
        .cols
        .unwrap_or(80)
        .clamp(TERMINAL_MIN_COLS, TERMINAL_MAX_COLS);
    let rows = query
        .rows
        .unwrap_or(24)
        .clamp(TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS);

    Ok(ws.on_upgrade(move |socket| serve_local_pty(socket, cwd, cols, rows)))
}

async fn serve_local_pty(socket: WebSocket, cwd: PathBuf, cols: u16, rows: u16) {
    let pty_system = native_pty_system();
    let pair = match pty_system.openpty(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }) {
        Ok(p) => p,
        Err(err) => {
            let (mut tx, _) = socket.split();
            if let Ok(frame) = serde_json::to_string(&TerminalServerFrameDto::Error {
                message: format!("Failed to open local PTY: {err}"),
            }) {
                let _ = tx.send(Message::Text(frame.into())).await;
            }
            return;
        }
    };

    let shell = if cfg!(windows) {
        "powershell.exe".to_string()
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| {
            if cfg!(target_os = "macos") {
                "/bin/zsh".to_string()
            } else {
                "/bin/bash".to_string()
            }
        })
    };
    let mut cmd = CommandBuilder::new(&shell);
    if cfg!(windows) {
        cmd.arg("-NoLogo");
    } else {
        cmd.arg("-l");
    }
    cmd.cwd(&cwd);
    cmd.env("TERM", "xterm-256color");

    let mut child = match pair.slave.spawn_command(cmd) {
        Ok(c) => c,
        Err(err) => {
            let (mut tx, _) = socket.split();
            if let Ok(frame) = serde_json::to_string(&TerminalServerFrameDto::Error {
                message: format!("Failed to spawn shell: {err}"),
            }) {
                let _ = tx.send(Message::Text(frame.into())).await;
            }
            return;
        }
    };
    drop(pair.slave);

    let Ok(mut reader) = pair.master.try_clone_reader() else {
        return;
    };
    let Ok(mut writer) = pair.master.take_writer() else {
        return;
    };

    let (out_tx, mut out_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(128);
    tokio::task::spawn_blocking(move || {
        let mut buf = [0u8; 4096];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            if out_tx.blocking_send(buf[..n].to_vec()).is_err() {
                break;
            }
        }
    });

    let (exit_tx, mut exit_rx) = tokio::sync::oneshot::channel::<i32>();
    tokio::task::spawn_blocking(move || {
        let code = child
            .wait()
            .map(|st| i32::try_from(st.exit_code()).unwrap_or(0))
            .unwrap_or(0);
        let _ = exit_tx.send(code);
    });

    let (mut ws_tx, mut ws_rx) = socket.split();
    let master = Arc::new(std::sync::Mutex::new(pair.master));

    loop {
        tokio::select! {
            chunk_opt = out_rx.recv() => {
                match chunk_opt {
                    Some(chunk) => {
                        if ws_tx.send(Message::Binary(Bytes::from(chunk))).await.is_err() {
                            break;
                        }
                    }
                    None => break,
                }
            }
            exit_res = &mut exit_rx => {
                let code = exit_res.unwrap_or(0);
                if let Ok(frame) = serde_json::to_string(&TerminalServerFrameDto::Exit { code }) {
                    let _ = ws_tx.send(Message::Text(frame.into())).await;
                }
                let _ = ws_tx.close().await;
                break;
            }
            msg_opt = ws_rx.next() => {
                match msg_opt {
                    Some(Ok(Message::Binary(bin))) => {
                        if writer.write_all(&bin).is_err() || writer.flush().is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Text(txt))) => {
                        if let Ok(TerminalClientFrameDto::Resize { cols, rows }) = serde_json::from_str(&txt) {
                            let c = cols.clamp(TERMINAL_MIN_COLS, TERMINAL_MAX_COLS);
                            let r = rows.clamp(TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS);
                            if let Ok(m) = master.lock() {
                                let _ = m.resize(PtySize { rows: r, cols: c, pixel_width: 0, pixel_height: 0 });
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }
}

pub struct StartedLocalServer {
    pub base_url: String,
    #[allow(dead_code)]
    pub harness: Arc<OrchHarness<LocalHarnessHooks, LocalGatewayProxy>>,
    pub exec_registry: Arc<LocalExecRegistry>,
    pub draining: Arc<AtomicBool>,
}

pub async fn start_local_server(
    db_path: &Path,
    default_workspace_dir: PathBuf,
    vault: Arc<DesktopAuthVault>,
    on_notify_interaction: LocalNotifyInteractionFn,
    on_dismiss_interaction: LocalDismissInteractionFn,
    on_notify_run: LocalNotifyRunFn,
) -> OrchResult<StartedLocalServer> {
    if let Some(parent) = db_path.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|e| {
            OrchError::internal(format!("Failed to create user data dir: {e}"))
        })?;
    }
    tokio::fs::create_dir_all(&default_workspace_dir)
        .await
        .map_err(|e| {
            OrchError::internal(format!("Failed to create default workspace dir: {e}"))
        })?;

    let storage = SqliteStorage::connect_file(db_path).await?;
    storage.init().await?;

    let events = Arc::new(UserEventHub::new());
    let events_watcher = Arc::clone(&events);
    let watchers = WorkspaceWatcherHub::new(Arc::new(move |uid, uri, paths| {
        let u = uri.to_string();
        events_watcher.publish_user(uid, |seq| UserEventDto::WorkspaceFilesChanged {
            seq,
            workspace_uri: u,
            paths,
        });
    }));

    let exec_registry = Arc::new(LocalExecRegistry::new());
    let http = reqwest::Client::builder()
        .pool_max_idle_per_host(16)
        .build()
        .map_err(|e| OrchError::internal(format!("Failed to build local HTTP client: {e}")))?;

    let draining = Arc::new(AtomicBool::new(false));
    let core = LocalServerCore {
        storage: storage.clone(),
        events: Arc::clone(&events),
        vault,
        http,
        exec_registry: Arc::clone(&exec_registry),
        drivers: Arc::new(DashMap::new()),
        watchers,
        default_workspace_dir,
        draining: Arc::clone(&draining),
        on_notify_interaction,
        on_dismiss_interaction,
        on_notify_run,
    };

    let harness = Arc::new(OrchHarness::new(
        StorageBackend::Sqlite(storage),
        events,
        LOCAL_DEFAULT_WORKSPACE,
        LocalHarnessHooks { core: core.clone() },
        LocalGatewayProxy { core: core.clone() },
    )?);
    harness.reconcile_stale_state().await?;

    let host = Arc::new(LocalHttpHost { core: core.clone() });
    let app = create_orch_http_router(
        Arc::clone(&harness),
        host,
        &[],
        None,
        Some(desktop_gateway_proxy_router(core.clone())),
    )
    .route(
        "/v1/terminal/ws",
        get(handle_local_terminal_ws).with_state(core),
    );

    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .map_err(|e| OrchError::internal(format!("Failed to bind local loopback server: {e}")))?;
    let port = listener
        .local_addr()
        .map_err(|e| OrchError::internal(format!("Failed to inspect local server addr: {e}")))?
        .port();

    tokio::spawn(async move {
        let _ = serve(listener, app).await;
    });

    Ok(StartedLocalServer {
        base_url: format!("http://127.0.0.1:{port}"),
        harness,
        exec_registry,
        draining,
    })
}
