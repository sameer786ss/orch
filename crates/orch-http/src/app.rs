use std::collections::VecDeque;
use std::convert::Infallible;
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use axum::body::{Body, to_bytes};
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Extension, Json, Router};
use orch_exec::WatcherGuard;
use orch_harness::{
    HarnessGatewayClient, HarnessRuntimeHooks, InteractionResponse, OrchHarness, SerializedEvent,
    UserEventHub,
};
use orch_protocol::{
    AuthUserDto, BootstrapResponseDto, BudgetStatusDto, CreateThreadRequestDto,
    FileContentResponseDto, FileDiffResponseDto, FileListResponseDto, FileSearchResponseDto,
    HealthResponseDto, HealthStatus, InteractionDto, MAX_DIR_ENTRIES, ORCH_VERSION, OkResponseDto,
    OrchError,
    OrchResult, RegisterWorkspaceRequestDto, RespondInteractionRequestDto, STREAM_KEEPALIVE_SECS,
    SendPromptRequestDto, StartRunResponseDto, SteerRunRequestDto, ThreadSnapshotResponseDto,
    ThreadSummaryDto, ToolPolicyDto, UpdateThreadRequestDto, UserEventPayload,
    WarmWorkspaceRequest, WorkspaceRefDto, build_openapi_document, client_limits_dto,
    to_model_option_dtos,
};
use orch_storage::{StoredWorkspaceRecord, UpsertWorkspaceInput, is_default_workspace};
use sentry::integrations::tower::{NewSentryLayer, SentryHttpLayer};
use serde::Deserialize;
use tokio::sync::broadcast::{self, error::RecvError};
use tokio_util::sync::CancellationToken;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::trace::TraceLayer;

/// Attachments arrive base64-encoded inside JSON, so this sits above the raw attachment budget.
const MAX_REQUEST_BODY_BYTES: usize = 30 * 1024 * 1024;
/// Interaction responses are tiny; buffering them to look for an action token is cheap.
const MAX_RESPOND_BODY_BYTES: usize = 16 * 1024;
/// Depth of the full file index (`/v1/files` without `dir`).
const FILE_INDEX_DEPTH: usize = 8;
const MAX_WORKSPACE_LABEL_CHARS: usize = 200;

/// How the guard authenticated the request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthMethod {
    /// Bearer token or session cookie: full account access.
    Session,
    /// Signed notification action token: may only answer the one interaction it names.
    ActionToken,
}

/// Host integration for the shared Orch HTTP API (cloud server or desktop loopback server).
pub trait OrchHttpHost: Send + Sync + 'static {
    type Hooks: HarnessRuntimeHooks;
    type Gateway: HarnessGatewayClient;

    fn harness(&self) -> &Arc<OrchHarness<Self::Hooks, Self::Gateway>>;

    /// Cancelled when the server starts shutting down. Ends event streams and rejects new work.
    fn shutdown(&self) -> &CancellationToken;

    fn authenticate(&self, parts: &Parts) -> impl Future<Output = OrchResult<AuthUserDto>> + Send;

    /// Returns the user an interaction action token was issued to, if the token is valid.
    fn verify_action_token(&self, _interaction_id: &str, _token: &str) -> Option<String> {
        None
    }

    fn get_budget(&self, user_id: &str) -> impl Future<Output = OrchResult<BudgetStatusDto>> + Send;

    /// Validates a registration request and returns the workspace row to persist.
    fn register_workspace(
        &self,
        user_id: &str,
        body: &RegisterWorkspaceRequestDto,
    ) -> impl Future<Output = OrchResult<UpsertWorkspaceInput>> + Send;

    /// Runs after the workspace row is saved (for example, background sandbox provisioning).
    fn workspace_registered(&self, _user_id: &str, _workspace: &WorkspaceRefDto, _init_git: bool) {}

    fn warm_workspace(&self, _user_id: &str, _workspace_uri: &str) -> impl Future<Output = OrchResult<()>> + Send {
        async { Ok(()) }
    }

    /// Releases host resources for a workspace before its row is deleted.
    fn delete_workspace(
        &self,
        user_id: &str,
        workspace_uri: &str,
        sandbox_id: Option<&str>,
    ) -> impl Future<Output = OrchResult<()>> + Send;

    fn vapid_public_key(&self) -> Option<&str> {
        None
    }

    /// Starts file watching for an event stream subscriber. The guard lives as long as the stream.
    fn watch_workspace(&self, _user_id: &str, _workspace_uri: &str) -> OrchResult<Option<WatcherGuard>> {
        Ok(None)
    }

    /// Receives every reportable error produced while serving a request.
    fn report_error(&self, err: &OrchError, context: &str);
}

