mod config;
mod notify;

use std::mem::DropGuard;
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use axum::Router;
use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, header};
use axum::response::Response;
use axum::routing::get;
use dashmap::DashMap;
use futures_util::{SinkExt, StreamExt};
use orch_exec::{
    CloudE2bConfig, CloudE2bManager, E2B_WORKSPACE_ROOT, E2bExecDriver, E2bSandboxHandle,
    ExecBackend, validate_git_repo_url,
};
use orch_gateway::{
    BudgetService, CloudAuthService, CloudGateways, CloudPushService, GATEWAY_PUBLIC_PATHS,
    GatewayAuthConfig, GatewayModuleState, GatewayProviderConfig, PushServiceConfig,
    SESSION_COOKIE_NAME, gateway_authed_router, gateway_public_router,
};
use orch_harness::{HarnessRuntimeHooks, LlmEndpointConfig, OrchHarness, UserEventHub};
use orch_http::{OrchHttpHost, create_orch_http_router, init_tracing};
use orch_protocol::{
    ALLOWED_CORS_ORIGINS, AuthUserDto, BudgetStatusDto, CLOUD_DEFAULT_WORKSPACE,
    CLOUD_WORKSPACE_PREFIX, DEFAULT_WORKSPACE_LABEL, GEMINI_OPENAI_BASE_URL, InteractionDto,
    NVIDIA_BASE_URL, ORCH_VERSION, OrchError, OrchResult, RegisterWorkspaceRequestDto, RunInfoDto,
    TERMINAL_MAX_COLS, TERMINAL_MAX_ROWS, TERMINAL_MIN_COLS, TERMINAL_MIN_ROWS,
    TerminalClientFrameDto, TerminalServerFrameDto, ThreadStatusDto, UserEventDto,
    WorkspaceRefDto, is_billed_model,
};
use orch_storage::{PgStorage, StorageBackend, StoredThreadRecord};
use serde::Deserialize;
use std::sync::OnceLock;
use uuid::Uuid;

use crate::config::load_cloud_config;
use crate::notify::{notify_systemd, spawn_watchdog_if_configured};

const WS_HEARTBEAT_INTERVAL: Duration = Duration::from_secs(25);

static HARNESS_REF: OnceLock<Arc<OrchHarness<CloudHarnessHooks, CloudGateways>>> = OnceLock::new();

#[derive(Clone)]
struct CloudAppCore {
    storage: PgStorage,
    events: Arc<UserEventHub>,
    auth: CloudAuthService,
    budget: BudgetService,
    gateways: CloudGateways,
    push: CloudPushService,
    e2b: Arc<CloudE2bManager>,
    nvidia_api_key: String,
    draining: Arc<AtomicBool>,
    active_terminals: Arc<DashMap<String, AtomicUsize>>,
}

impl CloudAppCore {
    fn terminal_key(user_id: &str, workspace_uri: &str) -> String {
        format!("{user_id}::{workspace_uri}")
    }

    async fn resolve_user_sandbox(
        &self,
        user_id: &str,
        workspace_uri: &str,
        init_git: bool,
    ) -> OrchResult<E2bSandboxHandle> {
        let ws = self.storage.get_workspace(user_id, workspace_uri).await?;
        if ws.is_none() && workspace_uri != CLOUD_DEFAULT_WORKSPACE {
            return Err(OrchError::not_found(format!(
                "Workspace not found: {workspace_uri}"
            )));
        }
        let prev_sandbox_id = ws.as_ref().and_then(|w| w.sandbox_id.clone());
        let repo_url = ws.as_ref().and_then(|w| w.repo_url.clone());

        let sandbox = self
            .e2b
            .ensure_sandbox(
                user_id,
                workspace_uri,
                repo_url.as_deref(),
                prev_sandbox_id.as_deref(),
                init_git,
            )
            .await?;

        if Some(sandbox.sandbox_id.as_str()) != prev_sandbox_id.as_deref() {
            let attached = self
                .storage
                .set_workspace_sandbox_id(user_id, workspace_uri, &sandbox.sandbox_id)
                .await?;
            if !attached {
                let _ = self
                    .e2b
                    .kill_sandbox(user_id, workspace_uri, Some(&sandbox.sandbox_id))
                    .await;
                return Err(OrchError::not_found(format!(
                    "Workspace not found: {workspace_uri}"
                )));
            }
        }
        Ok(sandbox)
    }

