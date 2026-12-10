use utoipa::OpenApi;

use super::events::{
    BlobRef, DictationEvent, SessionPageResponse, SessionRecordPage, SessionStreamEvent,
    SessionSummary, ToolDisplayInfo, ToolIcon, ToolStatus, TurnUsage, UserEvent,
};
use super::models::{
    AuthExchangeRequest, AuthExchangeResponse, AuthHandoffRequest, AuthHandoffResponse,
    AuthRefreshRequest, AuthRefreshResponse, AuthUserDto, BootstrapResponse, BudgetDto,
    ClientLimits, CloudDirListing, CloudFileContent, CloudFileEntry, CloudFileListResponse,
    CloudProjectDto, CloudTreeEntry, ConnectorAccountDto, ConnectorAccountsResponse,
    ConnectorCatalogEntry, ConnectorConnectRequest, CreateProjectRequest, ModelInfo, OkResponse,
    RedirectUrlResponse, StartTurnRequest, StartTurnResponse, TerminalTicketResponse,
    TranscribeTicketResponse,
};
use super::views::{
    ActiveTurnView, AttachmentView, ChatMessageView, MessageItemView, MessageRole,
};

#[derive(OpenApi)]
#[openapi(components(schemas(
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
    MessageRole,
    AttachmentView,
    MessageItemView,
    ChatMessageView,
    ActiveTurnView,
    CloudFileEntry,
    CloudFileListResponse,
    CloudTreeEntry,
    CloudDirListing,
    CloudFileContent,
    ToolIcon,
    ToolDisplayInfo,
    TurnUsage,
    SessionRecordPage,
    SessionSummary,
    SessionPageResponse,
    ToolStatus,
    SessionStreamEvent,
    UserEvent,
)))]
pub struct WireSchemas;
