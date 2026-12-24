use axum::extract::{Extension, Path, State};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use orch_protocol::{
    AuthExchangeRequest, AuthExchangeResponseDto, AuthHandoffRequest, AuthHandoffResponse,
    AuthSessionResponseDto, AuthUserDto, ComposioConnectRequestDto, ComposioConnectResponseDto,
    ComposioExecuteResponseDto, ComposioMetaExecuteRequestDto, ComposioMetaToolsResponseDto,
    ComposioToolkitsResponseDto, GatewayChatCompletionsRequestDto, OkResponseDto, OrchError,
    OrchResult, PushRegisterRequestDto, TranscribeTokenResponseDto, WebSearchArgsDto,
    WebSearchResponseDto,
};

use crate::auth::{CloudAuthService, SESSION_COOKIE_DOMAIN, SESSION_COOKIE_MAX_AGE_SECS, SESSION_COOKIE_NAME};
use crate::gateways::CloudGateways;
use crate::push::CloudPushService;

#[derive(Clone)]
pub struct GatewayModuleState {
    pub auth: CloudAuthService,
    pub gateways: CloudGateways,
    pub push: CloudPushService,
}

/// Routes that run without the authentication guard.
pub fn gateway_public_router(state: GatewayModuleState) -> Router {
    Router::new()
        .route("/v1/auth/exchange", post(auth_exchange))
        .route("/v1/auth/logout", post(auth_logout))
        .route("/v1/auth/abandon", post(auth_abandon))
        .with_state(state)
}

/// Routes that expect the host guard to have inserted `Extension<AuthUserDto>`.
pub fn gateway_authed_router(state: GatewayModuleState) -> Router {
    Router::new()
        .route("/v1/auth/session", post(auth_session))
        .route("/v1/auth/handoff", post(auth_handoff))
        .route("/v1/push/register", post(push_register))
        .route("/v1/gateway/transcribe/token", post(transcribe_token))
        .route("/v1/gateway/web-search", post(web_search))
        .route("/v1/gateway/composio/toolkits", get(composio_toolkits))
        .route("/v1/gateway/composio/meta-tools", post(composio_meta_tools))
        .route("/v1/gateway/composio/meta-execute", post(composio_meta_execute))
        .route("/v1/gateway/composio/connect", post(composio_connect))
        .route("/v1/gateway/composio/connections/{id}", delete(composio_disconnect))
        .route("/v1/gateway/chat/completions", post(chat_completions))
        .with_state(state)
}

fn authorization(headers: &HeaderMap) -> &str {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
}

fn with_session_cookie(mut resp: Response, value: &str, max_age_secs: i64) -> OrchResult<Response> {
    let cookie = format!(
        "{SESSION_COOKIE_NAME}={value}; Domain={SESSION_COOKIE_DOMAIN}; Path=/; Max-Age={max_age_secs}; HttpOnly; Secure; SameSite=Lax"
    );
    let header_value = HeaderValue::from_str(&cookie)
        .map_err(|_| OrchError::upstream("Session cookie contains invalid header characters"))?;
    resp.headers_mut().insert(header::SET_COOKIE, header_value);
    Ok(resp)
}

async fn auth_exchange(
    State(state): State<GatewayModuleState>,
    Json(body): Json<AuthExchangeRequest>,
) -> OrchResult<Json<AuthExchangeResponseDto>> {
    Ok(Json(
        state
            .auth
            .exchange_handoff_code(&body.code, &body.code_verifier)
            .await?,
    ))
}

async fn auth_logout() -> OrchResult<Response> {
    with_session_cookie(Json(OkResponseDto::default()).into_response(), "", 0)
}

async fn auth_abandon(
    State(state): State<GatewayModuleState>,
    headers: HeaderMap,
) -> OrchResult<Json<OkResponseDto>> {
    state.auth.abandon_unverified_account(authorization(&headers)).await?;
    Ok(Json(OkResponseDto::default()))
}

/// Mints a web session cookie from the ID token the guard already verified.
async fn auth_session(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
    headers: HeaderMap,
) -> OrchResult<Response> {
    let id_token = authorization(&headers);
    if id_token.is_empty() {
        return Err(OrchError::bad_request(
            "A session cookie can only be created from an Authorization Bearer ID token",
        ));
    }
    let cookie = state.auth.create_session_cookie(id_token).await?;
    with_session_cookie(
        Json(AuthSessionResponseDto { user }).into_response(),
        &cookie,
        SESSION_COOKIE_MAX_AGE_SECS,
    )
}

async fn auth_handoff(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
    Json(body): Json<AuthHandoffRequest>,
) -> OrchResult<Json<AuthHandoffResponse>> {
    let code = state.auth.create_handoff_code(&user, &body.code_challenge).await?;
    Ok(Json(AuthHandoffResponse { code }))
}

async fn push_register(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
    Json(body): Json<PushRegisterRequestDto>,
) -> OrchResult<Json<OkResponseDto>> {
    state.push.register(&user.id, body).await?;
    Ok(Json(OkResponseDto::default()))
}

async fn transcribe_token(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
) -> OrchResult<Json<TranscribeTokenResponseDto>> {
    Ok(Json(state.gateways.create_transcribe_token(&user.id).await?))
}

async fn web_search(
    State(state): State<GatewayModuleState>,
    Json(body): Json<WebSearchArgsDto>,
) -> OrchResult<Json<WebSearchResponseDto>> {
    Ok(Json(state.gateways.web_search(body).await?))
}

async fn composio_toolkits(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
) -> OrchResult<Json<ComposioToolkitsResponseDto>> {
    let toolkits = state.gateways.list_toolkits(&user.id).await?;
    Ok(Json(ComposioToolkitsResponseDto { toolkits }))
}

async fn composio_meta_tools(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
) -> OrchResult<Json<ComposioMetaToolsResponseDto>> {
    Ok(Json(state.gateways.composio_meta_tools(&user.id).await?))
}

async fn composio_meta_execute(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
    Json(body): Json<ComposioMetaExecuteRequestDto>,
) -> OrchResult<Json<ComposioExecuteResponseDto>> {
    Ok(Json(
        state
            .gateways
            .execute_composio_meta_tool(&user.id, &body.session_id, &body.tool_name, body.arguments)
            .await?,
    ))
}

async fn composio_connect(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
    Json(body): Json<ComposioConnectRequestDto>,
) -> OrchResult<Json<ComposioConnectResponseDto>> {
    Ok(Json(
        state
            .gateways
            .connect_toolkit(&user.id, &body.toolkit, body.callback_url.as_deref())
            .await?,
    ))
}

async fn composio_disconnect(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
    Path(id): Path<String>,
) -> OrchResult<Json<OkResponseDto>> {
    state.gateways.disconnect_connection(&user.id, &id).await?;
    Ok(Json(OkResponseDto::default()))
}

async fn chat_completions(
    State(state): State<GatewayModuleState>,
    Extension(user): Extension<AuthUserDto>,
    Json(body): Json<GatewayChatCompletionsRequestDto>,
) -> OrchResult<Response> {
    state.gateways.proxy_chat_completions(&user.id, body).await
}
