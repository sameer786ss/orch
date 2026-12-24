use std::convert::Infallible;
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use axum::body::{Body, to_bytes};
use axum::extract::{DefaultBodyLimit, FromRequestParts, Path, Query, Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Extension, Json, Router};
use orch_exec::{ExecBackend, WatcherGuard};
use orch_harness::{HarnessGatewayClient, HarnessRuntimeHooks, OrchHarness};
use orch_protocol::{
    AuthUserDto, BootstrapResponseDto, BudgetStatusDto, CLOUD_DEFAULT_WORKSPACE,
    ClientLimitsDto, CreateThreadRequestDto, DEFAULT_MODEL_ID, DEFAULT_THINKING_LEVEL,
    FileContentResponseDto, FileListResponseDto, FileSearchResponseDto, HealthResponseDto,
    HealthStatus, InteractionDto, InteractionStatus, LOCAL_DEFAULT_WORKSPACE,
    MAX_ATTACHMENT_SOURCE_BYTES, MAX_ATTACHMENT_TOTAL_BYTES, ORCH_VERSION, OkResponseDto,
    OrchError, OrchResult, RASTER_EXTENSIONS, RegisterWorkspaceRequestDto,
    RespondInteractionRequestDto, RunInfoDto, STREAM_KEEPALIVE_SECS, SendPromptRequestDto,
    StartRunResponseDto, SteerRunRequestDto, ThreadSnapshotResponseDto, ThreadSummaryDto,
    ToolPolicyDto, UpdateThreadRequestDto, UserEventDto, WarmWorkspaceRequest, WorkspaceRefDto,
    build_openapi_document, is_valid_model_id, to_model_option_dtos,
};
use orch_storage::{InteractionResolution, StoredThreadRecord, StoredWorkspaceRecord, ThreadPatch};
use serde::Deserialize;
use serde_json::Value;
use tokio::sync::mpsc;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::wrappers::errors::BroadcastStreamRecvError;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::trace::TraceLayer;
use utoipa_axum::router::OpenApiRouter;

const MAX_PENDING_SSE_WRITES: usize = 500;
const MAX_REQUEST_BODY_BYTES: usize = 30 * 1024 * 1024;

/// Native Axum extractor for authenticated `AuthUserDto`.
#[derive(Debug, Clone)]
pub struct AuthUser(pub AuthUserDto);

impl<S> FromRequestParts<S> for AuthUser
where
    S: Send + Sync,
{
    type Rejection = OrchError;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        parts
            .extensions
            .get::<AuthUserDto>()
            .cloned()
            .map(AuthUser)
            .ok_or_else(|| OrchError::unauthenticated("Unauthorized"))
    }
}

pub trait OrchHttpHost: Send + Sync + 'static {
    fn is_draining(&self) -> bool;

    fn is_public_path(&self, _path: &str) -> bool {
        false
    }

    fn authenticate(&self, parts: &Parts) -> impl Future<Output = OrchResult<AuthUserDto>> + Send;

    fn verify_interaction_action_token(
        &self,
        _interaction_id: &str,
        _token: &str,
    ) -> Option<AuthUserDto> {
        None
    }

    fn get_budget(&self, user_id: &str) -> impl Future<Output = OrchResult<BudgetStatusDto>> + Send;

    fn register_workspace(
        &self,
        user_id: &str,
        body: RegisterWorkspaceRequestDto,
    ) -> impl Future<Output = OrchResult<WorkspaceRefDto>> + Send;

    fn after_workspace_registered(
        &self,
        _user_id: &str,
        _saved: &WorkspaceRefDto,
        _body: &RegisterWorkspaceRequestDto,
    ) {
    }

    fn warm_workspace(
        &self,
        _user_id: &str,
        _workspace_uri: &str,
    ) -> impl Future<Output = OrchResult<()>> + Send {
        async { Ok(()) }
    }

    fn delete_workspace(
        &self,
        _user_id: &str,
        _workspace_uri: &str,
        _sandbox_id: Option<&str>,
    ) -> impl Future<Output = OrchResult<()>> + Send {
        async { Ok(()) }
    }

    fn resolve_driver(
        &self,
        user_id: &str,
        workspace_uri: &str,
    ) -> impl Future<Output = OrchResult<ExecBackend>> + Send;

    fn vapid_public_key(&self) -> Option<&str> {
        None
    }

    fn on_user_events_subscribe(
        &self,
        _user_id: &str,
        _workspace_uri: Option<&str>,
    ) -> Option<WatcherGuard> {
        None
    }

    fn on_unhandled_error(&self, _err: &OrchError, _context: &str) {}
}

