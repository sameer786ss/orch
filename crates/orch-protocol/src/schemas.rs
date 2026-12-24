use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use utoipa::ToSchema;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ApiError)]
#[serde(rename_all = "camelCase")]
pub struct ApiErrorDto {
    pub error: String,
    pub code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = OkResponse)]
pub struct OkResponseDto {
    pub ok: bool,
}

impl Default for OkResponseDto {
    fn default() -> Self {
        Self { ok: true }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum HealthStatus {
    Ok,
    Draining,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = HealthResponse)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponseDto {
    pub status: HealthStatus,
    pub version: String,
    pub node: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ThinkingLevel {
    Low,
    Medium,
    High,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = AuthUser)]
#[serde(rename_all = "camelCase")]
pub struct AuthUserDto {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub photo_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phone_number: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AuthHandoffRequest {
    pub code_challenge: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AuthHandoffResponse {
    pub code: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AuthExchangeRequest {
    pub code: String,
    pub code_verifier: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = AuthExchangeResponse)]
#[serde(rename_all = "camelCase")]
pub struct AuthExchangeResponseDto {
    pub custom_token: String,
    pub user: AuthUserDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = AuthSessionResponse)]
#[serde(rename_all = "camelCase")]
pub struct AuthSessionResponseDto {
    pub user: AuthUserDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DesktopAuthTokens {
    pub id_token: String,
    pub expires_at: i64,
    pub user: AuthUserDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ModelOption)]
#[serde(rename_all = "camelCase")]
pub struct ModelOptionDto {
    pub id: String,
    pub provider: String,
    pub name: String,
    pub reasoning: bool,
    pub vision: bool,
    pub context_window: i64,
    pub max_tokens: i64,
    pub thinking_levels: Vec<ThinkingLevel>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ClientLimits)]
#[serde(rename_all = "camelCase")]
pub struct ClientLimitsDto {
    pub max_attachment_total_bytes: i64,
    pub max_attachment_file_bytes: i64,
    pub image_extensions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = BudgetStatus)]
#[serde(rename_all = "camelCase")]
pub struct BudgetStatusDto {
    pub month_start: String,
    pub spent_usd: f64,
    pub limit_usd: f64,
    pub remaining_usd: f64,
    pub exceeded: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = WorkspaceRef)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRefDto {
    pub workspace_uri: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo_url: Option<String>,
    pub last_used_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = RegisterWorkspaceRequest)]
#[serde(rename_all = "camelCase")]
pub struct RegisterWorkspaceRequestDto {
    pub label: String,
    #[serde(default)]
    pub workspace_uri: Option<String>,
    #[serde(default)]
    pub repo_url: Option<String>,
    #[serde(default)]
    pub init_git: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct WarmWorkspaceRequest {
    pub workspace_uri: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = AttachmentInput)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentInputDto {
    pub name: String,
    pub mime: String,
    pub data_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    Running,
    WaitingInteraction,
    Completed,
    Failed,
    Cancelled,
}

impl RunStatus {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::WaitingInteraction => "waiting_interaction",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }

    #[must_use]
    pub const fn is_active(self) -> bool {
        matches!(self, Self::Running | Self::WaitingInteraction)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub enum ToolIcon {
    File,
    Folder,
    Terminal,
    Search,
    Globe,
    Book,
    Cpu,
    ZapOff,
    Tasks,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ToolDisplay)]
#[serde(rename_all = "camelCase")]
pub struct ToolDisplayDto {
    pub label: String,
    pub active_label: String,
    pub icon: ToolIcon,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filename: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub full_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_range: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connector: Option<String>,
    pub opens_artifact: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = WorkedThoughtItem)]
#[serde(rename_all = "camelCase")]
pub struct WorkedThoughtItemDto {
    pub id: String,
    pub text: String,
    pub started_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WorkedToolCallStatus {
    Running,
    WaitingApproval,
    Completed,
    Error,
    Denied,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = WorkedToolCallItem)]
#[serde(rename_all = "camelCase")]
pub struct WorkedToolCallItemDto {
    pub id: String,
    pub tool_call_id: String,
    pub tool_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<HashMap<String, Value>>,
    pub display: ToolDisplayDto,
    pub status: WorkedToolCallStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_error: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = WorkedItem)]
