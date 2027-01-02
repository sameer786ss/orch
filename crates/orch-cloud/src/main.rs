mod config;
mod notify;

use std::collections::HashMap;
use std::future::IntoFuture;
use std::net::SocketAddr;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, header};
use axum::response::Response;
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use futures_util::stream::SplitSink;
use futures_util::{SinkExt, StreamExt};
use orch_exec::{
    CloudE2bManager, E2bExecDriver, E2bSandboxHandle, ExecBackend, FileWrittenCallback, SandboxPin,
};
use orch_gateway::{
    BudgetService, CloudAuthService, CloudGateways, CloudPushService, GatewayModuleState, SESSION_COOKIE_NAME,
    gateway_authed_router, gateway_public_router,
};
use orch_harness::{HarnessRuntimeHooks, LlmEndpointConfig, OrchHarness, TurnUsage, UserEventHub};
use orch_http::{OrchHttpHost, create_orch_http_router, init_tracing};
use orch_protocol::{
    ALLOWED_CORS_ORIGINS, AuthUserDto, BudgetStatusDto, CLOUD_DEFAULT_WORKSPACE, CLOUD_WORKSPACE_PREFIX,
    CLOUD_WORKSPACE_ROOT, InteractionDto, OPENROUTER_BASE_URL, ORCH_VERSION, OrchError, OrchResult,
    RegisterWorkspaceRequestDto, RunInfoDto, TERMINAL_MAX_COLS, TERMINAL_MAX_ROWS, TERMINAL_MIN_COLS,
    TERMINAL_MIN_ROWS, TerminalClientFrameDto, TerminalServerFrameDto, TerminalTicketResponseDto,
    ThreadStatusDto, UserEventPayload, WorkspaceRefDto, error_codes, new_id,
};
use orch_storage::{Storage, StoredThreadRecord, UpsertWorkspaceInput};
use serde::Deserialize;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use crate::config::{CloudConfig, SENTRY_ENVIRONMENT, load_cloud_config};
use crate::notify::{notify_systemd, spawn_watchdog};

const WS_PING_INTERVAL: Duration = Duration::from_secs(25);
const WS_MAX_MESSAGE_BYTES: usize = 1024 * 1024;
const WS_TICKET_TTL: Duration = Duration::from_secs(30);
const HTTP_DRAIN_TIMEOUT: Duration = Duration::from_secs(10);
const RUN_DRAIN_TIMEOUT: Duration = Duration::from_secs(5);

type CloudHarness = OrchHarness<CloudHooks, CloudGateways>;

#[derive(Clone)]
struct CloudServices {
    events: Arc<UserEventHub>,
    budget: BudgetService,
    gateways: CloudGateways,
    push: CloudPushService,
    e2b: Arc<CloudE2bManager>,
}

impl CloudServices {
    fn driver(&self, user_id: &str, workspace_uri: &str) -> ExecBackend {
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
        ExecBackend::E2b(E2bExecDriver::new(&self.e2b, user_id, workspace_uri, on_written))
    }
}

struct CloudHooks {
    services: CloudServices,
}

impl HarnessRuntimeHooks for CloudHooks {
    async fn resolve_execution_driver(&self, user_id: &str, workspace_uri: &str) -> OrchResult<ExecBackend> {
        Ok(self.services.driver(user_id, workspace_uri))
    }

    async fn resolve_main_llm_endpoint(&self) -> OrchResult<LlmEndpointConfig> {
        Ok(LlmEndpointConfig {
            base_url: OPENROUTER_BASE_URL.to_string(),
            api_key: self.services.gateways.openrouter_api_key().to_string(),
        })
    }

    async fn resolve_utility_llm_endpoint(&self) -> OrchResult<LlmEndpointConfig> {
        Ok(LlmEndpointConfig {
            base_url: OPENROUTER_BASE_URL.to_string(),
            api_key: self.services.gateways.openrouter_api_key().to_string(),
        })
    }