/// Builds the full API router.
///
/// `public_routes` are served without authentication. `authed_routes` run behind the same guard
/// as the core API and can read `Extension<AuthUserDto>` and `Extension<AuthMethod>`.
pub fn create_orch_http_router<A: OrchHttpHost>(
    app: Arc<A>,
    allowed_origins: &[&str],
    public_routes: Router,
    authed_routes: Router,
) -> Router {
    let authed = Router::new()
        .route("/v1/auth/me", get(auth_me))
        .route("/v1/bootstrap", get(bootstrap::<A>))
        .route("/v1/budget", get(budget::<A>))
        .route(
            "/v1/workspaces",
            get(list_workspaces::<A>)
                .post(register_workspace::<A>)
                .delete(delete_workspace::<A>),
        )
        .route("/v1/workspaces/warm", post(warm_workspace::<A>))
        .route("/v1/threads", get(list_threads::<A>).post(create_thread::<A>))
        .route(
            "/v1/threads/{id}",
            get(get_thread::<A>)
                .patch(update_thread::<A>)
                .delete(delete_thread::<A>),
        )
        .route("/v1/threads/{id}/diff", get(get_thread_file_diff::<A>))
        .route("/v1/threads/{id}/runs", post(start_run::<A>))
        .route("/v1/threads/{id}/steer", post(steer_run::<A>))
        .route("/v1/runs/{id}/cancel", post(cancel_run::<A>))
        .route("/v1/interactions/{id}/respond", post(respond_interaction::<A>))
        .route("/v1/policies", get(list_tool_policies::<A>))
        .route("/v1/policies/{id}", delete(delete_tool_policy::<A>))
        .route("/v1/files", get(list_files::<A>))
        .route("/v1/files/content", get(read_file_content::<A>))
        .route("/v1/files/search", get(search_files::<A>))
        .route("/v1/events", get(events_stream::<A>))
        .with_state(Arc::clone(&app))
        .merge(authed_routes)
        .route_layer(middleware::from_fn_with_state(Arc::clone(&app), guard::<A>));

    Router::new()
        .route("/health", get(health::<A>))
        .route("/openapi.json", get(openapi_json))
        .with_state(Arc::clone(&app))
        .merge(public_routes)
        .merge(authed)
        .layer(DefaultBodyLimit::max(MAX_REQUEST_BODY_BYTES))
        .layer(middleware::from_fn_with_state(app, report_errors::<A>))
        .layer(cors_layer(allowed_origins))
        .layer(SentryHttpLayer::new())
        .layer(NewSentryLayer::<Request>::new_from_top())
        .layer(TraceLayer::new_for_http())
}

fn cors_layer(allowed_origins: &[&str]) -> CorsLayer {
    let origins: Vec<HeaderValue> = allowed_origins
        .iter()
        .filter_map(|o| HeaderValue::from_str(o).ok())
        .collect();
    CorsLayer::new()
        .allow_origin(AllowOrigin::list(origins))
        .allow_credentials(true)
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            header::ACCEPT,
            HeaderName::from_static("last-event-id"),
        ])
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PATCH,
            Method::DELETE,
        ])
        .max_age(Duration::from_secs(86_400))
}

/// Hands reportable errors (attached to responses by `OrchError::into_response`) to the host.
async fn report_errors<A: OrchHttpHost>(State(app): State<Arc<A>>, req: Request, next: Next) -> Response {
    let method = req.method().clone();
    let uri = req.uri().clone();
    let resp = next.run(req).await;
    if let Some(err) = resp.extensions().get::<OrchError>() {
        app.report_error(err, &format!("{method} {}", uri.path()));
    }
    resp
}