#[serde(tag = "type", rename_all = "snake_case")]
#[allow(clippy::large_enum_variant)]
pub enum WorkedItemDto {
    Thought(WorkedThoughtItemDto),
    ToolCall(WorkedToolCallItemDto),
}

impl WorkedItemDto {
    #[must_use]
    pub fn id(&self) -> &str {
        match self {
            Self::Thought(t) => &t.id,
            Self::ToolCall(tc) => &tc.id,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CompactionStatus {
    Running,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = TimelineBlock)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TimelineBlockDto {
    #[serde(rename_all = "camelCase")]
    User {
        id: String,
        thread_id: String,
        run_id: String,
        seq: i64,
        text: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<AttachmentInputDto>,
        started_at: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        finished_at: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        duration_ms: Option<i64>,
    },
    #[serde(rename_all = "camelCase")]
    Response {
        id: String,
        thread_id: String,
        run_id: String,
        seq: i64,
        text: String,
        started_at: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        finished_at: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        duration_ms: Option<i64>,
    },
    #[serde(rename_all = "camelCase")]
    Worked {
        id: String,
        thread_id: String,
        run_id: String,
        seq: i64,
        items: Vec<WorkedItemDto>,
        started_at: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        finished_at: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        duration_ms: Option<i64>,
    },
    #[serde(rename_all = "camelCase")]
    Compaction {
        id: String,
        thread_id: String,
        run_id: String,
        seq: i64,
        status: CompactionStatus,
        tokens_before: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tokens_after: Option<i64>,
        context_window: i64,
        threshold_pct: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        summary: Option<String>,
        started_at: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        finished_at: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        duration_ms: Option<i64>,
    },
}

impl TimelineBlockDto {
    #[must_use]
    pub fn id(&self) -> &str {
        match self {
            Self::User { id, .. }
            | Self::Response { id, .. }
            | Self::Worked { id, .. }
            | Self::Compaction { id, .. } => id,
        }
    }

    #[must_use]
    pub fn thread_id(&self) -> &str {
        match self {
            Self::User { thread_id, .. }
            | Self::Response { thread_id, .. }
            | Self::Worked { thread_id, .. }
            | Self::Compaction { thread_id, .. } => thread_id,
        }
    }

    #[must_use]
    pub fn run_id(&self) -> &str {
        match self {
            Self::User { run_id, .. }
            | Self::Response { run_id, .. }
            | Self::Worked { run_id, .. }
            | Self::Compaction { run_id, .. } => run_id,
        }
    }

    #[must_use]
    pub const fn seq(&self) -> i64 {
        match self {
            Self::User { seq, .. }
            | Self::Response { seq, .. }
            | Self::Worked { seq, .. }
            | Self::Compaction { seq, .. } => *seq,
        }
    }

    pub fn set_seq(&mut self, next_seq: i64) {
        match self {
            Self::User { seq, .. }
            | Self::Response { seq, .. }
            | Self::Worked { seq, .. }
            | Self::Compaction { seq, .. } => *seq = next_seq,
        }
    }

    #[must_use]
    pub const fn kind_str(&self) -> &'static str {
        match self {
            Self::User { .. } => "user",
            Self::Response { .. } => "response",
            Self::Worked { .. } => "worked",
            Self::Compaction { .. } => "compaction",
        }
    }

    #[must_use]
    pub const fn started_at(&self) -> i64 {
        match self {
            Self::User { started_at, .. }
            | Self::Response { started_at, .. }
            | Self::Worked { started_at, .. }
            | Self::Compaction { started_at, .. } => *started_at,
        }
    }

    #[must_use]
    pub const fn finished_at(&self) -> Option<i64> {
        match self {
            Self::User { finished_at, .. }
            | Self::Response { finished_at, .. }
            | Self::Worked { finished_at, .. }
            | Self::Compaction { finished_at, .. } => *finished_at,
        }
    }

    #[must_use]
    pub const fn duration_ms(&self) -> Option<i64> {
        match self {
            Self::User { duration_ms, .. }
            | Self::Response { duration_ms, .. }
            | Self::Worked { duration_ms, .. }
            | Self::Compaction { duration_ms, .. } => *duration_ms,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalDecision {
    AllowOnce,
    AlwaysAllowCommand,
    AlwaysAllowWorkspace,
    Deny,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum InteractionStatus {
    Pending,
    Resolved,
    Expired,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = Interaction)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum InteractionDto {
    #[serde(rename_all = "camelCase")]
    Approval {
        id: String,
        run_id: String,
        thread_id: String,
        tool_call_id: String,
        tool_name: String,
        command: String,
        cwd: String,
        status: InteractionStatus,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        decision: Option<ApprovalDecision>,
        created_at: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resolved_at: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Question {
        id: String,
        run_id: String,
        thread_id: String,
        tool_call_id: String,
        question: String,
        options: Vec<String>,
        allow_free_text: bool,
        status: InteractionStatus,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        answer: Option<String>,
        created_at: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resolved_at: Option<String>,
    },
}

impl InteractionDto {
    #[must_use]
    pub fn id(&self) -> &str {
        match self {
            Self::Approval { id, .. } | Self::Question { id, .. } => id,
        }
    }

    #[must_use]
    pub fn run_id(&self) -> &str {
        match self {
            Self::Approval { run_id, .. } | Self::Question { run_id, .. } => run_id,
        }
    }

    #[must_use]
    pub fn thread_id(&self) -> &str {
        match self {
            Self::Approval { thread_id, .. } | Self::Question { thread_id, .. } => thread_id,
        }
    }

    #[must_use]
    pub fn tool_call_id(&self) -> &str {
        match self {
            Self::Approval { tool_call_id, .. } | Self::Question { tool_call_id, .. } => {
                tool_call_id
            }
        }
    }

    #[must_use]
    pub const fn status(&self) -> InteractionStatus {
        match self {
            Self::Approval { status, .. } | Self::Question { status, .. } => *status,
        }
    }

    #[must_use]
    pub const fn kind_str(&self) -> &'static str {
        match self {
            Self::Approval { .. } => "approval",
            Self::Question { .. } => "question",
        }
    }

    #[must_use]
    pub fn created_at(&self) -> &str {
        match self {
            Self::Approval { created_at, .. } | Self::Question { created_at, .. } => created_at,
        }
    }

    #[must_use]
    pub fn resolved_at(&self) -> Option<&str> {
        match self {
            Self::Approval { resolved_at, .. } | Self::Question { resolved_at, .. } => {
                resolved_at.as_deref()
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = RespondInteractionRequest)]
#[serde(rename_all = "camelCase")]
pub struct RespondInteractionRequestDto {
    #[serde(default)]
    pub decision: Option<ApprovalDecision>,
    #[serde(default)]
    pub answer: Option<String>,
    #[serde(default)]
    pub action_token: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ToolPolicyScope {
    Global,
    Workspace,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ToolPolicy)]
#[serde(rename_all = "camelCase")]
pub struct ToolPolicyDto {
    pub id: String,
    pub scope: ToolPolicyScope,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_uri: Option<String>,
    pub tool_name: String,
    pub pattern: String,
    pub decision: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TaskStepStatus {
    Pending,
    InProgress,
    Completed,
    Failed,
}

impl TaskStepStatus {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::InProgress => "in_progress",
            Self::Completed => "completed",
            Self::Failed => "failed",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = TaskStep)]
#[serde(rename_all = "camelCase")]
pub struct TaskStepDto {
    pub id: String,
    pub title: String,
    pub status: TaskStepStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ThreadStatus)]
#[serde(rename_all = "camelCase")]
pub struct ThreadStatusDto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub steps: Vec<TaskStepDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ThreadSummary)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSummaryDto {
    pub id: String,
    pub title: String,
    pub workspace_uri: String,
    pub workspace_label: String,
    pub model_id: String,
    pub thinking_level: ThinkingLevel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_run_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_run_status: Option<RunStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_status: Option<ThreadStatusDto>,
    pub last_prompt_tokens: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = RunInfo)]
#[serde(rename_all = "camelCase")]
pub struct RunInfoDto {
    pub id: String,
    pub thread_id: String,
    pub status: RunStatus,
    pub started_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ThreadSnapshotResponse)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSnapshotResponseDto {
    pub thread: ThreadSummaryDto,
    pub active_run: Option<RunInfoDto>,
    pub blocks: Vec<TimelineBlockDto>,
    pub pending_interactions: Vec<InteractionDto>,
    pub snapshot_seq: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = CreateThreadRequest)]
#[serde(rename_all = "camelCase")]
pub struct CreateThreadRequestDto {
    #[serde(default)]
    pub workspace_uri: Option<String>,
    #[serde(default)]
    pub workspace_label: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub thinking_level: Option<ThinkingLevel>,
    #[serde(default)]
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = UpdateThreadRequest)]
#[serde(rename_all = "camelCase")]
pub struct UpdateThreadRequestDto {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub thinking_level: Option<ThinkingLevel>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = SendPromptRequest)]
#[serde(rename_all = "camelCase")]
pub struct SendPromptRequestDto {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub attachments: Vec<AttachmentInputDto>,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub thinking_level: Option<ThinkingLevel>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = SteerRunRequest)]
#[serde(rename_all = "camelCase")]
pub struct SteerRunRequestDto {
    pub text: String,
    #[serde(default)]
    pub attachments: Vec<AttachmentInputDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = StartRunResponse)]