pub struct OrchHttpState<H, G, Host> {
    pub harness: Arc<OrchHarness<H, G>>,
    pub host: Arc<Host>,
}

impl<H, G, Host> Clone for OrchHttpState<H, G, Host> {
    fn clone(&self) -> Self {
        Self {
            harness: Arc::clone(&self.harness),
            host: Arc::clone(&self.host),
        }
    }
}

pub fn create_orch_http_router<H, G, Host>(
    harness: Arc<OrchHarness<H, G>>,
    host: Arc<Host>,
    allowed_origins: &[&str],
    public_routes: Option<Router>,
    authed_routes: Option<Router>,
) -> Router
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    let state = OrchHttpState { harness, host };

    let mut authed_api = OpenApiRouter::new()
        .route("/v1/auth/me", get(handle_auth_me))
        .route("/v1/bootstrap", get(handle_bootstrap::<H, G, Host>))
        .route("/v1/budget", get(handle_budget::<H, G, Host>))
        .route(
            "/v1/workspaces",
            get(handle_list_workspaces::<H, G, Host>)
                .post(handle_register_workspace::<H, G, Host>)
                .delete(handle_delete_workspace::<H, G, Host>),
        )
        .route(
            "/v1/workspaces/warm",
            post(handle_warm_workspace::<H, G, Host>),
        )
        .route(
            "/v1/threads",
            get(handle_list_threads::<H, G, Host>).post(handle_create_thread::<H, G, Host>),
        )
        .route(
            "/v1/threads/{id}",
            get(handle_get_thread::<H, G, Host>)
                .patch(handle_update_thread::<H, G, Host>)
                .delete(handle_delete_thread::<H, G, Host>),
        )
        .route("/v1/threads/{id}/runs", post(handle_start_run::<H, G, Host>))
        .route(
            "/v1/threads/{id}/steer",
            post(handle_steer_run::<H, G, Host>),
        )
        .route("/v1/runs/{id}/cancel", post(handle_cancel_run::<H, G, Host>))
        .route(
            "/v1/interactions/{id}/respond",
            post(handle_respond_interaction::<H, G, Host>),
        )
        .route(
            "/v1/policies",
            get(handle_list_tool_policies::<H, G, Host>),
        )
        .route(
            "/v1/policies/{id}",
            delete(handle_delete_tool_policy::<H, G, Host>),
        )
        .route("/v1/files", get(handle_list_files::<H, G, Host>))
        .route(
            "/v1/files/content",
            get(handle_read_file_content::<H, G, Host>),
        )
        .route("/v1/files/search", get(handle_search_files::<H, G, Host>))
        .route("/v1/events", get(handle_events_stream::<H, G, Host>))
        .with_state(state.clone());

    if let Some(extra_authed) = authed_routes {
        authed_api = authed_api.merge(OpenApiRouter::from(extra_authed));
    }

    let (authed_router, _) = authed_api.split_for_parts();
    let v1_router = authed_router
        .layer(middleware::from_fn_with_state(
            state.clone(),
            v1_guard_middleware::<H, G, Host>,
        ));

    let mut root_openapi = OpenApiRouter::with_openapi(build_openapi_document())
        .route("/health", get(handle_health::<H, G, Host>))
        .route("/openapi.json", get(handle_openapi_json))
        .with_state(state);

    if let Some(extra_public) = public_routes {
        root_openapi = root_openapi.merge(OpenApiRouter::from(extra_public));
    }

    let cors = build_cors_layer(allowed_origins);

    let (root_router, _) = root_openapi.split_for_parts();
    root_router
        .merge(v1_router)
        .layer(DefaultBodyLimit::max(MAX_REQUEST_BODY_BYTES))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
}