fn interaction_respond_id(path: &str) -> Option<&str> {
    path.strip_prefix("/v1/interactions/")?
        .strip_suffix("/respond")
        .filter(|id| !id.is_empty() && !id.contains('/'))
}

fn is_cancel_run_path(path: &str) -> bool {
    path.strip_prefix("/v1/runs/")
        .and_then(|rest| rest.strip_suffix("/cancel"))
        .is_some_and(|id| !id.is_empty() && !id.contains('/'))
}

/// Drain check and authentication for every non-public route.
async fn guard<A: OrchHttpHost>(State(app): State<Arc<A>>, req: Request, next: Next) -> Response {
    let (mut parts, body) = req.into_parts();
    let is_post = parts.method == Method::POST;
    let path = parts.uri.path();
    let respond_id = is_post.then(|| interaction_respond_id(path)).flatten().map(ToOwned::to_owned);

    // Stopping a run or answering a prompt must keep working while the server drains.
    let drain_exempt = respond_id.is_some() || (is_post && is_cancel_run_path(path));
    if app.shutdown().is_cancelled() && !drain_exempt {
        return OrchError::unavailable("Server is restarting, please retry shortly").into_response();
    }

    let body = match respond_id {
        Some(interaction_id) => {
            let Ok(bytes) = to_bytes(body, MAX_RESPOND_BODY_BYTES).await else {
                return OrchError::payload_too_large("Interaction response is too large").into_response();
            };
            let action_token = serde_json::from_slice::<RespondInteractionRequestDto>(&bytes)
                .ok()
                .and_then(|b| b.action_token);
            if let Some(token) = action_token {
                let Some(user_id) = app.verify_action_token(&interaction_id, &token) else {
                    return OrchError::unauthenticated("Invalid or expired action token").into_response();
                };
                parts.extensions.insert(AuthUserDto {
                    id: user_id,
                    email: None,
                    display_name: None,
                    photo_url: None,
                    phone_number: None,
                });
                parts.extensions.insert(AuthMethod::ActionToken);
                return next.run(Request::from_parts(parts, Body::from(bytes))).await;
            }
            Body::from(bytes)
        }
        None => body,
    };

    match app.authenticate(&parts).await {
        Ok(user) => {
            parts.extensions.insert(user);
            parts.extensions.insert(AuthMethod::Session);
            next.run(Request::from_parts(parts, body)).await
        }
        Err(err) => err.into_response(),
    }
}

async fn assert_workspace_access<A: OrchHttpHost>(app: &A, user_id: &str, workspace_uri: &str) -> OrchResult<()> {
    if workspace_uri.trim().is_empty() {
        return Err(OrchError::bad_request("workspaceUri must not be empty"));
    }
    if is_default_workspace(workspace_uri)
        || app
            .harness()
            .storage
            .get_workspace(user_id, workspace_uri)
            .await?
            .is_some()
    {
        Ok(())
    } else {
        Err(OrchError::not_found(format!("Workspace not found: {workspace_uri}")))
    }
}

async fn health<A: OrchHttpHost>(State(app): State<Arc<A>>) -> Json<HealthResponseDto> {
    Json(HealthResponseDto {
        status: if app.shutdown().is_cancelled() {
            HealthStatus::Draining
        } else {
            HealthStatus::Ok
        },
        version: ORCH_VERSION.to_string(),
    })
}

async fn openapi_json() -> impl IntoResponse {
    Json(build_openapi_document())
}

async fn auth_me(Extension(user): Extension<AuthUserDto>) -> Json<AuthUserDto> {
    Json(user)
}

async fn bootstrap<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
) -> OrchResult<Json<BootstrapResponseDto>> {
    let storage = &app.harness().storage;
    let (threads, workspaces) = tokio::try_join!(storage.list_threads(&user.id), storage.list_workspaces(&user.id))?;
    Ok(Json(BootstrapResponseDto {
        models: to_model_option_dtos(),
        limits: client_limits_dto(),
        threads: threads.iter().map(|t| t.to_summary_dto()).collect(),
        workspaces: workspaces.into_iter().map(StoredWorkspaceRecord::into_ref_dto).collect(),
        vapid_public_key: app.vapid_public_key().map(ToOwned::to_owned),
        user,
    }))
}