#[serde(rename_all = "camelCase")]
pub struct StartRunResponseDto {
    pub run: RunInfoDto,
    pub user_block: TimelineBlockDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = BootstrapResponse)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapResponseDto {
    pub user: AuthUserDto,
    pub models: Vec<ModelOptionDto>,
    pub limits: ClientLimitsDto,
    pub threads: Vec<ThreadSummaryDto>,
    pub workspaces: Vec<WorkspaceRefDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vapid_public_key: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PushPlatform {
    AndroidFcm,
    WebPush,
}

impl PushPlatform {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::AndroidFcm => "android_fcm",
            Self::WebPush => "web_push",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PushSubscriptionKeys {
    pub p256dh: String,
    pub auth: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct WebPushSubscription {
    pub endpoint: String,
    pub keys: PushSubscriptionKeys,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = PushRegisterRequest)]
#[serde(rename_all = "camelCase")]
pub struct PushRegisterRequestDto {
    pub platform: PushPlatform,
    #[serde(default)]
    pub fcm_token: Option<String>,
    #[serde(default)]
    pub web_subscription: Option<WebPushSubscription>,
    #[serde(default)]
    pub device_label: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ViewerKind {
    Text,
    Markdown,
    Image,
    Pdf,
    Video,
    Audio,
    Binary,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = TerminalClientFrame)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TerminalClientFrameDto {
    Resize { cols: u16, rows: u16 },
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = TerminalServerFrame)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TerminalServerFrameDto {
    Exit { code: i32 },
    Error { message: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = TranscribeTokenResponse)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeTokenResponseDto {
    pub token: String,
    pub expires_in_secs: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = DirEntry)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryDto {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = FileListResponse)]
#[serde(rename_all = "camelCase")]
pub struct FileListResponseDto {
    pub workspace_uri: String,
    pub entries: Vec<DirEntryDto>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = FileContentResponse)]
#[serde(rename_all = "camelCase")]
pub struct FileContentResponseDto {
    pub path: String,
    pub mime: String,
    pub is_binary: bool,
    pub viewer_kind: ViewerKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    pub truncated: bool,
    pub size_bytes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = FileSearchMatch)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchMatchDto {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = FileSearchResponse)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchResponseDto {
    pub matches: Vec<FileSearchMatchDto>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WebSearchTopic {
    General,
    News,
    Finance,
}

impl WebSearchTopic {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::General => "general",
            Self::News => "news",
            Self::Finance => "finance",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = WebSearchArgs)]
#[serde(rename_all = "camelCase")]
pub struct WebSearchArgsDto {
    pub query: String,
    #[serde(default)]
    pub topic: Option<WebSearchTopic>,
    #[serde(default)]
    pub include_domains: Option<Vec<String>>,
    #[serde(default)]
    pub exclude_domains: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = WebSearchResultItem)]
#[serde(rename_all = "camelCase")]
pub struct WebSearchResultItemDto {
    pub title: String,
    pub url: String,
    pub content: String,
    pub score: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub published_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = WebSearchResponse)]