    fn make_e2b_driver(&self, user_id: &str, workspace_uri: &str) -> E2bExecDriver {
        let core = self.clone();
        let resolve_fn = Arc::new(move |uid: &str, uri: &str| {
            let c = core.clone();
            let u = uid.to_string();
            let w = uri.to_string();
            Box::pin(async move { c.resolve_user_sandbox(&u, &w, false).await })
                as futures_util::future::BoxFuture<'static, OrchResult<E2bSandboxHandle>>
        });

        let events = Arc::clone(&self.events);
        let uid_cb = user_id.to_string();
        let uri_cb = workspace_uri.to_string();
        let on_written = Arc::new(move |rel_path: &str| {
            let uri_ev = uri_cb.clone();
            let path_ev = rel_path.to_string();
            events.publish_user(&uid_cb, |seq| UserEventDto::WorkspaceFilesChanged {
                seq,
                workspace_uri: uri_ev,
                paths: vec![path_ev],
            });
        });

        E2bExecDriver::new(
            user_id,
            workspace_uri,
            Arc::clone(&self.e2b),
            resolve_fn,
            Some(on_written),
        )
    }
}

struct CloudHarnessHooks {
    core: CloudAppCore,
}

impl HarnessRuntimeHooks for CloudHarnessHooks {
    async fn resolve_execution_driver(
        &self,
        user_id: &str,
        workspace_uri: &str,
    ) -> OrchResult<ExecBackend> {
        Ok(ExecBackend::E2b(
            self.core.make_e2b_driver(user_id, workspace_uri),
        ))
    }

    async fn resolve_main_llm_endpoint(&self) -> OrchResult<LlmEndpointConfig> {
        Ok(LlmEndpointConfig {
            base_url: NVIDIA_BASE_URL.to_string(),
            api_key: self.core.nvidia_api_key.clone(),
        })
    }

    async fn resolve_utility_llm_endpoint(&self) -> OrchResult<LlmEndpointConfig> {
        Ok(LlmEndpointConfig {
            base_url: GEMINI_OPENAI_BASE_URL.to_string(),
            api_key: self.core.gateways.next_gemini_key(),
        })
    }

    async fn check_budget_before_run(&self, user_id: &str) -> OrchResult<()> {
        self.core.budget.assert_available(user_id).await?;
        Ok(())
    }

    async fn on_turn_usage(
        &self,
        user_id: &str,
        _thread_id: &str,
        prompt_tokens: i64,
        completion_tokens: i64,
        model_id: &str,
    ) {
        if !is_billed_model(Some(model_id)) {
            return;
        }
        match self
            .core
            .budget
            .record_usage(
                user_id,
                prompt_tokens,
                completion_tokens,
                None,
                Some(model_id),
            )
            .await
        {
            Ok(updated) => {
                self.core.events.publish_user(user_id, |seq| {
                    UserEventDto::BudgetUpdated {
                        seq,
                        budget: updated,
                    }
                });
            }
            Err(err) => {
                tracing::error!(error = %err, user_id, "on_turn_usage failed");
            }
        }
    }

    async fn on_interaction_created(
        &self,
        user_id: &str,
        thread: &StoredThreadRecord,
        interaction: &InteractionDto,
    ) {
        self.core
            .push
            .notify_interaction_required(user_id, thread, interaction)
            .await;
    }

    async fn on_interaction_resolved(&self, user_id: &str, interaction: &InteractionDto) {
        self.core
            .push
            .notify_interaction_resolved(user_id, interaction)
            .await;
    }

    async fn on_run_finished(
        &self,
        user_id: &str,
        thread: &StoredThreadRecord,
        run: &RunInfoDto,
    ) {
        self.core
            .push
            .notify_run_finished(user_id, thread, run)
            .await;
    }

    async fn on_status_updated(
        &self,
        user_id: &str,
        thread: &StoredThreadRecord,
        status: Option<&ThreadStatusDto>,
    ) {
        self.core
            .push
            .notify_run_progress(user_id, thread, status)
            .await;
    }

