use std::sync::OnceLock;

use axum::body::{Body, Bytes};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::Response;
use orch_protocol::events::{
    ActiveTurnSnapshot, BlobRef, ChatEvent, DictationEvent, HistoryUserPart, LiveTurnItem,
    SessionPageResponse, SessionRecord, SessionRecordPage, SessionStreamEvent, SessionSummary,
    ToolDisplayInfo, ToolIcon, ToolStatus, TurnUsage, UserEvent,
};
use orch_protocol::models::{
    AuthExchangeRequest, AuthExchangeResponse, AuthHandoffRequest, AuthHandoffResponse,
    AuthRefreshRequest, AuthRefreshResponse, AuthUserDto, BootstrapResponse, BudgetDto,
    ClientLimits, CloudDirListing, CloudFileContent, CloudFileEntry, CloudFileListResponse,
    CloudProjectDto, CloudTreeEntry, ConnectorAccountDto, ConnectorAccountsResponse,
    ConnectorCatalogEntry, ConnectorConnectRequest, ConnectorDto, CreateProjectRequest, ModelInfo,
    OkResponse, RedirectUrlResponse, StartTurnRequest, StartTurnResponse, TerminalTicketResponse,
    ToolRouterExecuteRequest, ToolRouterExecuteResponse, ToolRouterSessionRequest,
    ToolRouterSessionResponse, ToolRouterToolDto, TranscribeTicketResponse, UserDisplay,
};
use orch_protocol::views::{
    ActiveTurnView, AttachmentView, ChatMessageView, MessageItemView, MessageRole, SessionPatch,
    SessionViewState,
};
use utoipa::OpenApi;

use crate::gateway::tavily::SearchRequest;
use crate::gateway::v1internal::{SummarizeRequest, SummarizeResponse, TitleRequest, TitleResponse};

#[derive(OpenApi)]
#[openapi(
    info(title = "Orch Cloud API", version = "4.0.0"),
    paths(
        crate::shared::bootstrap::handle,
        crate::shared::budget::handle,
        crate::gateway::auth_handoff::create_handoff,
        crate::gateway::auth_handoff::exchange_handoff,
        crate::gateway::auth_handoff::refresh_token,
        crate::gateway::auth_handoff::get_me,
        crate::gateway::v1internal::list_models,
        crate::gateway::v1internal::handle_title,
        crate::gateway::v1internal::handle_summarize,
        crate::gateway::tavily::handle,
        crate::gateway::transcribe::issue_ticket,
        crate::gateway::composio::catalog,
        crate::gateway::composio::accounts,
        crate::gateway::composio::connect,
        crate::gateway::composio::disconnect,
        crate::gateway::composio::create_session,
        crate::gateway::composio::execute_session_tool,
    ),
    components(schemas(
        AuthUserDto,
        AuthHandoffRequest,
        AuthHandoffResponse,
        AuthExchangeRequest,
        AuthExchangeResponse,
        AuthRefreshRequest,
        AuthRefreshResponse,
        TranscribeTicketResponse,
        TerminalTicketResponse,
        DictationEvent,
        ModelInfo,
        ClientLimits,
        BudgetDto,
        RedirectUrlResponse,
        OkResponse,
        CloudProjectDto,
        BootstrapResponse,
        BlobRef,
        StartTurnRequest,
        StartTurnResponse,
        CreateProjectRequest,
        ConnectorCatalogEntry,
        ConnectorAccountDto,
        ConnectorAccountsResponse,
        ConnectorConnectRequest,
        ConnectorDto,
        UserDisplay,
        MessageRole,
        AttachmentView,
        MessageItemView,
        ChatMessageView,
        ActiveTurnView,
        SessionViewState,
        SessionPatch,
        ToolRouterSessionRequest,
        ToolRouterToolDto,
        ToolRouterSessionResponse,
        ToolRouterExecuteRequest,
        ToolRouterExecuteResponse,
        TitleRequest,
        TitleResponse,
        SummarizeRequest,
        SummarizeResponse,
        SearchRequest,
        CloudFileEntry,
        CloudFileListResponse,
        CloudTreeEntry,
        CloudDirListing,
        CloudFileContent,
        ToolIcon,
        ToolDisplayInfo,
        TurnUsage,
        HistoryUserPart,
        ChatEvent,
        SessionRecord,
        SessionRecordPage,
        SessionSummary,
        SessionPageResponse,
        ToolStatus,
        LiveTurnItem,
        ActiveTurnSnapshot,
        SessionStreamEvent,
        UserEvent,
    ))
)]
pub struct ApiDoc;

pub fn build_openapi() -> utoipa::openapi::OpenApi {
    let mut doc = ApiDoc::openapi();
    let orchd_doc = orchd::openapi_doc();
    for (path, item) in orchd_doc.paths.paths {
        doc.paths.paths.insert(format!("/cloud{path}"), item);
    }
    if let Some(comp) = orchd_doc.components {
        let target = doc.components.get_or_insert_with(Default::default);
        target.schemas.extend(comp.schemas);
        target.responses.extend(comp.responses);
        target.security_schemes.extend(comp.security_schemes);
    }
    for (path, item) in &mut doc.paths.paths {
        let slug = path.trim_start_matches('/').replace(['/', '{', '}'], "_");
        for (method, op) in [
            ("get", &mut item.get),
            ("post", &mut item.post),
            ("put", &mut item.put),
            ("patch", &mut item.patch),
            ("delete", &mut item.delete),
        ] {
            if let Some(operation) = op.as_mut() {
                operation.operation_id = Some(format!("{method}_{slug}"));
            }
        }
    }
    doc
}

pub fn build_spec_json() -> Vec<u8> {
    serde_json::to_vec_pretty(&build_openapi()).expect("OpenAPI spec serialization must succeed")
}

static CACHED_SPEC: OnceLock<Bytes> = OnceLock::new();

pub async fn spec() -> Response {
    let bytes = CACHED_SPEC
        .get_or_init(|| Bytes::from(build_spec_json()))
        .clone();

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, HeaderValue::from_static("application/json"))
        .header(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=300"))
        .body(Body::from(bytes))
        .expect("valid OpenAPI response")
}