#[serde(rename_all = "camelCase")]
pub struct WebSearchResponseDto {
    pub query: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
    pub results: Vec<WebSearchResultItemDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ComposioToolkit)]
#[serde(rename_all = "camelCase")]
pub struct ComposioToolkitDto {
    pub slug: String,
    pub name: String,
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logo: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub categories: Option<Vec<String>>,
    pub connected: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connection_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ComposioToolkitsResponse)]
#[serde(rename_all = "camelCase")]
pub struct ComposioToolkitsResponseDto {
    pub toolkits: Vec<ComposioToolkitDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ComposioMetaToolsResponse)]
#[serde(rename_all = "camelCase")]
pub struct ComposioMetaToolsResponseDto {
    pub session_id: String,
    pub tools: Vec<Map<String, Value>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ComposioMetaExecuteRequest)]
#[serde(rename_all = "camelCase")]
pub struct ComposioMetaExecuteRequestDto {
    pub session_id: String,
    pub tool_name: String,
    #[serde(default)]
    pub arguments: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ComposioExecuteResponse)]
#[serde(rename_all = "camelCase")]
pub struct ComposioExecuteResponseDto {
    pub successful: bool,
    pub data: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ComposioConnectRequest)]
#[serde(rename_all = "camelCase")]
pub struct ComposioConnectRequestDto {
    pub toolkit: String,
    #[serde(default)]
    pub callback_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ComposioConnectResponse)]
