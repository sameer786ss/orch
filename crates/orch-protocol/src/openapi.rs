//! OpenAPI contract. The `doc_*` functions are operation descriptors only: `#[utoipa::path]`
//! reads their attributes, so their bodies are never called.
#![allow(dead_code)]

use utoipa::OpenApi;

use crate::constants::ORCH_VERSION;
use crate::schemas::{
    ApiErrorDto, ApprovalDecision, AttachmentInputDto, AuthExchangeRequest,
    AuthExchangeResponseDto, AuthHandoffRequest, AuthHandoffResponse, AuthSessionResponseDto,
    AuthUserDto, BootstrapResponseDto, BudgetStatusDto, ClientLimitsDto, CompactionStatus,
    ComposioConnectRequestDto, ComposioConnectResponseDto, ComposioToolkitDto,
    ComposioToolkitsResponseDto, CreateThreadRequestDto, DiffLineKind, DirEntryDto,
    FileContentResponseDto, FileDiffLineDto, FileDiffResponseDto, FileListResponseDto,
    FileSearchMatchDto, FileSearchResponseDto, GatewayResponsesRequestDto, HealthResponseDto,
    HealthStatus, IntegrationExecuteRequestDto, IntegrationExecuteResponseDto, InteractionDto,
    InteractionKind, InteractionStatus, ModelModalitiesDto,
    ModelOptionDto, OkResponseDto, PushPlatform, PushRegisterRequestDto, PushSubscriptionKeys,
    RegisterWorkspaceRequestDto, RespondInteractionRequestDto, RunInfoDto, RunStatus,
    SendPromptRequestDto, StartRunResponseDto, SteerRunRequestDto, TaskStepDto, TaskStepStatus,
    TerminalClientFrameDto, TerminalServerFrameDto, TerminalTicketResponseDto, ThinkingLevel,
    ThreadSnapshotResponseDto, ThreadStatusDto, ThreadSummaryDto, TimelineBlockBody,
    TimelineBlockDto, ToolDisplayDto, ToolIcon, ToolPolicyDto, TranscribeTokenResponseDto,
    UpdateThreadRequestDto, UserEventDto, UserEventPayload, ViewerKind, WarmWorkspaceRequest,
    WebPushSubscription, WebSearchArgsDto, WebSearchResponseDto, WebSearchResultItemDto,
    WorkedItemDto, WorkedThoughtItemDto, WorkedToolCallItemDto, WorkedToolCallStatus,
    WorkspaceRefDto,
};

#[utoipa::path(
    get,
    path = "/health",
    operation_id = "health",
    tag = "System",
    responses((status = 200, description = "Service health status", body = HealthResponseDto))
)]
fn doc_health() {}