fn build_cors_layer(allowed_origins: &[&str]) -> CorsLayer {
    let parsed_origins: Vec<HeaderValue> = allowed_origins
        .iter()
        .filter_map(|o| HeaderValue::from_str(o).ok())
        .collect();

    let origin_rule = if parsed_origins.is_empty() {
        AllowOrigin::predicate(|origin, _| {
            origin.to_str().is_ok_and(|s| {
                s.starts_with("http://localhost:")
                    || s.starts_with("http://127.0.0.1:")
                    || s == "tauri://localhost"
                    || s == "http://tauri.localhost"
                    || s == "https://tauri.localhost"
            })
        })
    } else {
        AllowOrigin::list(parsed_origins)
    };

    CorsLayer::new()
        .allow_origin(origin_rule)
        .allow_credentials(true)
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            header::ACCEPT,
            HeaderName::from_static("last-event-id"),
            HeaderName::from_static("sentry-trace"),
            HeaderName::from_static("baggage"),
        ])
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .max_age(Duration::from_secs(86_400))
}

async fn v1_guard_middleware<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    req: Request,
    next: Next,
) -> Response
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    let (mut parts, body) = req.into_parts();
    let path = parts.uri.path().to_string();
    let method = parts.method.clone();

    if let Some(cl_val) = parts
        .headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .and_then(|s| s.parse::<usize>().ok())
        && cl_val > MAX_REQUEST_BODY_BYTES
    {
        return OrchError::payload_too_large("Request body exceeds maximum allowed size.")
            .into_response();
    }

    if state.host.is_draining() {
        let allow_during_drain = method == Method::POST
            && (is_cancel_run_path(&path)
                || is_interaction_respond_path(&path).is_some()
                || path == "/v1/auth/logout");
        if !allow_during_drain {
            return OrchError::unavailable("Server is restarting, please retry shortly")
                .into_response();
        }
    }

    if state.host.is_public_path(&path) {
        return next.run(Request::from_parts(parts, body)).await;
    }

    // Check signed interaction actionToken for background notification quick-actions
    if method == Method::POST
        && let Some(interaction_id) = is_interaction_respond_path(&path)
        && parts
            .headers
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|ct| ct.to_ascii_lowercase().contains("application/json"))
    {
        let Ok(bytes) = to_bytes(body, MAX_REQUEST_BODY_BYTES).await else {
            return OrchError::payload_too_large("Request body exceeds maximum allowed size.")
                .into_response();
        };
        if let Ok(parsed) = serde_json::from_slice::<Value>(&bytes)
            && let Some(action_token) = parsed.get("actionToken").and_then(Value::as_str)
            && let Some(token_user) = state
                .host
                .verify_interaction_action_token(interaction_id, action_token)
            && let Ok(Some(rec)) = state.harness.storage.get_interaction(interaction_id).await
            && rec.user_id == token_user.id
            && rec.interaction.status() == InteractionStatus::Pending
        {
            parts.extensions.insert(token_user);
            return next
                .run(Request::from_parts(parts, Body::from(bytes)))
                .await;
        }
        // Not an actionToken request; continue with standard auth using buffered body
        return match state.host.authenticate(&parts).await {
            Ok(user) => {
                parts.extensions.insert(user);
                next.run(Request::from_parts(parts, Body::from(bytes)))
                    .await
            }
            Err(err) => {
                if err.reportable() {
                    state
                        .host
                        .on_unhandled_error(&err, &format!("{method} {path}"));
                }
                err.into_response()
            }
        };
    }

    match state.host.authenticate(&parts).await {
        Ok(user) => {
            parts.extensions.insert(user);
            next.run(Request::from_parts(parts, body)).await
        }
        Err(err) => {
            if err.reportable() {
                state
                    .host
                    .on_unhandled_error(&err, &format!("{method} {path}"));
            }
            err.into_response()
        }
    }
}

