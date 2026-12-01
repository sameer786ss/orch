use std::sync::OnceLock;

use axum::body::{Body, Bytes};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::Response;
use orch_protocol::events::{
    ActiveTurnSnapshot, BlobRef, ChatEvent, HistoryUserPart, LiveTurnItem, SessionPageResponse,
    SessionRecord, SessionRecordPage, SessionStreamEvent, SessionSummary, ToolDisplayInfo,
    ToolIcon, ToolStatus, TurnUsage, UserEvent,
};
use orch_protocol::models::{
    BootstrapResponse, BudgetDto, ClientLimits, CloudCancelRequest, CloudChatStreamRequest,
    CloudDirListing, CloudFileContent, CloudFileEntry, CloudFileListResponse, CloudProjectDto,
    CloudTreeEntry, ConnectorAccountDto, ConnectorAccountsResponse, ConnectorCatalogEntry,
    ConnectorConnectRequest, CreateProjectRequest, GithubAccountDto, GithubConnectRequest,
    GithubRepoDto, GithubReposPageResponse, ModelInfo, OkResponse, OpenProjectRequest,
    RedirectUrlResponse, ToolRouterExecuteRequest, ToolRouterExecuteResponse,
    ToolRouterSessionRequest, ToolRouterSessionResponse, ToolRouterToolDto, TranscribeResponse,
};
use utoipa::OpenApi;

use crate::local::tavily::SearchRequest;
use crate::local::v1internal::{SummarizeRequest, SummarizeResponse, TitleRequest, TitleResponse};

#[derive(OpenApi)]
#[openapi(
    info(title = "Orch Cloud API", version = "3.0.0"),
    paths(
        crate::shared::bootstrap::handle,
        crate::shared::budget::handle,
        crate::shared::events::stream_user_events,
        crate::local::v1internal::list_models,
        crate::local::v1internal::handle_title,
        crate::local::v1internal::handle_summarize,
        crate::local::tavily::handle,
        crate::local::transcribe::handle,
        crate::local::composio::catalog,
        crate::local::composio::accounts,
        crate::local::composio::connect,
        crate::local::composio::disconnect,
        crate::local::composio::create_session,
        crate::local::composio::execute_session_tool,
        crate::cloud::blobs::upload,
        crate::cloud::blobs::download,
        crate::cloud::projects::list,
        crate::cloud::projects::open,
        crate::cloud::projects::create,
        crate::cloud::projects::delete,
        crate::cloud::sessions::list,
        crate::cloud::sessions::history,
        crate::cloud::sessions::delete,
        crate::cloud::files::handle,
        crate::cloud::terminal::issue_ticket,
        crate::cloud::terminal::ws_handler,
        crate::cloud::chat::stream,
        crate::cloud::chat::stream_session,
        crate::cloud::chat::cancel,
        crate::cloud::github::get_account,
        crate::cloud::github::disconnect_account,
        crate::cloud::github::connect,
        crate::cloud::github::callback,
        crate::cloud::github::list_repos,
    ),
    components(schemas(
        ModelInfo,
        ClientLimits,
        BudgetDto,
        GithubAccountDto,
        GithubRepoDto,
        GithubReposPageResponse,
        GithubConnectRequest,
        RedirectUrlResponse,
        OkResponse,
        CloudProjectDto,
        BootstrapResponse,
        BlobRef,
        CloudChatStreamRequest,
        CloudCancelRequest,
        OpenProjectRequest,
        CreateProjectRequest,
        ConnectorCatalogEntry,
        ConnectorAccountDto,
        ConnectorAccountsResponse,
        ConnectorConnectRequest,
        ToolRouterSessionRequest,
        ToolRouterToolDto,
        ToolRouterSessionResponse,
        ToolRouterExecuteRequest,
        ToolRouterExecuteResponse,
        TranscribeResponse,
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
        crate::cloud::terminal::TerminalTicketResponse,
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

static CACHED_SPEC: OnceLock<Bytes> = OnceLock::new();

pub async fn spec() -> Response {
    let bytes = CACHED_SPEC
        .get_or_init(|| {
            let json = serde_json::to_vec(&ApiDoc::openapi())
                .expect("OpenAPI spec serialization must succeed");
            Bytes::from(json)
        })
        .clone();

    Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        )
        .header(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=300"),
        )
        .body(Body::from(bytes))
        .expect("valid OpenAPI response")
}