#[serde(rename_all = "camelCase")]
pub struct ComposioConnectResponseDto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redirect_url: Option<String>,
    pub connection_id: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = GatewayChatCompletionsRequest)]
pub struct GatewayChatCompletionsRequestDto {
    pub model: String,
    pub messages: Vec<Map<String, Value>>,
    #[serde(default)]
    pub stream: Option<bool>,
    #[serde(default)]
    pub max_tokens: Option<i64>,
    #[serde(default)]
    pub n: Option<i64>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = UserEvent)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum UserEventDto {
    #[serde(rename_all = "camelCase")]
    ThreadCreated { seq: u64, thread: ThreadSummaryDto },
    #[serde(rename_all = "camelCase")]
    ThreadUpdated { seq: u64, thread: ThreadSummaryDto },
    #[serde(rename_all = "camelCase")]
    ThreadDeleted { seq: u64, thread_id: String },
    #[serde(rename_all = "camelCase")]
    RunStarted {
        seq: u64,
        thread_id: String,
        run: RunInfoDto,
    },
    #[serde(rename_all = "camelCase")]
    RunFinished {
        seq: u64,
        thread_id: String,
        run: RunInfoDto,
    },
    #[serde(rename_all = "camelCase")]
    BlockStarted {
        seq: u64,
        thread_id: String,
        block: TimelineBlockDto,
    },
    #[serde(rename_all = "camelCase")]
    BlockDelta {
        seq: u64,
        thread_id: String,
        run_id: String,
        block_id: String,
        delta: String,
    },
    #[serde(rename_all = "camelCase")]
    BlockFinished {
        seq: u64,
        thread_id: String,
        block: TimelineBlockDto,
    },
    #[serde(rename_all = "camelCase")]
    WorkedItemStarted {
        seq: u64,
        thread_id: String,
        run_id: String,
        block_id: String,
        item: WorkedItemDto,
    },
    #[serde(rename_all = "camelCase")]
    WorkedItemDelta {
        seq: u64,
        thread_id: String,
        run_id: String,
        block_id: String,
        item_id: String,
        delta: String,
    },
    #[serde(rename_all = "camelCase")]
    WorkedItemFinished {
        seq: u64,
        thread_id: String,
        run_id: String,
        block_id: String,
        item: WorkedItemDto,
    },
    #[serde(rename_all = "camelCase")]
    InteractionRequired {
        seq: u64,
        thread_id: String,
        interaction: InteractionDto,
    },
    #[serde(rename_all = "camelCase")]
    InteractionResolved {
        seq: u64,
        thread_id: String,
        interaction: InteractionDto,
    },
    #[serde(rename_all = "camelCase")]
    UsageUpdated {
        seq: u64,
        thread_id: String,
        prompt_tokens: i64,
        context_window: i64,
    },
    #[serde(rename_all = "camelCase")]
    CompactionStarted {
        seq: u64,
        thread_id: String,
        block: TimelineBlockDto,
    },
    #[serde(rename_all = "camelCase")]
    CompactionFinished {
        seq: u64,
        thread_id: String,
        block: TimelineBlockDto,
    },
    #[serde(rename_all = "camelCase")]
    StatusUpdated {
        seq: u64,
        thread_id: String,
        status: Option<ThreadStatusDto>,
    },
    #[serde(rename_all = "camelCase")]
    BudgetUpdated { seq: u64, budget: BudgetStatusDto },
    #[serde(rename_all = "camelCase")]
    WorkspaceFilesChanged {
        seq: u64,
        workspace_uri: String,
        paths: Vec<String>,
    },
    #[serde(rename_all = "camelCase")]
    WorkspaceDeleted { seq: u64, workspace_uri: String },
    #[serde(rename_all = "camelCase")]
    ResyncRequired { seq: u64 },
    #[serde(rename_all = "camelCase")]
    Heartbeat { seq: u64 },
}