async fn budget<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
) -> OrchResult<Json<BudgetStatusDto>> {
    Ok(Json(app.get_budget(&user.id).await?))
}

async fn list_workspaces<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
) -> OrchResult<Json<Vec<WorkspaceRefDto>>> {
    let list = app.harness().storage.list_workspaces(&user.id).await?;
    Ok(Json(list.into_iter().map(StoredWorkspaceRecord::into_ref_dto).collect()))
}

async fn register_workspace<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Json(body): Json<RegisterWorkspaceRequestDto>,
) -> OrchResult<Json<WorkspaceRefDto>> {
    let label_len = body.label.trim().chars().count();
    if label_len == 0 || label_len > MAX_WORKSPACE_LABEL_CHARS {
        return Err(OrchError::bad_request(format!(
            "Workspace label must be 1-{MAX_WORKSPACE_LABEL_CHARS} characters"
        )));
    }
    let input = app.register_workspace(&user.id, &body).await?;
    let saved = app.harness().storage.upsert_workspace(&input).await?.into_ref_dto();
    app.workspace_registered(&user.id, &saved, body.init_git);
    Ok(Json(saved))
}

async fn warm_workspace<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Json(body): Json<WarmWorkspaceRequest>,
) -> OrchResult<(StatusCode, Json<OkResponseDto>)> {
    let uri = body.workspace_uri.trim().to_string();
    assert_workspace_access(&*app, &user.id, &uri).await?;
    tokio::spawn(async move {
        if let Err(err) = app.warm_workspace(&user.id, &uri).await
            && err.reportable()
        {
            app.report_error(&err, &format!("warmWorkspace:{uri}"));
        }
    });
    Ok((StatusCode::ACCEPTED, Json(OkResponseDto::default())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceUriQuery {
    workspace_uri: String,
}

async fn delete_workspace<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Query(query): Query<WorkspaceUriQuery>,
) -> OrchResult<Json<OkResponseDto>> {
    let uri = query.workspace_uri.trim();
    if uri.is_empty() || is_default_workspace(uri) {
        return Err(OrchError::bad_request("The default workspace cannot be deleted."));
    }
    let harness = app.harness();
    let existing = harness
        .storage
        .get_workspace(&user.id, uri)
        .await?
        .ok_or_else(|| OrchError::not_found(format!("Workspace not found: {uri}")))?;

    harness.cancel_runs_for_workspace(&user.id, uri).await;
    app.delete_workspace(&user.id, uri, existing.sandbox_id.as_deref()).await?;
    if !harness.storage.delete_workspace(&user.id, uri).await? {
        return Err(OrchError::not_found(format!("Workspace not found: {uri}")));
    }
    harness.events.publish(
        &user.id,
        UserEventPayload::WorkspaceDeleted {
            workspace_uri: uri.to_string(),
        },
    );
    Ok(Json(OkResponseDto::default()))
}

async fn list_threads<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
) -> OrchResult<Json<Vec<ThreadSummaryDto>>> {
    let rows = app.harness().storage.list_threads(&user.id).await?;
    Ok(Json(rows.iter().map(|t| t.to_summary_dto()).collect()))
}

async fn create_thread<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Json(body): Json<CreateThreadRequestDto>,
) -> OrchResult<Json<ThreadSummaryDto>> {
    Ok(Json(app.harness().create_thread(&user.id, body).await?))
}

async fn get_thread<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Path(id): Path<String>,
) -> OrchResult<Json<ThreadSnapshotResponseDto>> {
    Ok(Json(app.harness().get_thread_snapshot(&user.id, &id).await?))
}

async fn update_thread<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Path(id): Path<String>,
    Json(body): Json<UpdateThreadRequestDto>,
) -> OrchResult<Json<ThreadSummaryDto>> {
    Ok(Json(app.harness().update_thread(&user.id, &id, body).await?))
}