    fn on_error(&self, message: &str, context: &str) {
        tracing::error!(area = "harness", context, error = message, "harness error");
        sentry::capture_message(&format!("[harness:{context}] {message}"), sentry::Level::Error);
    }
}

struct CloudHttpHost {
    core: CloudAppCore,
}

impl OrchHttpHost for CloudHttpHost {
    fn is_draining(&self) -> bool {
        self.core.draining.load(Ordering::Relaxed)
    }

    fn is_public_path(&self, path: &str) -> bool {
        GATEWAY_PUBLIC_PATHS.contains(&path)
    }

    async fn authenticate(&self, parts: &Parts) -> OrchResult<AuthUserDto> {
        let user = authenticate_headers(&self.core.auth, &parts.headers).await?;
        sentry::configure_scope(|scope| {
            scope.set_user(Some(sentry::User {
                id: Some(user.id.clone()),
                email: user.email.clone(),
                username: user.display_name.clone(),
                ..Default::default()
            }));
        });
        Ok(user)
    }

    fn verify_interaction_action_token(
        &self,
        interaction_id: &str,
        token: &str,
    ) -> Option<AuthUserDto> {
        self.core
            .auth
            .verify_interaction_action_token(interaction_id, token)
    }

    async fn get_budget(&self, user_id: &str) -> OrchResult<BudgetStatusDto> {
        self.core.budget.get_status(user_id).await
    }

    async fn register_workspace(
        &self,
        _user_id: &str,
        body: RegisterWorkspaceRequestDto,
    ) -> OrchResult<WorkspaceRefDto> {
        let uri = match body.workspace_uri.as_deref() {
            Some(u) if u.starts_with(CLOUD_WORKSPACE_PREFIX) => u.to_string(),
            _ => format!("{CLOUD_WORKSPACE_PREFIX}{}", Uuid::new_v4()),
        };
        let repo_url = body
            .repo_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(validate_git_repo_url)
            .transpose()?;
        let label = {
            let trimmed = body.label.trim();
            if trimmed.is_empty() {
                DEFAULT_WORKSPACE_LABEL.to_string()
            } else {
                trimmed.to_string()
            }
        };
        Ok(WorkspaceRefDto {
            workspace_uri: uri,
            label,
            repo_url,
            last_used_at: orch_storage::now_iso(),
        })
    }

    fn after_workspace_registered(
        &self,
        user_id: &str,
        saved: &WorkspaceRefDto,
        body: &RegisterWorkspaceRequestDto,
    ) {
        if body.init_git == Some(true) && saved.repo_url.is_none() {
            let core = self.core.clone();
            let uid = user_id.to_string();
            let uri = saved.workspace_uri.clone();
            tokio::spawn(async move {
                if let Err(err) = core.resolve_user_sandbox(&uid, &uri, true).await {
                    tracing::warn!(error = %err, user_id = uid, uri, "failed to pre-init git workspace");
                }
            });
        }
    }

    async fn warm_workspace(&self, user_id: &str, workspace_uri: &str) -> OrchResult<()> {
        self.core
            .resolve_user_sandbox(user_id, workspace_uri, false)
            .await?;
        Ok(())
    }

    async fn delete_workspace(
        &self,
        user_id: &str,
        workspace_uri: &str,
        sandbox_id: Option<&str>,
    ) -> OrchResult<()> {
        self.core
            .e2b
            .kill_sandbox(user_id, workspace_uri, sandbox_id)
            .await
    }

    async fn resolve_driver(
        &self,
        user_id: &str,
        workspace_uri: &str,
    ) -> OrchResult<ExecBackend> {
        Ok(ExecBackend::E2b(
            self.core.make_e2b_driver(user_id, workspace_uri),
        ))
    }

    fn vapid_public_key(&self) -> Option<&str> {
        Some(self.core.push.vapid_public_key())
    }

    fn on_unhandled_error(&self, err: &OrchError, context: &str) {
        tracing::error!(area = "http", context, error = %err, "request error");
        if err.reportable() {
            sentry::capture_message(&format!("[http:{context}] {err}"), sentry::Level::Error);
        }
    }
}