impl UserEventDto {
    #[must_use]
    pub const fn seq(&self) -> u64 {
        match self {
            Self::ThreadCreated { seq, .. }
            | Self::ThreadUpdated { seq, .. }
            | Self::ThreadDeleted { seq, .. }
            | Self::RunStarted { seq, .. }
            | Self::RunFinished { seq, .. }
            | Self::BlockStarted { seq, .. }
            | Self::BlockDelta { seq, .. }
            | Self::BlockFinished { seq, .. }
            | Self::WorkedItemStarted { seq, .. }
            | Self::WorkedItemDelta { seq, .. }
            | Self::WorkedItemFinished { seq, .. }
            | Self::InteractionRequired { seq, .. }
            | Self::InteractionResolved { seq, .. }
            | Self::UsageUpdated { seq, .. }
            | Self::CompactionStarted { seq, .. }
            | Self::CompactionFinished { seq, .. }
            | Self::StatusUpdated { seq, .. }
            | Self::BudgetUpdated { seq, .. }
            | Self::WorkspaceFilesChanged { seq, .. }
            | Self::WorkspaceDeleted { seq, .. }
            | Self::ResyncRequired { seq }
            | Self::Heartbeat { seq } => *seq,
        }
    }

    #[must_use]
    pub const fn event_name(&self) -> &'static str {
        match self {
            Self::ThreadCreated { .. } => "thread_created",
            Self::ThreadUpdated { .. } => "thread_updated",
            Self::ThreadDeleted { .. } => "thread_deleted",
            Self::RunStarted { .. } => "run_started",
            Self::RunFinished { .. } => "run_finished",
            Self::BlockStarted { .. } => "block_started",
            Self::BlockDelta { .. } => "block_delta",
            Self::BlockFinished { .. } => "block_finished",
            Self::WorkedItemStarted { .. } => "worked_item_started",
            Self::WorkedItemDelta { .. } => "worked_item_delta",
            Self::WorkedItemFinished { .. } => "worked_item_finished",
            Self::InteractionRequired { .. } => "interaction_required",
            Self::InteractionResolved { .. } => "interaction_resolved",
            Self::UsageUpdated { .. } => "usage_updated",
            Self::CompactionStarted { .. } => "compaction_started",
            Self::CompactionFinished { .. } => "compaction_finished",
            Self::StatusUpdated { .. } => "status_updated",
            Self::BudgetUpdated { .. } => "budget_updated",
            Self::WorkspaceFilesChanged { .. } => "workspace_files_changed",
            Self::WorkspaceDeleted { .. } => "workspace_deleted",
            Self::ResyncRequired { .. } => "resync_required",
            Self::Heartbeat { .. } => "heartbeat",
        }
    }
}