    async fn check_budget(&self, user_id: &str) -> OrchResult<()> {
        self.services.budget.assert_available(user_id).await
    }

    async fn on_turn_usage(&self, user_id: &str, usage: TurnUsage<'_>) {
        self.services
            .gateways
            .charge(user_id, usage.model_id, usage.prompt_tokens, usage.completion_tokens)
            .await;
    }

    fn on_interaction_created(&self, user_id: &str, thread: &StoredThreadRecord, interaction: &InteractionDto) {
        let push = self.services.push.clone();
        let (uid, thread, interaction) = (user_id.to_string(), thread.clone(), interaction.clone());
        tokio::spawn(async move { push.notify_interaction_required(&uid, &thread, &interaction).await });
    }

    fn on_interaction_resolved(&self, user_id: &str, interaction: &InteractionDto) {
        let push = self.services.push.clone();
        let (uid, interaction) = (user_id.to_string(), interaction.clone());
        tokio::spawn(async move { push.notify_interaction_resolved(&uid, &interaction).await });
    }

    fn on_run_finished(&self, user_id: &str, thread: &StoredThreadRecord, run: &RunInfoDto) {
        let push = self.services.push.clone();
        let (uid, thread, run) = (user_id.to_string(), thread.clone(), run.clone());
        tokio::spawn(async move { push.notify_run_finished(&uid, &thread, &run).await });
    }

    fn on_status_updated(&self, user_id: &str, thread: &StoredThreadRecord, status: Option<&ThreadStatusDto>) {
        let push = self.services.push.clone();
        let (uid, thread, status) = (user_id.to_string(), thread.clone(), status.cloned());
        tokio::spawn(async move { push.notify_run_progress(&uid, &thread, status.as_ref()).await });
    }

    fn on_error(&self, message: &str, context: &str) {
        tracing::error!(area = "harness", context, error = message, "harness error");
    }
}

struct CloudHost {
    harness: Arc<CloudHarness>,
    services: CloudServices,
    auth: CloudAuthService,
    terminal_tickets: Mutex<HashMap<String, (AuthUserDto, Instant)>>,
    shutdown: CancellationToken,
}

fn session_cookie(headers: &HeaderMap) -> Option<&str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|pair| {
            let (name, value) = pair.split_once('=')?;
            (name.trim() == SESSION_COOKIE_NAME).then(|| value.trim())
        })
}

impl OrchHttpHost for CloudHost {
    type Hooks = CloudHooks;
    type Gateway = CloudGateways;

    fn harness(&self) -> &Arc<CloudHarness> {
        &self.harness
    }

    fn shutdown(&self) -> &CancellationToken {
        &self.shutdown
    }

    async fn authenticate(&self, parts: &Parts) -> OrchResult<AuthUserDto> {
        if let Some(value) = parts.headers.get(header::AUTHORIZATION) {
            let raw = value
                .to_str()
                .map_err(|_| OrchError::unauthenticated("Malformed Authorization header"))?;
            return self.auth.verify_bearer_token(raw).await;
        }
        if let Some(cookie) = session_cookie(&parts.headers) {
            return self.auth.verify_session_cookie(cookie).await;
        }
        if parts.uri.path() == "/v1/terminal/ws"
            && let Some(query) = parts.uri.query()
            && let Some((_, ticket)) =
                url::form_urlencoded::parse(query.as_bytes()).find(|(k, _)| k == "ticket")
        {
            let now = Instant::now();
            let mut map = self.terminal_tickets.lock().await;
            map.retain(|_, (_, exp)| *exp > now);
            if let Some((user, _)) = map.remove(ticket.as_ref()) {
                return Ok(user);
            }
        }
        Err(OrchError::unauthenticated("Sign in required"))
    }

    fn verify_action_token(&self, interaction_id: &str, token: &str) -> Option<String> {
        self.auth.verify_action_token(interaction_id, token)
    }