async fn authenticate_headers(
    auth: &CloudAuthService,
    headers: &HeaderMap,
) -> OrchResult<AuthUserDto> {
    if let Some(auth_val) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return auth.verify_bearer_token(auth_val).await;
    }
    let cookie_header = headers.get(header::COOKIE).and_then(|v| v.to_str().ok());
    let session_cookie = read_cookie_from_header(cookie_header, SESSION_COOKIE_NAME);
    auth.authenticate_cookie_value(session_cookie.as_deref())
        .await
}

fn read_cookie_from_header(cookie_header: Option<&str>, name: &str) -> Option<String> {
    let raw = cookie_header?;
    for part in raw.split(';') {
        if let Some((k, v)) = part.split_once('=')
            && k.trim() == name
        {
            return Some(v.trim().to_string());
        }
    }
    None
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TerminalWsQuery {
    #[serde(default)]
    workspace_uri: Option<String>,
    #[serde(default)]
    cols: Option<u16>,
    #[serde(default)]
    rows: Option<u16>,
}

async fn handle_terminal_ws(
    State(core): State<CloudAppCore>,
    headers: HeaderMap,
    Query(query): Query<TerminalWsQuery>,
    ws: WebSocketUpgrade,
) -> OrchResult<Response> {
    if core.draining.load(Ordering::Relaxed) {
        return Err(OrchError::unavailable("Server is restarting"));
    }
    if let Some(origin) = headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        && !ALLOWED_CORS_ORIGINS.contains(&origin)
    {
        return Err(OrchError::forbidden(
            "Origin not allowed",
            orch_protocol::error_codes::BAD_REQUEST,
        ));
    }

    let user = authenticate_headers(&core.auth, &headers).await?;
    let workspace_uri = query
        .workspace_uri
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(CLOUD_DEFAULT_WORKSPACE)
        .to_string();
    let cols = query
        .cols
        .unwrap_or(80)
        .clamp(TERMINAL_MIN_COLS, TERMINAL_MAX_COLS);
    let rows = query
        .rows
        .unwrap_or(24)
        .clamp(TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS);

    let sandbox = core
        .resolve_user_sandbox(&user.id, &workspace_uri, false)
        .await?;
    if core.draining.load(Ordering::Relaxed) {
        return Err(OrchError::unavailable("Server is restarting"));
    }

    Ok(ws
        .max_message_size(2 * 1024 * 1024)
        .on_upgrade(move |socket| serve_terminal_ws(core, user, workspace_uri, sandbox, cols, rows, socket)))
}

async fn serve_terminal_ws(
    core: CloudAppCore,
    user: AuthUserDto,
    workspace_uri: String,
    sandbox: E2bSandboxHandle,
    cols: u16,
    rows: u16,
    socket: WebSocket,
) {
    let t_key = CloudAppCore::terminal_key(&user.id, &workspace_uri);
    core.active_terminals
        .entry(t_key.clone())
        .or_insert_with(|| AtomicUsize::new(0))
        .fetch_add(1, Ordering::Relaxed);

    let _term_guard = DropGuard::new(t_key, |k| {
        if let Some(counter) = core.active_terminals.get(&k) {
            let prev = counter.fetch_sub(1, Ordering::Relaxed);
            if prev <= 1 {
                drop(counter);
                core.active_terminals.remove(&k);
            }
        }
    });

    let pty_res = sandbox.create_pty(cols, rows, E2B_WORKSPACE_ROOT).await;
    let mut pty = match pty_res {
        Ok(p) => p,
        Err(err) => {
            tracing::error!(error = %err, user_id = user.id, "failed to create E2B PTY");
            let (mut tx, _) = socket.split();
            if let Ok(frame) = serde_json::to_string(&TerminalServerFrameDto::Error {
                message: "Failed to open terminal".to_string(),
            }) {
                let _ = tx.send(Message::Text(frame.into())).await;
            }
            let _ = tx.close().await;
            return;
        }
    };

    let (mut ws_tx, mut ws_rx) = socket.split();
    let mut heartbeat = tokio::time::interval(WS_HEARTBEAT_INTERVAL);
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let _ = heartbeat.tick().await;

    loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                if ws_tx.send(Message::Ping(Bytes::new())).await.is_err() {
                    break;
                }
            }
            data_opt = pty.output_rx.recv() => {
                match data_opt {
                    Some(bytes) => {
                        if ws_tx.send(Message::Binary(Bytes::from(bytes))).await.is_err() {
                            break;
                        }
                    }
                    None => break,
                }
            }
            exit_res = &mut pty.exit_rx => {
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
                        if pty.send_input(&bin).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Text(txt))) => {
                        let Ok(frame) = serde_json::from_str::<TerminalClientFrameDto>(&txt) else {
                            break;
                        };
                        match frame {
                            TerminalClientFrameDto::Resize { cols, rows } => {
                                let c = cols.clamp(TERMINAL_MIN_COLS, TERMINAL_MAX_COLS);
                                let r = rows.clamp(TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS);
                                if pty.resize(c, r).await.is_err() {
                                    break;
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Pong(_))) => {}
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }

    pty.kill().await;
}