async fn delete_thread<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Path(id): Path<String>,
) -> OrchResult<Json<OkResponseDto>> {
    if !app.harness().delete_thread(&user.id, &id).await? {
        return Err(OrchError::not_found(format!("Thread not found: {id}")));
    }
    Ok(Json(OkResponseDto::default()))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadFileDiffQuery {
    path: String,
}

async fn get_thread_file_diff<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Path(id): Path<String>,
    Query(query): Query<ThreadFileDiffQuery>,
) -> OrchResult<Json<FileDiffResponseDto>> {
    Ok(Json(
        app.harness()
            .get_thread_file_diff(&user.id, &id, &query.path)
            .await?,
    ))
}

async fn start_run<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Path(id): Path<String>,
    Json(body): Json<SendPromptRequestDto>,
) -> OrchResult<Json<StartRunResponseDto>> {
    Ok(Json(app.harness().start_run(&user.id, &id, body).await?))
}

async fn steer_run<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Path(id): Path<String>,
    Json(body): Json<SteerRunRequestDto>,
) -> OrchResult<Json<OkResponseDto>> {
    app.harness().steer(&user.id, &id, body)?;
    Ok(Json(OkResponseDto::default()))
}

async fn cancel_run<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Path(id): Path<String>,
) -> OrchResult<Json<OkResponseDto>> {
    if !app.harness().cancel_run(&user.id, &id).await? {
        return Err(OrchError::not_found(format!("Run not found: {id}")));
    }
    Ok(Json(OkResponseDto::default()))
}

async fn respond_interaction<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Extension(method): Extension<AuthMethod>,
    Path(id): Path<String>,
    Json(body): Json<RespondInteractionRequestDto>,
) -> OrchResult<Json<InteractionDto>> {
    let response = InteractionResponse {
        decision: body.decision,
        answer: body.answer,
        via_action_token: method == AuthMethod::ActionToken,
    };
    Ok(Json(app.harness().respond_interaction(&user.id, &id, response).await?))
}

async fn list_tool_policies<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
) -> OrchResult<Json<Vec<ToolPolicyDto>>> {
    Ok(Json(app.harness().storage.list_tool_policies(&user.id).await?))
}