    async fn get_budget(&self, user_id: &str) -> OrchResult<BudgetStatusDto> {
        self.services.budget.get_status(user_id).await
    }

    async fn register_workspace(
        &self,
        user_id: &str,
        body: &RegisterWorkspaceRequestDto,
    ) -> OrchResult<UpsertWorkspaceInput> {
        let workspace_uri = match body.workspace_uri.as_deref().map(str::trim) {
            Some(uri) if uri.starts_with(CLOUD_WORKSPACE_PREFIX) => uri.to_string(),
            Some(uri) if !uri.is_empty() => {
                return Err(OrchError::bad_request(format!(
                    "Cloud workspace URIs must start with {CLOUD_WORKSPACE_PREFIX}"
                )));
            }
            _ => format!("{CLOUD_WORKSPACE_PREFIX}{}", new_id("ws")),
        };
        let repo_url = body
            .repo_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(orch_exec::validate_git_repo_url)
            .transpose()?;
        Ok(UpsertWorkspaceInput {
            user_id: user_id.to_string(),
            workspace_uri,
            label: Some(body.label.trim().to_string()),
            repo_url,
        })
    }

    fn workspace_registered(&self, user_id: &str, workspace: &WorkspaceRefDto, init_git: bool) {
        if !init_git {
            return;
        }
        let e2b = Arc::clone(&self.services.e2b);
        let (uid, uri) = (user_id.to_string(), workspace.workspace_uri.clone());
        tokio::spawn(async move {
            if let Err(err) = e2b.sandbox_for(&uid, &uri, true).await {
                tracing::warn!(error = %err, user_id = uid, workspace_uri = uri, "workspace git init failed");
            }
        });
    }

    async fn warm_workspace(&self, user_id: &str, workspace_uri: &str) -> OrchResult<()> {
        self.services.e2b.sandbox_for(user_id, workspace_uri, false).await.map(|_| ())
    }

    async fn delete_workspace(&self, user_id: &str, workspace_uri: &str, sandbox_id: Option<&str>) -> OrchResult<()> {
        self.services.e2b.kill_sandbox(user_id, workspace_uri, sandbox_id).await
    }

    fn vapid_public_key(&self) -> Option<&str> {
        Some(self.services.push.vapid_public_key())
    }

    fn report_error(&self, err: &OrchError, context: &str) {
        tracing::error!(area = "http", context, code = err.code(), error = %err, "request failed");
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TerminalQuery {
    #[serde(default)]
    workspace_uri: Option<String>,
    #[serde(default)]
    cols: Option<u16>,
    #[serde(default)]
    rows: Option<u16>,
}

async fn create_terminal_ticket(
    State(host): State<Arc<CloudHost>>,
    Extension(user): Extension<AuthUserDto>,
) -> OrchResult<Json<TerminalTicketResponseDto>> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|e| OrchError::internal(format!("Failed to generate terminal ticket: {e}")))?;
    let ticket = URL_SAFE_NO_PAD.encode(bytes);
    let now = Instant::now();
    let mut map = host.terminal_tickets.lock().await;
    map.retain(|_, (_, exp)| *exp > now);
    map.insert(ticket.clone(), (user, now + WS_TICKET_TTL));
    Ok(Json(TerminalTicketResponseDto { ticket }))
}