#[tokio::main]
async fn main() {
    let config = match load_cloud_config() {
        Ok(c) => c,
        Err(err) => {
            eprintln!("Fatal config error: {err}");
            std::process::exit(1);
        }
    };

    let _sentry_guard = sentry::init((
        config.sentry_dsn.as_str(),
        sentry::ClientOptions {
            release: Some(format!("orch-cloud@{ORCH_VERSION}").into()),
            environment: Some(
                if std::env::var("NODE_ENV").as_deref() == Ok("production") {
                    "production"
                } else {
                    "development"
                }
                .into(),
            ),
            traces_sample_rate: 0.2,
            ..Default::default()
        },
    ));

    init_tracing("orch-cloud");

    let storage = match PgStorage::connect(&config.database_url).await {
        Ok(s) => s,
        Err(err) => {
            tracing::error!(error = %err, "failed to connect to PostgreSQL");
            std::process::exit(1);
        }
    };
    if let Err(err) = storage.init().await {
        tracing::error!(error = %err, "failed to run PostgreSQL migrations");
        std::process::exit(1);
    }

    let events = Arc::new(UserEventHub::new());
    let report_err = |area: &'static str| {
        Arc::new(move |msg: &str, ctx: &str| {
            tracing::error!(area, context = ctx, error = msg, "{area} error");
            sentry::capture_message(&format!("[{area}:{ctx}] {msg}"), sentry::Level::Error);
        })
    };

    let auth = match CloudAuthService::new(
        GatewayAuthConfig {
            vertex_project_id: config.vertex_project_id.clone(),
            action_token_secret: config.action_token_secret.clone(),
        },
        storage.clone(),
        Some(report_err("auth")),
    ) {
        Ok(a) => a,
        Err(err) => {
            tracing::error!(error = %err, "failed to initialize auth service");
            std::process::exit(1);
        }
    };

    let budget = BudgetService::new(storage.clone());
    let gateways = match CloudGateways::new(
        GatewayProviderConfig {
            nvidia_api_key: config.nvidia_api_key.clone(),
            gemini_api_keys: config.gemini_api_keys.clone(),
            tavily_api_key: config.tavily_api_key.clone(),
            composio_api_key: config.composio_api_key.clone(),
            assembly_ai_api_key: config.assembly_ai_api_key.clone(),
        },
        budget.clone(),
        Arc::clone(&events),
        Some(report_err("gateway")),
    ) {
        Ok(g) => g,
        Err(err) => {
            tracing::error!(error = %err, "failed to initialize gateway clients");
            std::process::exit(1);
        }
    };

    let push = match CloudPushService::new(
        PushServiceConfig {
            project_id: config.vertex_project_id.clone(),
            vapid_public_key: config.vapid_public_key.clone(),
            vapid_private_key: config.vapid_private_key.clone(),
            vapid_subject: config.vapid_subject.clone(),
        },
        storage.clone(),
        auth.clone(),
        Some(report_err("push")),
    ) {
        Ok(p) => p,
        Err(err) => {
            tracing::error!(error = %err, "failed to initialize push service");
            std::process::exit(1);
        }
    };

    let e2b = match CloudE2bManager::new(CloudE2bConfig {
        e2b_api_key: config.e2b_api_key.clone(),
        e2b_template_id: config.e2b_template_id.clone(),
        max_sandbox_leases_per_user: config.max_sandbox_leases_per_user,
        max_sandbox_leases_total: config.max_sandbox_leases_total,
    }) {
        Ok(m) => Arc::new(m),
        Err(err) => {
            tracing::error!(error = %err, "failed to initialize E2B manager");
            std::process::exit(1);
        }
    };

    let draining = Arc::new(AtomicBool::new(false));
    let active_terminals: Arc<DashMap<String, AtomicUsize>> = Arc::new(DashMap::new());

    let core = CloudAppCore {
        storage: storage.clone(),
        events: Arc::clone(&events),
        auth: auth.clone(),
        budget: budget.clone(),
        gateways: gateways.clone(),
        push: push.clone(),
        e2b: Arc::clone(&e2b),
        nvidia_api_key: config.nvidia_api_key.clone(),
        draining: Arc::clone(&draining),
        active_terminals: Arc::clone(&active_terminals),
    };

    let term_check = Arc::clone(&active_terminals);
    e2b.set_active_check(Arc::new(move |uid, uri| {
        let key = CloudAppCore::terminal_key(uid, uri);
        if term_check
            .get(&key)
            .is_some_and(|c| c.load(Ordering::Relaxed) > 0)
        {
            return true;
        }
        HARNESS_REF
            .get()
            .is_some_and(|h| h.is_workspace_active(uid, uri))
    }));
    e2b.start_sweep();

    let harness = match OrchHarness::new(
        StorageBackend::Postgres(storage.clone()),
        Arc::clone(&events),
        CLOUD_DEFAULT_WORKSPACE,
        CloudHarnessHooks { core: core.clone() },
        gateways.clone(),
    ) {
        Ok(h) => Arc::new(h),
        Err(err) => {
            tracing::error!(error = %err, "failed to initialize OrchHarness");
            std::process::exit(1);
        }
    };
    let _ = HARNESS_REF.set(Arc::clone(&harness));

    if let Err(err) = harness.reconcile_stale_state().await {
        tracing::warn!(error = %err, "reconcile_stale_state failed");
    }

    let gw_state = GatewayModuleState {
        auth: auth.clone(),
        gateways: gateways.clone(),
        push: push.clone(),
    };
    let http_host = Arc::new(CloudHttpHost { core: core.clone() });

    let app: Router = create_orch_http_router(
        Arc::clone(&harness),
        http_host,
        ALLOWED_CORS_ORIGINS,
        Some(gateway_public_router(gw_state.clone())),
        Some(gateway_authed_router(gw_state)),
    )
    .route("/v1/terminal/ws", get(handle_terminal_ws).with_state(core));

    let addr = SocketAddr::from(([0, 0, 0, 0], config.port));
    let listener = match tokio::net::TcpListener::bind(addr).await {
        Ok(l) => l,
        Err(err) => {
            tracing::error!(error = %err, %addr, "failed to bind TCP listener");
            std::process::exit(1);
        }
    };

    let watchdog_stop = spawn_watchdog_if_configured();
    tracing::info!(port = config.port, version = ORCH_VERSION, "orch-cloud listening");
    notify_systemd("READY=1");

    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
    let drain_flag = Arc::clone(&draining);
    let harness_shut = Arc::clone(&harness);
    let e2b_shut = Arc::clone(&e2b);
    let storage_shut = storage.clone();

    tokio::spawn(async move {
        wait_for_shutdown_signal().await;
        if drain_flag.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Some(tx) = watchdog_stop {
            let _ = tx.send(true);
        }
        notify_systemd("STOPPING=1");
        tracing::info!("draining orch-cloud");

        let _ = tokio::time::timeout(Duration::from_secs(5), harness_shut.dispose_all()).await;
        e2b_shut.pause_all_active().await;
        storage_shut.close().await;
        let _ = shutdown_tx.send(());
    });

    if let Err(err) = axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = shutdown_rx.await;
        })
        .await
    {
        tracing::error!(error = %err, "axum serve error");
        std::process::exit(1);
    }
}

async fn wait_for_shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