#[utoipa::path(
    post,
    path = "/v1/auth/handoff",
    operation_id = "createAuthHandoff",
    tag = "Auth",
    request_body = AuthHandoffRequest,
    responses(
        (status = 200, description = "One-time PKCE authorization code", body = AuthHandoffResponse),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 403, description = "API error", body = ApiErrorDto),
        (status = 409, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_create_auth_handoff() {}

#[utoipa::path(
    post,
    path = "/v1/auth/exchange",
    operation_id = "exchangeAuth",
    tag = "Auth",
    request_body = AuthExchangeRequest,
    responses(
        (status = 200, description = "Firebase custom token for native sign-in", body = AuthExchangeResponseDto),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_exchange_auth() {}

#[utoipa::path(
    post,
    path = "/v1/auth/session",
    operation_id = "createAuthSession",
    tag = "Auth",
    responses(
        (status = 200, description = "Web HttpOnly Firebase session cookie created", body = AuthSessionResponseDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 403, description = "API error", body = ApiErrorDto),
        (status = 409, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_create_auth_session() {}

#[utoipa::path(
    post,
    path = "/v1/auth/logout",
    operation_id = "logoutAuth",
    tag = "Auth",
    responses((status = 200, description = "Web session cleared", body = OkResponseDto))
)]
fn doc_logout_auth() {}

#[utoipa::path(
    post,
    path = "/v1/auth/abandon",
    operation_id = "abandonAuth",
    tag = "Auth",
    responses(
        (status = 200, description = "Abandoned unverified Firebase account cleaned up", body = OkResponseDto),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_abandon_auth() {}

#[utoipa::path(
    get,
    path = "/v1/auth/me",
    operation_id = "authMe",
    tag = "Auth",
    responses(
        (status = 200, description = "Authenticated user profile", body = AuthUserDto),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_auth_me() {}

#[utoipa::path(
    get,
    path = "/v1/bootstrap",
    operation_id = "bootstrap",
    tag = "System",
    responses(
        (status = 200, description = "Models, limits, threads, workspaces, and Web Push key", body = BootstrapResponseDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 403, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_bootstrap() {}

#[utoipa::path(
    get,
    path = "/v1/budget",
    operation_id = "budget",
    tag = "System",
    responses(
        (status = 200, description = "Monthly usage budget status", body = BudgetStatusDto),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_budget() {}

#[utoipa::path(
    get,
    path = "/v1/workspaces",
    operation_id = "listWorkspaces",
    tag = "Workspaces",
    responses(
        (status = 200, description = "Known user workspaces", body = [WorkspaceRefDto]),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_list_workspaces() {}

#[utoipa::path(
    post,
    path = "/v1/workspaces",
    operation_id = "registerWorkspace",
    tag = "Workspaces",
    request_body = RegisterWorkspaceRequestDto,
    responses(
        (status = 200, description = "Registered or reused workspace", body = WorkspaceRefDto),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_register_workspace() {}

#[utoipa::path(
    post,
    path = "/v1/workspaces/warm",
    operation_id = "warmWorkspace",
    tag = "Workspaces",
    request_body = WarmWorkspaceRequest,
    responses(
        (status = 202, description = "Workspace sandbox warm requested", body = OkResponseDto),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 404, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_warm_workspace() {}

#[utoipa::path(
    delete,
    path = "/v1/workspaces",
    operation_id = "deleteWorkspace",
    tag = "Workspaces",
    params(("workspaceUri" = String, Query, description = "Workspace URI to delete")),
    responses(
        (status = 200, description = "Workspace, associated threads, policies, and cloud sandbox deleted", body = OkResponseDto),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 404, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_delete_workspace() {}

#[utoipa::path(
    get,
    path = "/v1/threads",
    operation_id = "listThreads",
    tag = "Threads",
    responses(
        (status = 200, description = "User threads ordered by updatedAt desc", body = [ThreadSummaryDto]),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_list_threads() {}

#[utoipa::path(
    post,
    path = "/v1/threads",
    operation_id = "createThread",
    tag = "Threads",
    request_body = CreateThreadRequestDto,
    responses(
        (status = 200, description = "Created thread", body = ThreadSummaryDto),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_create_thread() {}

#[utoipa::path(
    get,
    path = "/v1/threads/{id}",
    operation_id = "getThread",
    tag = "Threads",
    params(("id" = String, Path, description = "Thread ID")),
    responses(
        (status = 200, description = "Canonical thread snapshot with live active run blocks and pending interactions", body = ThreadSnapshotResponseDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 404, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_get_thread() {}

#[utoipa::path(
    patch,
    path = "/v1/threads/{id}",
    operation_id = "updateThread",
    tag = "Threads",
    params(("id" = String, Path, description = "Thread ID")),
    request_body = UpdateThreadRequestDto,
    responses(
        (status = 200, description = "Updated thread", body = ThreadSummaryDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 404, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_update_thread() {}

#[utoipa::path(
    delete,
    path = "/v1/threads/{id}",
    operation_id = "deleteThread",
    tag = "Threads",
    params(("id" = String, Path, description = "Thread ID")),
    responses(
        (status = 200, description = "Thread deleted", body = OkResponseDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 404, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_delete_thread() {}

#[utoipa::path(
    get,
    path = "/v1/threads/{id}/diff",
    operation_id = "getThreadFileDiff",
    tag = "Threads",
    params(
        ("id" = String, Path, description = "Thread ID"),
        ("path" = String, Query, description = "Workspace-relative file path")
    ),
    responses(
        (status = 200, description = "Line-level inline diff for a file touched in this thread", body = FileDiffResponseDto),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 404, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_get_thread_file_diff() {}

#[utoipa::path(
    post,
    path = "/v1/threads/{id}/runs",
    operation_id = "startRun",
    tag = "Runs",
    params(("id" = String, Path, description = "Thread ID")),
    request_body = SendPromptRequestDto,
    responses(
        (status = 200, description = "Run started", body = StartRunResponseDto),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 404, description = "API error", body = ApiErrorDto),
        (status = 429, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_start_run() {}

#[utoipa::path(
    post,
    path = "/v1/threads/{id}/steer",
    operation_id = "steerRun",
    tag = "Runs",
    params(("id" = String, Path, description = "Thread ID")),
    request_body = SteerRunRequestDto,
    responses(
        (status = 200, description = "Steering message queued", body = OkResponseDto),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 404, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_steer_run() {}

#[utoipa::path(
    post,
    path = "/v1/runs/{id}/cancel",
    operation_id = "cancelRun",
    tag = "Runs",
    params(("id" = String, Path, description = "Run ID")),
    responses(
        (status = 200, description = "Run cancelled", body = OkResponseDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 404, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_cancel_run() {}

#[utoipa::path(
    post,
    path = "/v1/interactions/{id}/respond",
    operation_id = "respondInteraction",
    tag = "Interactions",
    params(("id" = String, Path, description = "Interaction ID")),
    request_body = RespondInteractionRequestDto,
    responses(
        (status = 200, description = "Interaction resolved", body = InteractionDto),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 404, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_respond_interaction() {}

#[utoipa::path(
    get,
    path = "/v1/policies",
    operation_id = "listToolPolicies",
    tag = "Interactions",
    responses(
        (status = 200, description = "Saved run_command approval policies", body = [ToolPolicyDto]),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_list_tool_policies() {}

#[utoipa::path(
    delete,
    path = "/v1/policies/{id}",
    operation_id = "deleteToolPolicy",
    tag = "Interactions",
    params(("id" = String, Path, description = "Tool policy ID")),
    responses(
        (status = 200, description = "Tool policy deleted", body = OkResponseDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 404, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_delete_tool_policy() {}

#[utoipa::path(
    get,
    path = "/v1/files",
    operation_id = "listFiles",
    tag = "Files",
    params(
        ("workspaceUri" = String, Query, description = "Workspace URI"),
        ("dir" = Option<String>, Query, description = "Relative directory path")
    ),
    responses(
        (status = 200, description = "Directory listing", body = FileListResponseDto),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 404, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_list_files() {}

#[utoipa::path(
    get,
    path = "/v1/files/content",
    operation_id = "readFileContent",
    tag = "Files",
    params(
        ("workspaceUri" = String, Query, description = "Workspace URI"),
        ("path" = String, Query, description = "Relative file path"),
        ("raw" = Option<bool>, Query, description = "Return raw binary payload when true")
    ),
    responses(
        (status = 200, description = "File text metadata payload or raw binary stream when raw=true", body = FileContentResponseDto),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 404, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_read_file_content() {}

#[utoipa::path(
    get,
    path = "/v1/files/search",
    operation_id = "searchFiles",
    tag = "Files",
    params(
        ("workspaceUri" = String, Query, description = "Workspace URI"),
        ("query" = String, Query, description = "Search query")
    ),
    responses(
        (status = 200, description = "File path & content search results", body = FileSearchResponseDto),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 404, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_search_files() {}

#[utoipa::path(
    get,
    path = "/v1/events",
    operation_id = "streamUserEvents",
    tag = "Events",
    params(("workspaceUri" = Option<String>, Query, description = "Optional workspace URI for file watching")),
    responses(
        (status = 200, description = "User-scoped SSE event stream", content_type = "text/event-stream", body = UserEventDto),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_stream_user_events() {}

#[utoipa::path(
    post,
    path = "/v1/push/register",
    operation_id = "registerPushEndpoint",
    tag = "Push",
    request_body = PushRegisterRequestDto,
    responses(
        (status = 200, description = "Registered Android FCM token or Web Push subscription", body = OkResponseDto),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_register_push_endpoint() {}

#[utoipa::path(
    post,
    path = "/v1/gateway/transcribe/token",
    operation_id = "createTranscribeToken",
    tag = "Gateway",
    responses(
        (status = 200, description = "Short-lived AssemblyAI streaming token", body = TranscribeTokenResponseDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 502, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_create_transcribe_token() {}

#[utoipa::path(
    post,
    path = "/v1/gateway/web-search",
    operation_id = "webSearch",
    tag = "Gateway",
    request_body = WebSearchArgsDto,
    responses(
        (status = 200, description = "Tavily basic web search results (max 5 URLs)", body = WebSearchResponseDto),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_web_search() {}

#[utoipa::path(
    get,
    path = "/v1/gateway/composio/toolkits",
    operation_id = "composioToolkits",
    tag = "Gateway",
    responses(
        (status = 200, description = "Available toolkits and connection state", body = ComposioToolkitsResponseDto),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_composio_toolkits() {}

#[utoipa::path(
    post,
    path = "/v1/gateway/integrations/execute",
    operation_id = "executeIntegrationTool",
    tag = "Gateway",
    request_body = IntegrationExecuteRequestDto,
    responses(
        (status = 200, description = "Integration tool execution response", body = IntegrationExecuteResponseDto),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_integration_execute() {}

#[utoipa::path(
    post,
    path = "/v1/gateway/composio/connect",
    operation_id = "composioConnect",
    tag = "Gateway",
    request_body = ComposioConnectRequestDto,
    responses(
        (status = 200, description = "Composio OAuth link response", body = ComposioConnectResponseDto),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_composio_connect() {}

#[utoipa::path(
    delete,
    path = "/v1/gateway/composio/connections/{id}",
    operation_id = "composioDisconnect",
    tag = "Gateway",
    params(("id" = String, Path, description = "Connection ID")),
    responses(
        (status = 200, description = "Connection revoked", body = OkResponseDto),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_composio_disconnect() {}

#[utoipa::path(
    post,
    path = "/v1/gateway/responses",
    operation_id = "gatewayResponses",
    tag = "Gateway",
    request_body = GatewayResponsesRequestDto,
    responses(
        (status = 200, description = "OpenRouter Responses API JSON or SSE stream", body = serde_json::Value),
        (status = 400, description = "API error", body = ApiErrorDto),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 429, description = "API error", body = ApiErrorDto),
        (status = 502, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_gateway_responses() {}

#[utoipa::path(
    post,
    path = "/v1/terminal/ticket",
    operation_id = "createTerminalTicket",
    tag = "Terminal",
    responses(
        (status = 200, description = "Short-lived single-use ticket for upgrading /v1/terminal/ws", body = TerminalTicketResponseDto),
        (status = 401, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_create_terminal_ticket() {}

#[utoipa::path(
    get,
    path = "/v1/terminal/ws",
    operation_id = "openTerminal",
    tag = "Terminal",
    params(
        ("workspaceUri" = Option<String>, Query, description = "Workspace URI (defaults to the default workspace)"),
        ("cols" = Option<u16>, Query, description = "Initial terminal columns"),
        ("rows" = Option<u16>, Query, description = "Initial terminal rows"),
        ("token" = Option<String>, Query, description = "Desktop local server only: the local API token"),
        ("ticket" = Option<String>, Query, description = "Cloud only: short-lived single-use ticket from POST /v1/terminal/ticket")
    ),
    responses(
        (status = 101, description = "WebSocket upgrade. Binary frames carry PTY bytes; text frames carry TerminalClientFrame / TerminalServerFrame JSON"),
        (status = 401, description = "API error", body = ApiErrorDto),
        (status = 403, description = "API error", body = ApiErrorDto),
    )
)]
fn doc_open_terminal() {}

#[utoipa::path(
    get,
    path = "/openapi.json",
    operation_id = "openapi",
    tag = "System",
    responses((status = 200, description = "This OpenAPI document", body = serde_json::Value))
)]
fn doc_openapi() {}

#[derive(OpenApi)]
#[openapi(
    info(
        title = "Orch Cloud & Local API",
        version = ORCH_VERSION,
        description = "Unified Orch API for Cloud (Postgres + E2B) and Local (SQLite + Local OS) built on Rust, Axum 0.8, and utoipa.",
        license(name = "Proprietary", identifier = "LicenseRef-Proprietary")
    ),
    paths(
        doc_health,
        doc_openapi,
        doc_create_auth_handoff,
        doc_exchange_auth,
        doc_create_auth_session,
        doc_logout_auth,
        doc_abandon_auth,
        doc_auth_me,
        doc_bootstrap,
        doc_budget,
        doc_list_workspaces,
        doc_register_workspace,
        doc_warm_workspace,
        doc_delete_workspace,
        doc_list_threads,
        doc_create_thread,
        doc_get_thread,
        doc_update_thread,
        doc_delete_thread,
        doc_get_thread_file_diff,
        doc_start_run,
        doc_steer_run,
        doc_cancel_run,
        doc_respond_interaction,
        doc_list_tool_policies,
        doc_delete_tool_policy,
        doc_list_files,
        doc_read_file_content,
        doc_search_files,
        doc_stream_user_events,
        doc_register_push_endpoint,
        doc_create_transcribe_token,
        doc_web_search,
        doc_composio_toolkits,
        doc_integration_execute,
        doc_composio_connect,
        doc_composio_disconnect,
        doc_gateway_responses,
        doc_create_terminal_ticket,
        doc_open_terminal,
    ),
    components(schemas(
        ApiErrorDto,
        OkResponseDto,
        HealthStatus,
        HealthResponseDto,
        ThinkingLevel,
        AuthUserDto,
        AuthHandoffRequest,
        AuthHandoffResponse,
        AuthExchangeRequest,
        AuthExchangeResponseDto,
        AuthSessionResponseDto,
        ModelModalitiesDto,
        ModelOptionDto,
        ClientLimitsDto,
        BudgetStatusDto,
        WorkspaceRefDto,
        RegisterWorkspaceRequestDto,
        WarmWorkspaceRequest,
        AttachmentInputDto,
        RunStatus,
        ToolIcon,
        ToolDisplayDto,
        WorkedThoughtItemDto,
        WorkedToolCallStatus,
        WorkedToolCallItemDto,
        WorkedItemDto,
        CompactionStatus,
        TimelineBlockDto,
        TimelineBlockBody,
        ApprovalDecision,
        InteractionStatus,
        InteractionDto,
        InteractionKind,
        RespondInteractionRequestDto,
        ToolPolicyDto,
        TaskStepStatus,
        TaskStepDto,
        ThreadStatusDto,
        ThreadSummaryDto,
        RunInfoDto,
        ThreadSnapshotResponseDto,
        CreateThreadRequestDto,
        UpdateThreadRequestDto,
        SendPromptRequestDto,
        SteerRunRequestDto,
        StartRunResponseDto,
        BootstrapResponseDto,
        PushPlatform,
        PushSubscriptionKeys,
        WebPushSubscription,
        PushRegisterRequestDto,
        ViewerKind,
        TerminalClientFrameDto,
        TerminalServerFrameDto,
        TerminalTicketResponseDto,
        TranscribeTokenResponseDto,
        DirEntryDto,
        FileListResponseDto,
        FileContentResponseDto,
        DiffLineKind,
        FileDiffLineDto,
        FileDiffResponseDto,
        FileSearchMatchDto,
        FileSearchResponseDto,
        WebSearchArgsDto,
        WebSearchResultItemDto,
        WebSearchResponseDto,
        ComposioToolkitDto,
        ComposioToolkitsResponseDto,
        IntegrationExecuteRequestDto,
        IntegrationExecuteResponseDto,
        ComposioConnectRequestDto,
        ComposioConnectResponseDto,
        GatewayResponsesRequestDto,
        UserEventDto,
        UserEventPayload,
    ))
)]
pub struct OrchApiDoc;

#[must_use]
pub fn build_openapi_document() -> utoipa::openapi::OpenApi {
    OrchApiDoc::openapi()
}