async fn terminal_ws(
    State(host): State<Arc<CloudHost>>,
    Extension(user): Extension<AuthUserDto>,
    headers: HeaderMap,
    Query(query): Query<TerminalQuery>,
    ws: WebSocketUpgrade,
) -> OrchResult<Response> {
    if let Some(origin) = headers.get(header::ORIGIN)
        && !origin.to_str().is_ok_and(|o| {
            ALLOWED_CORS_ORIGINS.contains(&o)
                || (cfg!(debug_assertions) && o == "http://localhost:1420")
        })
    {
        return Err(OrchError::forbidden("Origin not allowed", error_codes::FORBIDDEN));
    }
    let workspace_uri = query
        .workspace_uri
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(CLOUD_DEFAULT_WORKSPACE)
        .to_string();
    let cols = query.cols.unwrap_or(80).clamp(TERMINAL_MIN_COLS, TERMINAL_MAX_COLS);
    let rows = query.rows.unwrap_or(24).clamp(TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS);

    let e2b = &host.services.e2b;
    let pin = e2b.pin(&user.id, &workspace_uri);
    let sandbox = e2b.sandbox_for(&user.id, &workspace_uri, false).await?;
    let shutdown = host.shutdown.clone();
    Ok(ws
        .max_message_size(WS_MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| serve_terminal(socket, sandbox, pin, cols, rows, shutdown)))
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
    Ping,
    Shutdown,
}

async fn serve_terminal(
    socket: WebSocket,
    sandbox: E2bSandboxHandle,
    _pin: SandboxPin,
    cols: u16,
    rows: u16,
    shutdown: CancellationToken,
) {
    let (mut tx, mut rx) = socket.split();
    let mut pty = match sandbox.create_pty(cols, rows, CLOUD_WORKSPACE_ROOT).await {
        Ok(pty) => pty,
        Err(err) => {
            tracing::warn!(error = %err, sandbox_id = sandbox.sandbox_id, "failed to open terminal");
            send_frame(&mut tx, &TerminalServerFrameDto::Error {
                message: "Failed to open terminal".to_string(),
            })
            .await;
            let _ = tx.close().await;
            return;
        }
    };

    let mut ping = tokio::time::interval_at(tokio::time::Instant::now() + WS_PING_INTERVAL, WS_PING_INTERVAL);
    let mut output_open = true;
    let mut exited = false;
    loop {
        let step = tokio::select! {
            () = shutdown.cancelled() => TerminalStep::Shutdown,
            chunk = pty.output_rx.recv(), if output_open => TerminalStep::Output(chunk),
            code = &mut pty.exit_rx => TerminalStep::Exited(code.ok()),
            msg = rx.next() => TerminalStep::Client(msg),
            _ = ping.tick() => TerminalStep::Ping,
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
                if pty.send_input(&input).await.is_err() {
                    break;
                }
            }
            TerminalStep::Client(Some(Ok(Message::Text(text)))) => {
                let Ok(TerminalClientFrameDto::Resize { cols, rows }) = serde_json::from_str(&text) else {
                    break;
                };
                let (cols, rows) = (
                    cols.clamp(TERMINAL_MIN_COLS, TERMINAL_MAX_COLS),
                    rows.clamp(TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS),
                );
                if pty.resize(cols, rows).await.is_err() {
                    break;
                }
            }
            TerminalStep::Client(Some(Ok(Message::Ping(_) | Message::Pong(_)))) => {}
            TerminalStep::Client(Some(Ok(Message::Close(_)) | Err(_)) | None) | TerminalStep::Shutdown => break,
            TerminalStep::Ping => {
                if tx.send(Message::Ping(Bytes::new())).await.is_err() {
                    break;
                }
            }
        }
    }

    if !exited && let Err(err) = pty.kill().await {
        tracing::warn!(error = %err, pid = pty.pid, "failed to kill terminal process");
    }
    let _ = tx.close().await;
}

