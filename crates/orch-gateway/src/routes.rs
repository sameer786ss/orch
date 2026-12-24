use axum::extract::{Extension, Path, State};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use orch_protocol::{
    AuthExchangeRequest, AuthExchangeResponseDto, AuthHandoffRequest, AuthHandoffResponse,
    AuthSessionResponseDto, AuthUserDto, ComposioConnectRequestDto, ComposioConnectResponseDto,
    ComposioExecuteResponseDto, ComposioMetaExecuteRequestDto, ComposioMetaToolsResponseDto,
    ComposioToolkitsResponseDto, GatewayChatCompletionsRequestDto, OkResponseDto, OrchResult,
    PushRegisterRequestDto, TranscribeTokenResponseDto, WebSearchArgsDto, WebSearchResponseDto,
};

use crate::auth::{CloudAuthService, SESSION_COOKIE_DOMAIN, SESSION_COOKIE_NAME};
use crate::gateways::CloudGateways;
use crate::push::CloudPushService;

pub const GATEWAY_PUBLIC_PATHS: &[&str] = &[
    "/v1/auth/exchange",
    "/v1/auth/logout",
    "/v1/auth/abandon",
];

#[derive(Clone)]
pub struct GatewayModuleState {
    pub auth: CloudAuthService,
    pub gateways: CloudGateways,
    pub push: CloudPushService,
}

pub fn gateway_public_router(state: GatewayModuleState) -> Router {
    Router::new()
        .route("/v1/auth/exchange", post(handle_auth_exchange))
        .route("/v1/auth/logout", post(handle_auth_logout))
        .route("/v1/auth/abandon", post(handle_auth_abandon))
        .with_state(state)
}

pub fn gateway_authed_router(state: GatewayModuleState) -> Router {
    Router::new()
        .route("/v1/auth/session", post(handle_auth_session))
        .route("/v1/auth/handoff", post(handle_auth_handoff))
        .route("/v1/push/register", post(handle_push_register))
        .route(
            "/v1/gateway/transcribe/token",
            post(handle_transcribe_token),
        )
        .route("/v1/gateway/web-search", post(handle_web_search))
        .route(
            "/v1/gateway/composio/toolkits",
            get(handle_composio_toolkits),
        )
        .route(
            "/v1/gateway/composio/meta-tools",
            post(handle_composio_meta_tools),
        )
        .route(
            "/v1/gateway/composio/meta-execute",
            post(handle_composio_meta_execute),
        )
        .route("/v1/gateway/composio/connect", post(handle_composio_connect))
        .route(
            "/v1/gateway/composio/connections/{id}",
            delete(handle_composio_disconnect),
        )
        .route(
            "/v1/gateway/chat/completions",
            post(handle_gateway_chat_completions),
        )
        .with_state(state)
}

async fn handle_auth_exchange(
    State(state): State<GatewayModuleState>,
    Json(body): Json<AuthExchangeRequest>,
) -> OrchResult<Json<AuthExchangeResponseDto>> {
    let result = state
        .auth
        .exchange_handoff_code(&body.code, &body.code_verifier)
        .await?;
    Ok(Json(result))
}

async fn handle_auth_logout() -> Response {
    let cookie = format!(
        "{SESSION_COOKIE_NAME}=; Domain={SESSION_COOKIE_DOMAIN}; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax"
    );
    let mut resp = Json(OkResponseDto::default()).into_response();
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().insert(header::SET_COOKIE, val);
    }
    resp
}

async fn handle_auth_abandon(
    State(state): State<GatewayModuleState>,
    headers: HeaderMap,
) -> Json<OkResponseDto> {
    let auth_header = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    state.auth.abandon_unverified_account(auth_header).await;
    Json(OkResponseDto::default())
}

async fn handle_auth_session(
    State(state): State<GatewayModuleState>,
    headers: HeaderMap,
) -> OrchResult<Response> {
    let auth_header = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let (cookie_value, max_age_secs, user) = state
        .auth
        .create_web_session_cookie(auth_header)
        .await?;

    let set_cookie = format!(
        "{SESSION_COOKIE_NAME}={cookie_value}; Domain={SESSION_COOKIE_DOMAIN}; Path=/; Max-Age={max_age_secs}; HttpOnly; Secure; SameSite=Lax"
    );
    let mut resp = Json(AuthSessionResponseDto { user }).into_response();
    if let Ok(val) = HeaderValue::from_str(&set_cookie) {
        resp.headers_mut().insert(header::SET_COOKIE, val);
    }
    Ok(resp)
}

async fn handle_auth_handoff(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
    Json(body): Json<AuthHandoffRequest>,
) -> OrchResult<Json<AuthHandoffResponse>> {
    let code = state
        .auth
        .create_handoff_code(&user, &body.code_challenge)
        .await?;
    Ok(Json(AuthHandoffResponse { code }))
}

async fn handle_push_register(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
    Json(body): Json<PushRegisterRequestDto>,
) -> OrchResult<Json<OkResponseDto>> {
    state.push.register(&user.id, body).await?;
    Ok(Json(OkResponseDto::default()))
}

async fn handle_transcribe_token(
    State(state): State<GatewayModuleState>,
) -> OrchResult<Json<TranscribeTokenResponseDto>> {
    Ok(Json(state.gateways.create_transcribe_token().await?))
}

async fn handle_web_search(
    State(state): State<GatewayModuleState>,
    Json(body): Json<WebSearchArgsDto>,
) -> OrchResult<Json<WebSearchResponseDto>> {
    Ok(Json(state.gateways.web_search_impl(body).await?))
}

async fn handle_composio_toolkits(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
) -> OrchResult<Json<ComposioToolkitsResponseDto>> {
    let toolkits = state.gateways.list_toolkits(&user.id).await?;
    Ok(Json(ComposioToolkitsResponseDto { toolkits }))
}

async fn handle_composio_meta_tools(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
) -> OrchResult<Json<ComposioMetaToolsResponseDto>> {
    Ok(Json(
        state
            .gateways
            .get_composio_meta_tools_impl(&user.id)
            .await?,
    ))
}

async fn handle_composio_meta_execute(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
    Json(body): Json<ComposioMetaExecuteRequestDto>,
) -> OrchResult<Json<ComposioExecuteResponseDto>> {
    let res = state
        .gateways
        .execute_composio_meta_tool_impl(&user.id, &body.session_id, &body.tool_name, body.arguments)
        .await?;
    Ok(Json(res))
}

async fn handle_composio_connect(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
    Json(body): Json<ComposioConnectRequestDto>,
) -> OrchResult<Json<ComposioConnectResponseDto>> {
    let res = state
        .gateways
        .connect_toolkit(&user.id, &body.toolkit, body.callback_url.as_deref())
        .await?;
    Ok(Json(res))
}

async fn handle_composio_disconnect(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
    Path(id): Path<String>,
) -> OrchResult<Json<OkResponseDto>> {
    state.gateways.disconnect_connection(&user.id, &id).await?;
    Ok(Json(OkResponseDto::default()))
}

async fn handle_gateway_chat_completions(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
    Json(body): Json<GatewayChatCompletionsRequestDto>,
) -> OrchResult<Response> {
    state
        .gateways
        .proxy_chat_completions(&user.id, body)
        .await
}