fn is_cancel_run_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/v1/runs/") else {
        return false;
    };
    let Some(id) = rest.strip_suffix("/cancel") else {
        return false;
    };
    !id.is_empty() && !id.contains('/')
}

fn is_interaction_respond_path(path: &str) -> Option<&str> {
    let rest = path.strip_prefix("/v1/interactions/")?;
    let id = rest.strip_suffix("/respond")?;
    if !id.is_empty() && !id.contains('/') {
        Some(id)
    } else {
        None
    }
}

async fn assert_workspace_access<H, G, Host>(
    state: &OrchHttpState<H, G, Host>,
    user_id: &str,
    workspace_uri: &str,
) -> OrchResult<()>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    let uri = workspace_uri.trim();
    if uri.is_empty() {
        return Err(OrchError::bad_request("workspaceUri must not be empty"));
    }
    if uri == CLOUD_DEFAULT_WORKSPACE || uri == LOCAL_DEFAULT_WORKSPACE {
        return Ok(());
    }
    let existing = state.harness.storage.get_workspace(user_id, uri).await?;
    if existing.is_none() {
        return Err(OrchError::not_found(format!("Workspace not found: {uri}")));
    }
    Ok(())
}

async fn handle_health<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
) -> Json<HealthResponseDto>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    Json(HealthResponseDto {
        status: if state.host.is_draining() {
            HealthStatus::Draining
        } else {
            HealthStatus::Ok
        },
        version: ORCH_VERSION.to_string(),
        node: "rust-1.100".to_string(),
    })
}

async fn handle_openapi_json() -> Json<utoipa::openapi::OpenApi> {
    Json(build_openapi_document())
}

async fn handle_auth_me(Extension(user): Extension<AuthUserDto>) -> Json<AuthUserDto> {
    Json(user)
}

async fn handle_bootstrap<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
) -> OrchResult<Json<BootstrapResponseDto>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    let (threads, workspaces) = tokio::try_join!(
        state.harness.storage.list_threads(&user.id),
        state.harness.storage.list_workspaces(&user.id)
    )?;

    Ok(Json(BootstrapResponseDto {
        user,
        models: to_model_option_dtos(),
        limits: ClientLimitsDto {
            max_attachment_total_bytes: MAX_ATTACHMENT_TOTAL_BYTES as i64,
            max_attachment_file_bytes: MAX_ATTACHMENT_SOURCE_BYTES as i64,
            image_extensions: RASTER_EXTENSIONS
                .iter()
                .map(|s| (*s).to_string())
                .collect(),
        },
        threads: threads
            .into_iter()
            .map(StoredThreadRecord::into_summary_dto)
            .collect(),
        workspaces: workspaces
            .into_iter()
            .map(StoredWorkspaceRecord::into_ref_dto)
            .collect(),
        vapid_public_key: state.host.vapid_public_key().map(ToOwned::to_owned),
    }))
}

async fn handle_budget<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
) -> OrchResult<Json<BudgetStatusDto>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    Ok(Json(state.host.get_budget(&user.id).await?))
}

async fn handle_list_workspaces<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
) -> OrchResult<Json<Vec<WorkspaceRefDto>>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    let list = state.harness.storage.list_workspaces(&user.id).await?;
    Ok(Json(
        list.into_iter()
            .map(StoredWorkspaceRecord::into_ref_dto)
            .collect(),
    ))
}

async fn handle_register_workspace<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    Json(body): Json<RegisterWorkspaceRequestDto>,
) -> OrchResult<Json<WorkspaceRefDto>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    if body.label.trim().is_empty() || body.label.len() > 200 {
        return Err(OrchError::bad_request(
            "Workspace label must be 1-200 characters",
        ));
    }
    let ws = state.host.register_workspace(&user.id, body.clone()).await?;
    let saved = state
        .harness
        .storage
        .upsert_workspace(orch_storage::UpsertWorkspaceInput {
            user_id: user.id.clone(),
            workspace_uri: ws.workspace_uri,
            label: ws.label,
            repo_url: ws.repo_url,
            sandbox_id: None,
        })
        .await?;
    let dto = saved.into_ref_dto();
    state
        .host
        .after_workspace_registered(&user.id, &dto, &body);
    Ok(Json(dto))
}