async fn wait_for_shutdown_signal() {
    #[cfg(unix)]
    {
        let Ok(mut terminate) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) else {
            let _ = tokio::signal::ctrl_c().await;
            return;
        };
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = terminate.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

async fn run(config: CloudConfig) -> OrchResult<()> {
    let (storage, cloud_store) = Storage::open_postgres(&config.database_url).await?;
    let events = Arc::new(UserEventHub::default());
    let auth = CloudAuthService::new(config.auth, cloud_store.clone())?;
    let budget = BudgetService::new(cloud_store.clone());
    let gateways = CloudGateways::new(config.providers, budget.clone(), Arc::clone(&events))?;
    let push = CloudPushService::new(config.push, cloud_store, auth.clone())?;
    let e2b = CloudE2bManager::new(config.e2b, storage.clone())?;

    let services = CloudServices {
        events: Arc::clone(&events),
        budget,
        gateways: gateways.clone(),
        push: push.clone(),
        e2b: Arc::clone(&e2b),
    };
    let harness = Arc::new(OrchHarness::new(
        storage.clone(),
        events,
        CLOUD_DEFAULT_WORKSPACE,
        CloudHooks {
            services: services.clone(),
        },
        gateways.clone(),
    )?);
    harness.reconcile_interrupted_runs().await?;

    let shutdown = CancellationToken::new();
    let host = Arc::new(CloudHost {
        harness: Arc::clone(&harness),
        services,
        auth: auth.clone(),
        terminal_tickets: Mutex::new(HashMap::new()),
        shutdown: shutdown.clone(),
    });
    let gateway_state = GatewayModuleState { auth, gateways, push };
    let terminal = Router::new()
        .route("/v1/terminal/ticket", post(create_terminal_ticket))
        .route("/v1/terminal/ws", get(terminal_ws))
        .with_state(Arc::clone(&host));
    #[cfg_attr(not(debug_assertions), allow(unused_mut))]
    let mut origins: Vec<&str> = ALLOWED_CORS_ORIGINS.to_vec();
    #[cfg(debug_assertions)]
    origins.push("http://localhost:1420");
    let app = create_orch_http_router(
        host,
        &origins,
        gateway_public_router(gateway_state.clone()),
        gateway_authed_router(gateway_state).merge(terminal),
    );

    let addr = SocketAddr::from(([0, 0, 0, 0], config.port));
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|e| OrchError::internal(format!("Failed to bind {addr}: {e}")))?;
    let mut server = tokio::spawn(
        axum::serve(listener, app)
            .with_graceful_shutdown(shutdown.clone().cancelled_owned())
            .into_future(),
    );

    spawn_watchdog();
    notify_systemd("READY=1");
    tracing::info!(port = config.port, version = ORCH_VERSION, "orch-cloud listening");

    tokio::select! {
        () = wait_for_shutdown_signal() => {}
        result = &mut server => {
            let reason = match result {
                Ok(Ok(())) => "server stopped unexpectedly".to_string(),
                Ok(Err(err)) => err.to_string(),
                Err(err) => err.to_string(),
            };
            return Err(OrchError::internal(format!("HTTP server failed: {reason}")));
        }
    }

    notify_systemd("STOPPING=1");
    tracing::info!("shutting down orch-cloud");
    shutdown.cancel();
    if tokio::time::timeout(HTTP_DRAIN_TIMEOUT, server).await.is_err() {
        tracing::warn!("in-flight requests did not finish before the drain timeout");
    }
    if tokio::time::timeout(RUN_DRAIN_TIMEOUT, harness.dispose_all()).await.is_err() {
        tracing::warn!("active runs did not finish before the drain timeout");
    }
    e2b.pause_all().await;
    storage.close().await;
    Ok(())
}

fn main() -> ExitCode {
    let config = match load_cloud_config() {
        Ok(config) => config,
        Err(err) => {
            eprintln!("Fatal config error: {err}");
            return ExitCode::FAILURE;
        }
    };
    let _sentry = sentry::init(
        sentry::ClientOptions::new()
            .dsn(config.sentry_dsn.as_str())
            .release(format!("orch-cloud@{ORCH_VERSION}"))
            .environment(SENTRY_ENVIRONMENT),
    );
    init_tracing();

    let runtime = match tokio::runtime::Runtime::new() {
        Ok(runtime) => runtime,
        Err(err) => {
            tracing::error!(error = %err, "failed to start the Tokio runtime");
            return ExitCode::FAILURE;
        }
    };
    match runtime.block_on(run(config)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            tracing::error!(error = %err, "orch-cloud failed");
            ExitCode::FAILURE
        }
    }
}