async fn delete_tool_policy<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Path(id): Path<String>,
) -> OrchResult<Json<OkResponseDto>> {
    if !app.harness().storage.delete_tool_policy(&user.id, &id).await? {
        return Err(OrchError::not_found(format!("Tool policy not found: {id}")));
    }
    Ok(Json(OkResponseDto::default()))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListFilesQuery {
    workspace_uri: String,
    #[serde(default)]
    dir: Option<String>,
}

/// Without `dir`: the recursive file index. With `dir`: that directory's direct children.
async fn list_files<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Query(query): Query<ListFilesQuery>,
) -> OrchResult<Json<FileListResponseDto>> {
    assert_workspace_access(&*app, &user.id, &query.workspace_uri).await?;
    let driver = app
        .harness()
        .hooks
        .resolve_execution_driver(&user.id, &query.workspace_uri)
        .await?;
    let depth = if query.dir.is_some() { 1 } else { FILE_INDEX_DEPTH };
    let list = driver.list_dir(query.dir.as_deref(), depth, MAX_DIR_ENTRIES).await?;
    Ok(Json(FileListResponseDto {
        workspace_uri: query.workspace_uri,
        entries: list.entries,
        truncated: list.truncated,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadFileContentQuery {
    workspace_uri: String,
    path: String,
    #[serde(default)]
    raw: bool,
}

async fn read_file_content<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Query(query): Query<ReadFileContentQuery>,
) -> OrchResult<Response> {
    assert_workspace_access(&*app, &user.id, &query.workspace_uri).await?;
    let driver = app
        .harness()
        .hooks
        .resolve_execution_driver(&user.id, &query.workspace_uri)
        .await?;
    if !query.raw {
        let content: FileContentResponseDto = driver.read_file_content(&query.path).await?;
        return Ok(Json(content).into_response());
    }
    let file = driver.read_file_bytes(&query.path).await?;
    let mut resp = file.bytes.into_response();
    let headers = resp.headers_mut();
    if let Ok(mime) = HeaderValue::from_str(&file.mime) {
        headers.insert(header::CONTENT_TYPE, mime);
    }
    // Workspace files are untrusted: never sniff or execute them in the API origin.
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("sandbox"));
    Ok(resp)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchFilesQuery {
    workspace_uri: String,
    query: String,
}

async fn search_files<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    Query(query): Query<SearchFilesQuery>,
) -> OrchResult<Json<FileSearchResponseDto>> {
    if query.query.trim().is_empty() {
        return Err(OrchError::bad_request("query must not be empty"));
    }
    assert_workspace_access(&*app, &user.id, &query.workspace_uri).await?;
    let driver = app
        .harness()
        .hooks
        .resolve_execution_driver(&user.id, &query.workspace_uri)
        .await?;
    let res = driver.search_files(&query.query).await?;
    Ok(Json(FileSearchResponseDto {
        matches: res.matches,
        truncated: res.truncated,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EventsStreamQuery {
    #[serde(default)]
    workspace_uri: Option<String>,
}

/// One user's SSE connection: replay first, then live events, heartbeats and resync signals.
struct EventStream {
    user_id: String,
    events: Arc<UserEventHub>,
    pending: VecDeque<Arc<SerializedEvent>>,
    rx: broadcast::Receiver<Arc<SerializedEvent>>,
    heartbeat: tokio::time::Interval,
    shutdown: CancellationToken,
    _watcher: Option<WatcherGuard>,
}

fn to_sse(event: &SerializedEvent) -> Event {
    Event::default()
        .event(event.name)
        .id(event.seq.to_string())
        .data(&event.json)
}

impl EventStream {
    async fn next_event(&mut self) -> Option<Event> {
        if let Some(event) = self.pending.pop_front() {
            return Some(to_sse(&event));
        }
        loop {
            let signal = tokio::select! {
                biased;
                () = self.shutdown.cancelled() => return None,
                received = self.rx.recv() => match received {
                    Ok(event) => return Some(to_sse(&event)),
                    // The client missed events that are gone from the channel; it must refetch.
                    Err(RecvError::Lagged(_)) => UserEventPayload::ResyncRequired,
                    Err(RecvError::Closed) => return None,
                },
                _ = self.heartbeat.tick() => UserEventPayload::Heartbeat,
            };
            if let Some(event) = self.events.connection_event(&self.user_id, signal) {
                return Some(to_sse(&event));
            }
        }
    }
}

async fn events_stream<A: OrchHttpHost>(
    State(app): State<Arc<A>>,
    Extension(user): Extension<AuthUserDto>,
    headers: HeaderMap,
    Query(query): Query<EventsStreamQuery>,
) -> OrchResult<Response> {
    let watcher = match query.workspace_uri.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(uri) => {
            assert_workspace_access(&*app, &user.id, uri).await?;
            app.watch_workspace(&user.id, uri)?
        }
        None => None,
    };
    let last_seq = headers
        .get("last-event-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok());

    let events = Arc::clone(&app.harness().events);
    let subscription = events.subscribe(&user.id, last_seq);
    let mut pending: VecDeque<Arc<SerializedEvent>> = subscription.replay.into();
    if subscription.resync_required
        && let Some(resync) = events.connection_event(&user.id, UserEventPayload::ResyncRequired)
    {
        pending.push_front(resync);
    }
    let period = Duration::from_secs(STREAM_KEEPALIVE_SECS);
    let state = EventStream {
        user_id: user.id,
        events,
        pending,
        rx: subscription.rx,
        heartbeat: tokio::time::interval_at(tokio::time::Instant::now() + period, period),
        shutdown: app.shutdown().clone(),
        _watcher: watcher,
    };
    let stream = futures_util::stream::unfold(state, |mut s| async move {
        let event = s.next_event().await?;
        Some((Ok::<_, Infallible>(event), s))
    });

    let mut resp = Sse::new(stream).into_response();
    resp.headers_mut()
        .insert(HeaderName::from_static("x-accel-buffering"), HeaderValue::from_static("no"));
    Ok(resp)
}