async fn handle_warm_workspace<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    Json(body): Json<WarmWorkspaceRequest>,
) -> OrchResult<(StatusCode, Json<OkResponseDto>)>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    assert_workspace_access(&state, &user.id, &body.workspace_uri).await?;
    let state_bg = state.clone();
    let uid = user.id;
    let uri = body.workspace_uri;
    tokio::spawn(async move {
        if let Err(err) = state_bg.host.warm_workspace(&uid, &uri).await {
            state_bg.host.on_unhandled_error(&err, "warmWorkspace");
        }
    });
    Ok((StatusCode::ACCEPTED, Json(OkResponseDto::default())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceUriQuery {
    workspace_uri: String,
}

async fn handle_delete_workspace<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    Query(query): Query<WorkspaceUriQuery>,
) -> OrchResult<Json<OkResponseDto>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    let uri = query.workspace_uri.trim().to_string();
    if uri.is_empty() || uri == CLOUD_DEFAULT_WORKSPACE || uri == LOCAL_DEFAULT_WORKSPACE {
        return Err(OrchError::bad_request(
            "The default workspace cannot be deleted.",
        ));
    }
    let existing = state
        .harness
        .storage
        .get_workspace(&user.id, &uri)
        .await?
        .ok_or_else(|| OrchError::not_found(format!("Workspace not found: {uri}")))?;

    state
        .harness
        .cancel_runs_for_workspace(&user.id, &uri)
        .await;
    state
        .host
        .delete_workspace(&user.id, &uri, existing.sandbox_id.as_deref())
        .await?;
    let ok = state
        .harness
        .storage
        .delete_workspace(&user.id, &uri)
        .await?;
    if !ok {
        return Err(OrchError::not_found(format!("Workspace not found: {uri}")));
    }
    let uri_ev = uri;
    state.harness.events.publish_user(&user.id, |seq| {
        UserEventDto::WorkspaceDeleted {
            seq,
            workspace_uri: uri_ev,
        }
    });
    Ok(Json(OkResponseDto::default()))
}

async fn handle_list_threads<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
) -> OrchResult<Json<Vec<ThreadSummaryDto>>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    let rows = state.harness.storage.list_threads(&user.id).await?;
    Ok(Json(
        rows.into_iter()
            .map(StoredThreadRecord::into_summary_dto)
            .collect(),
    ))
}

async fn handle_create_thread<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    Json(mut body): Json<CreateThreadRequestDto>,
) -> OrchResult<Json<ThreadSummaryDto>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    if body.model_id.is_none() {
        body.model_id = Some(DEFAULT_MODEL_ID.to_string());
    }
    if body.thinking_level.is_none() {
        body.thinking_level = Some(DEFAULT_THINKING_LEVEL);
    }
    let created = state.harness.create_thread(&user.id, body).await?;
    Ok(Json(created))
}

async fn handle_get_thread<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> OrchResult<Json<ThreadSnapshotResponseDto>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    Ok(Json(
        state.harness.get_thread_snapshot(&user.id, &id).await?,
    ))
}

async fn handle_update_thread<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateThreadRequestDto>,
) -> OrchResult<Json<ThreadSummaryDto>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    if let Some(ref model_id) = body.model_id
        && !is_valid_model_id(Some(model_id))
    {
        return Err(OrchError::bad_request(format!(
            "Unsupported model: {model_id}"
        )));
    }
    let updated = state
        .harness
        .storage
        .update_thread(
            &user.id,
            &id,
            ThreadPatch {
                title: body.title,
                model_id: body.model_id,
                thinking_level: body.thinking_level,
                ..Default::default()
            },
        )
        .await?
        .ok_or_else(|| OrchError::not_found(format!("Thread not found: {id}")))?;
    let dto = updated.into_summary_dto();
    let dto_ev = dto.clone();
    state.harness.events.publish_user(&user.id, |seq| {
        UserEventDto::ThreadUpdated {
            seq,
            thread: dto_ev,
        }
    });
    Ok(Json(dto))
}

async fn handle_delete_thread<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> OrchResult<Json<OkResponseDto>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    let ok = state.harness.delete_thread(&user.id, &id).await?;
    if !ok {
        return Err(OrchError::not_found(format!("Thread not found: {id}")));
    }
    Ok(Json(OkResponseDto::default()))
}

async fn handle_start_run<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(body): Json<SendPromptRequestDto>,
) -> OrchResult<Json<StartRunResponseDto>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    if body.text.trim().is_empty() && body.attachments.is_empty() {
        return Err(OrchError::bad_request(
            "Prompt must include text or at least one attachment.",
        ));
    }
    let res = state.harness.start_run(&user.id, &id, body).await?;
    Ok(Json(res))
}

async fn handle_steer_run<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(body): Json<SteerRunRequestDto>,
) -> OrchResult<Json<OkResponseDto>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    if body.text.trim().is_empty() {
        return Err(OrchError::bad_request("Steering text must not be empty."));
    }
    state.harness.steer_thread(&user.id, &id, body)?;
    Ok(Json(OkResponseDto::default()))
}

async fn handle_cancel_run<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> OrchResult<Json<OkResponseDto>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    let ok = state.harness.cancel_run(&user.id, &id).await?;
    if !ok {
        return Err(OrchError::not_found(format!("Run not found: {id}")));
    }
    Ok(Json(OkResponseDto::default()))
}

async fn handle_respond_interaction<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(body): Json<RespondInteractionRequestDto>,
) -> OrchResult<Json<InteractionDto>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    let has_decision = body.decision.is_some();
    let has_answer = body
        .answer
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    if has_decision == has_answer {
        return Err(OrchError::bad_request(
            "Provide exactly one of decision or non-empty answer.",
        ));
    }
    let res = state
        .harness
        .respond_interaction(
            &user.id,
            &id,
            InteractionResolution {
                decision: body.decision,
                answer: body.answer,
            },
        )
        .await?;
    Ok(Json(res))
}

async fn handle_list_tool_policies<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
) -> OrchResult<Json<Vec<ToolPolicyDto>>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    Ok(Json(
        state.harness.storage.list_tool_policies(&user.id).await?,
    ))
}

async fn handle_delete_tool_policy<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> OrchResult<Json<OkResponseDto>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    let ok = state
        .harness
        .storage
        .delete_tool_policy(&user.id, &id)
        .await?;
    if !ok {
        return Err(OrchError::not_found(format!(
            "Tool policy not found: {id}"
        )));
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

async fn handle_list_files<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    Query(query): Query<ListFilesQuery>,
) -> OrchResult<Json<FileListResponseDto>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    assert_workspace_access(&state, &user.id, &query.workspace_uri).await?;
    let driver = state
        .host
        .resolve_driver(&user.id, &query.workspace_uri)
        .await?;
    let list = driver.list_files(query.dir.as_deref()).await?;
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
    raw: Option<bool>,
}

async fn handle_read_file_content<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    Query(query): Query<ReadFileContentQuery>,
) -> OrchResult<Response>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    assert_workspace_access(&state, &user.id, &query.workspace_uri).await?;
    let driver = state
        .host
        .resolve_driver(&user.id, &query.workspace_uri)
        .await?;
    if query.raw == Some(true) {
        let res = driver.read_file_bytes(&query.path).await?;
        let mut resp = res.bytes.into_response();
        if let Ok(ct) = HeaderValue::from_str(&res.mime) {
            resp.headers_mut().insert(header::CONTENT_TYPE, ct);
        }
        return Ok(resp);
    }
    let content: FileContentResponseDto = driver.read_file_content(&query.path).await?;
    Ok(Json(content).into_response())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchFilesQuery {
    workspace_uri: String,
    query: String,
}

async fn handle_search_files<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    Query(query): Query<SearchFilesQuery>,
) -> OrchResult<Json<FileSearchResponseDto>>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    if query.query.trim().is_empty() {
        return Err(OrchError::bad_request("query must not be empty"));
    }
    assert_workspace_access(&state, &user.id, &query.workspace_uri).await?;
    let driver = state
        .host
        .resolve_driver(&user.id, &query.workspace_uri)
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

async fn handle_events_stream<H, G, Host>(
    State(state): State<OrchHttpState<H, G, Host>>,
    AuthUser(user): AuthUser,
    headers: HeaderMap,
    Query(query): Query<EventsStreamQuery>,
) -> OrchResult<Response>
where
    H: HarnessRuntimeHooks,
    G: HarnessGatewayClient + 'static,
    Host: OrchHttpHost,
{
    if state.host.is_draining() {
        return Err(OrchError::unavailable(
            "Server is restarting, please reconnect",
        ));
    }

    let last_seq = headers
        .get("last-event-id")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);

    let subscription = state
        .harness
        .events
        .subscribe_with_replay(&user.id, last_seq);
    let watcher_guard = state
        .host
        .on_user_events_subscribe(&user.id, query.workspace_uri.as_deref());

    let (tx, rx) = mpsc::channel::<Result<Event, Infallible>>(MAX_PENDING_SSE_WRITES);
    let events_hub = Arc::clone(&state.harness.events);
    let uid = user.id;

    tokio::spawn(async move {
        let _keep_watcher = watcher_guard;

        if last_seq > 0 {
            if subscription.replay.resync_required {
                let ev = UserEventDto::ResyncRequired {
                    seq: subscription.replay.current_seq,
                };
                if let Some(sse) = encode_sse_event(&ev)
                    && tx.send(Ok(sse)).await.is_err()
                {
                    return;
                }
            } else {
                for ev in subscription.replay.events {
                    if let Some(sse) = encode_sse_event(&ev)
                        && tx.send(Ok(sse)).await.is_err()
                    {
                        return;
                    }
                }
            }
        }

        let mut bcast = BroadcastStream::new(subscription.rx);
        let mut keepalive_tick =
            tokio::time::interval(Duration::from_secs(STREAM_KEEPALIVE_SECS));
        keepalive_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let _ = keepalive_tick.tick().await;

        loop {
            tokio::select! {
                _ = tx.closed() => break,
                _ = keepalive_tick.tick() => {
                    let hb = UserEventDto::Heartbeat {
                        seq: events_hub.current_seq(&uid),
                    };
                    if let Some(sse) = encode_sse_event(&hb)
                        && tx.try_send(Ok(sse)).is_err()
                    {
                        break;
                    }
                }
                item = tokio_stream::StreamExt::next(&mut bcast) => {
                    match item {
                        Some(Ok(ev)) => {
                            if let Some(sse) = encode_sse_event(&ev)
                                && tx.try_send(Ok(sse)).is_err()
                            {
                                break;
                            }
                        }
                        Some(Err(BroadcastStreamRecvError::Lagged(_))) => {
                            let resync = UserEventDto::ResyncRequired {
                                seq: events_hub.current_seq(&uid),
                            };
                            if let Some(sse) = encode_sse_event(&resync)
                                && tx.try_send(Ok(sse)).is_err()
                            {
                                break;
                            }
                        }
                        None => break,
                    }
                }
            }
        }
    });

    let stream = tokio_stream::wrappers::ReceiverStream::new(rx);
    let sse = Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(STREAM_KEEPALIVE_SECS))
            .text("heartbeat"),
    );

    let mut resp = sse.into_response();
    resp.headers_mut()
        .insert("X-Accel-Buffering", HeaderValue::from_static("no"));
    Ok(resp)
}

fn encode_sse_event(ev: &UserEventDto) -> Option<Event> {
    let data = serde_json::to_string(ev).ok()?;
    Some(
        Event::default()
            .event(ev.event_name())
            .id(ev.seq().to_string())
            .data(data),
    )
}

// Re-export RunInfoDto to avoid unused import warning if needed
const _: Option<RunInfoDto> = None;
