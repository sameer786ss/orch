use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use utoipa::ToSchema;

/// Implements `as_str` and strict `TryFrom<String>` for snake_case wire enums stored as TEXT.
macro_rules! text_enum {
    ($ty:ident { $($variant:ident => $text:literal),+ $(,)? }) => {
        impl $ty {
            #[must_use]
            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $text),+
                }
            }
        }

        impl TryFrom<String> for $ty {
            type Error = String;

            fn try_from(raw: String) -> Result<Self, Self::Error> {
                match raw.as_str() {
                    $($text => Ok(Self::$variant),)+
                    other => Err(format!("invalid {} value: {other}", stringify!($ty))),
                }
            }
        }
    };
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = ApiError)]
pub struct ApiErrorDto {
    pub error: String,
    pub code: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "snake_case")]
pub enum HealthStatus {
    Ok,
    Draining,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = HealthResponse)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponseDto {
    pub status: HealthStatus,
    pub version: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "snake_case")]
pub enum ThinkingLevel {
    Low,
    Medium,
    High,
}

text_enum!(ThinkingLevel { Low => "low", Medium => "medium", High => "high" });

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[serde(rename_all = "camelCase")]
pub struct AuthHandoffRequest {
    pub code_challenge: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[serde(rename_all = "camelCase")]
pub struct AuthHandoffResponse {
    pub code: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[serde(rename_all = "camelCase")]
pub struct AuthExchangeRequest {
    pub code: String,
    pub code_verifier: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = AuthExchangeResponse)]
#[serde(rename_all = "camelCase")]
pub struct AuthExchangeResponseDto {
    pub custom_token: String,
    pub user: AuthUserDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = AuthSessionResponse)]
#[serde(rename_all = "camelCase")]
pub struct AuthSessionResponseDto {
    pub user: AuthUserDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[serde(rename_all = "camelCase")]
pub struct DesktopAuthTokens {
    pub id_token: String,
    pub expires_at: i64,
    pub user: AuthUserDto,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = ModelModalities)]
#[serde(rename_all = "camelCase")]
pub struct ModelModalitiesDto {
    pub image: bool,
    pub file: bool,
}

impl ModelModalitiesDto {
    #[must_use]
    pub const fn any_media(self) -> bool {
        self.image || self.file
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = ModelOption)]
#[serde(rename_all = "camelCase")]
pub struct ModelOptionDto {
    pub id: String,
    pub provider: String,
    pub name: String,
    pub reasoning: bool,
    pub modalities: ModelModalitiesDto,
    pub structured_outputs: bool,
    pub context_window: i64,
    pub max_tokens: i64,
    pub thinking_levels: Vec<ThinkingLevel>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = ClientLimits)]
#[serde(rename_all = "camelCase")]
pub struct ClientLimitsDto {
    pub max_attachment_total_bytes: i64,
    pub max_attachment_file_bytes: i64,
    pub max_text_attachment_bytes: i64,
    pub max_attachment_count: i64,
    pub image_extensions: Vec<String>,
    pub file_extensions: Vec<String>,
    pub text_extensions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = BudgetStatus)]
#[serde(rename_all = "camelCase")]
pub struct BudgetStatusDto {
    pub month_start: String,
    pub spent_usd: f64,
    pub limit_usd: f64,
    pub remaining_usd: f64,
    pub exceeded: bool,
}

impl BudgetStatusDto {
    #[must_use]
    pub fn from_micro(month_start: String, spent_micro: i64, limit_micro: i64) -> Self {
        let to_usd = |micro: i64| micro as f64 / 1_000_000.0;
        Self {
            month_start,
            spent_usd: to_usd(spent_micro),
            limit_usd: to_usd(limit_micro),
            remaining_usd: to_usd((limit_micro - spent_micro).max(0)),
            exceeded: spent_micro >= limit_micro,
        }
    }

    pub fn ensure_available(&self) -> crate::OrchResult<()> {
        if !self.exceeded {
            return Ok(());
        }
        Err(crate::OrchError::rate_limited(
            format!(
                "Monthly free compute credit of ${:.2} reached. Resets on the 1st of next month.",
                self.limit_usd
            ),
            crate::error_codes::BUDGET_EXCEEDED,
        ))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = RegisterWorkspaceRequest)]
#[serde(rename_all = "camelCase")]
pub struct RegisterWorkspaceRequestDto {
    pub label: String,
    #[serde(default)]
    pub workspace_uri: Option<String>,
    #[serde(default)]
    pub repo_url: Option<String>,
    #[serde(default)]
    pub init_git: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[serde(rename_all = "camelCase")]
pub struct WarmWorkspaceRequest {
    pub workspace_uri: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    Running,
    WaitingInteraction,
    Completed,
    Failed,
    Cancelled,
}

text_enum!(RunStatus {
    Running => "running",
    WaitingInteraction => "waiting_interaction",
    Completed => "completed",
    Failed => "failed",
    Cancelled => "cancelled",
});

impl RunStatus {
    #[must_use]
    pub const fn is_active(self) -> bool {
        matches!(self, Self::Running | Self::WaitingInteraction)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "camelCase")]
pub enum ToolIcon {
    File,
    Folder,
    Terminal,
    Search,
    Globe,
    Book,
    Cpu,
    Tasks,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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

impl ToolDisplayDto {
    #[must_use]
    pub fn new(label: impl Into<String>, active_label: impl Into<String>, icon: ToolIcon) -> Self {
        Self {
            label: label.into(),
            active_label: active_label.into(),
            icon,
            filename: None,
            full_path: None,
            line_range: None,
            target_text: None,
            connector: None,
            opens_artifact: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "snake_case")]
pub enum WorkedToolCallStatus {
    Running,
    WaitingApproval,
    Completed,
    Error,
    Denied,
}

impl WorkedToolCallStatus {
    #[must_use]
    pub const fn is_open(self) -> bool {
        matches!(self, Self::Running | Self::WaitingApproval)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = WorkedToolCallItem)]
#[serde(rename_all = "camelCase")]
pub struct WorkedToolCallItemDto {
    pub id: String,
    pub tool_call_id: String,
    pub tool_name: String,
    pub display: ToolDisplayDto,
    pub status: WorkedToolCallStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
}

#[must_use]
pub fn format_tool_result_value(result: Option<&Value>) -> Option<String> {
    match result {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => (!s.trim().is_empty()).then(|| s.clone()),
        Some(other) => serde_json::to_string_pretty(other).ok(),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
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

    pub fn close(&mut self, now_ms: i64, reason: &str) {
        match self {
            Self::Thought(t) => {
                if t.finished_at.is_none() {
                    t.finished_at = Some(now_ms);
                    t.duration_ms = Some((now_ms - t.started_at).max(0));
                }
            }
            Self::ToolCall(tc) => {
                if tc.status.is_open() {
                    tc.status = WorkedToolCallStatus::Error;
                    tc.result = format_tool_result_value(Some(&serde_json::json!({ "error": reason })));
                }
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "snake_case")]
pub enum CompactionStatus {
    Running,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = TimelineBlock)]
#[serde(rename_all = "camelCase")]
pub struct TimelineBlockDto {
    pub id: String,
    pub thread_id: String,
    pub run_id: String,
    pub seq: i64,
    pub started_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<i64>,
    #[serde(flatten)]
    pub body: TimelineBlockBody,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TimelineBlockBody {
    #[serde(rename_all = "camelCase")]
    User {
        text: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<AttachmentInputDto>,
    },
    #[serde(rename_all = "camelCase")]
    Response { text: String },
    #[serde(rename_all = "camelCase")]
    Worked { items: Vec<WorkedItemDto> },
    #[serde(rename_all = "camelCase")]
    Compaction {
        status: CompactionStatus,
        tokens_before: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tokens_after: Option<i64>,
        context_window: i64,
        threshold_pct: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        summary: Option<String>,
    },
}

impl TimelineBlockBody {
    #[must_use]
    pub const fn kind_str(&self) -> &'static str {
        match self {
            Self::User { .. } => "user",
            Self::Response { .. } => "response",
            Self::Worked { .. } => "worked",
            Self::Compaction { .. } => "compaction",
        }
    }
}

impl TimelineBlockDto {
    #[must_use]
    pub fn new(thread_id: &str, run_id: &str, started_at: i64, body: TimelineBlockBody) -> Self {
        Self {
            id: crate::new_id("blk"),
            thread_id: thread_id.to_string(),
            run_id: run_id.to_string(),
            seq: 0,
            started_at,
            finished_at: None,
            duration_ms: None,
            body,
        }
    }

    pub fn finish(&mut self, now_ms: i64) {
        if self.finished_at.is_none() {
            self.finished_at = Some(now_ms);
            self.duration_ms = Some((now_ms - self.started_at).max(0));
        }
    }

    /// Closes a block left open by an interrupted run, including its open worked items.
    pub fn close_interrupted(&mut self, now_ms: i64, reason: &str) {
        match &mut self.body {
            TimelineBlockBody::Worked { items } => {
                for item in items {
                    item.close(now_ms, reason);
                }
            }
            TimelineBlockBody::Compaction { status, .. } => {
                if *status == CompactionStatus::Running {
                    *status = CompactionStatus::Failed;
                }
            }
            TimelineBlockBody::User { .. } | TimelineBlockBody::Response { .. } => {}
        }
        self.finish(now_ms);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "snake_case")]
pub enum ApprovalDecision {
    AllowOnce,
    AlwaysAllowCommand,
    AlwaysAllowWorkspace,
    Deny,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "snake_case")]
pub enum InteractionStatus {
    Pending,
    Resolved,
    Expired,
}

text_enum!(InteractionStatus {
    Pending => "pending",
    Resolved => "resolved",
    Expired => "expired",
});

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = Interaction)]
#[serde(rename_all = "camelCase")]
pub struct InteractionDto {
    pub id: String,
    pub run_id: String,
    pub thread_id: String,
    pub tool_call_id: String,
    pub status: InteractionStatus,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<String>,
    #[serde(flatten)]
    pub kind: InteractionKind,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum InteractionKind {
    #[serde(rename_all = "camelCase")]
    Approval {
        tool_name: String,
        command: String,
        cwd: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        decision: Option<ApprovalDecision>,
    },
    #[serde(rename_all = "camelCase")]
    Question {
        question: String,
        options: Vec<String>,
        allow_free_text: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        answer: Option<String>,
    },
}

impl InteractionKind {
    #[must_use]
    pub const fn kind_str(&self) -> &'static str {
        match self {
            Self::Approval { .. } => "approval",
            Self::Question { .. } => "question",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = ToolPolicy)]
#[serde(rename_all = "camelCase")]
pub struct ToolPolicyDto {
    pub id: String,
    pub workspace_uri: String,
    pub pattern: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "snake_case")]
pub enum TaskStepStatus {
    Pending,
    InProgress,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = TaskStep)]
#[serde(rename_all = "camelCase")]
pub struct TaskStepDto {
    pub id: String,
    pub title: String,
    pub status: TaskStepStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = ThreadStatus)]
#[serde(rename_all = "camelCase")]
pub struct ThreadStatusDto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub steps: Vec<TaskStepDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
    #[serde(default)]
    pub last_cached_tokens: i64,
    #[serde(default)]
    pub total_input_tokens: i64,
    #[serde(default)]
    pub total_output_tokens: i64,
    #[serde(default)]
    pub total_reasoning_tokens: i64,
    #[serde(default)]
    pub total_cached_tokens: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = ThreadSnapshotResponse)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSnapshotResponseDto {
    pub thread: ThreadSummaryDto,
    pub active_run: Option<RunInfoDto>,
    pub blocks: Vec<TimelineBlockDto>,
    pub pending_interactions: Vec<InteractionDto>,
    pub snapshot_seq: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = CreateThreadRequest)]
#[serde(rename_all = "camelCase")]
pub struct CreateThreadRequestDto {
    #[serde(default)]
    pub workspace_uri: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub thinking_level: Option<ThinkingLevel>,
    #[serde(default)]
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = SteerRunRequest)]
#[serde(rename_all = "camelCase")]
pub struct SteerRunRequestDto {
    pub text: String,
    #[serde(default)]
    pub attachments: Vec<AttachmentInputDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = StartRunResponse)]
#[serde(rename_all = "camelCase")]
pub struct StartRunResponseDto {
    pub run: RunInfoDto,
    pub user_block: TimelineBlockDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "snake_case")]
pub enum PushPlatform {
    AndroidFcm,
    WebPush,
}

text_enum!(PushPlatform { AndroidFcm => "android_fcm", WebPush => "web_push" });

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[serde(rename_all = "camelCase")]
pub struct PushSubscriptionKeys {
    pub p256dh: String,
    pub auth: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[serde(rename_all = "camelCase")]
pub struct WebPushSubscription {
    pub endpoint: String,
    pub keys: PushSubscriptionKeys,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[schema(as = TerminalClientFrame)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TerminalClientFrameDto {
    Resize { cols: u16, rows: u16 },
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[schema(as = TerminalServerFrame)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TerminalServerFrameDto {
    Exit { code: i32 },
    Error { message: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = TranscribeTokenResponse)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeTokenResponseDto {
    pub token: String,
    pub expires_in_secs: i64,
    pub max_session_secs: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = FileListResponse)]
#[serde(rename_all = "camelCase")]
pub struct FileListResponseDto {
    pub workspace_uri: String,
    pub entries: Vec<DirEntryDto>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = FileSearchResponse)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchResponseDto {
    pub matches: Vec<FileSearchMatchDto>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = WebSearchArgs)]
#[serde(rename_all = "camelCase")]
pub struct WebSearchArgsDto {
    pub query: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = WebSearchResponse)]
#[serde(rename_all = "camelCase")]
pub struct WebSearchResponseDto {
    pub query: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
    pub results: Vec<WebSearchResultItemDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = ComposioToolkit)]
#[serde(rename_all = "camelCase")]
pub struct ComposioToolkitDto {
    pub slug: String,
    pub name: String,
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logo: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub categories: Vec<String>,
    pub connected: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connection_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = ComposioToolkitsResponse)]
#[serde(rename_all = "camelCase")]
pub struct ComposioToolkitsResponseDto {
    pub toolkits: Vec<ComposioToolkitDto>,
}

/// Composio Tool Router session. `session_id` is an opaque, user-bound signed handle.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = ComposioMetaToolsResponse)]
#[serde(rename_all = "camelCase")]
pub struct ComposioMetaToolsResponseDto {
    pub session_id: String,
    pub tools: Vec<Map<String, Value>>,
    /// Display names of the toolkits the user has connected.
    pub connected_toolkits: Vec<String>,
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = ComposioConnectRequest)]
#[serde(rename_all = "camelCase")]
pub struct ComposioConnectRequestDto {
    pub toolkit: String,
    #[serde(default)]
    pub callback_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = ComposioConnectResponse)]
#[serde(rename_all = "camelCase")]
pub struct ComposioConnectResponseDto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redirect_url: Option<String>,
    pub connection_id: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[schema(as = GatewayResponsesRequest)]
pub struct GatewayResponsesRequestDto {
    pub model: String,
    pub input: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    #[serde(default)]
    pub stream: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<i64>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[schema(as = UserEvent)]
pub struct UserEventDto {
    pub seq: u64,
    #[serde(flatten)]
    pub payload: UserEventPayload,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum UserEventPayload {
    #[serde(rename_all = "camelCase")]
    ThreadCreated { thread: ThreadSummaryDto },
    #[serde(rename_all = "camelCase")]
    ThreadUpdated { thread: ThreadSummaryDto },
    #[serde(rename_all = "camelCase")]
    ThreadDeleted { thread_id: String },
    #[serde(rename_all = "camelCase")]
    RunStarted { thread_id: String, run: RunInfoDto },
    #[serde(rename_all = "camelCase")]
    RunFinished { thread_id: String, run: RunInfoDto },
    #[serde(rename_all = "camelCase")]
    BlockStarted {
        thread_id: String,
        block: TimelineBlockDto,
    },
    #[serde(rename_all = "camelCase")]
    BlockDelta {
        thread_id: String,
        run_id: String,
        block_id: String,
        delta: String,
    },
    #[serde(rename_all = "camelCase")]
    BlockFinished {
        thread_id: String,
        block: TimelineBlockDto,
    },
    #[serde(rename_all = "camelCase")]
    WorkedItemStarted {
        thread_id: String,
        run_id: String,
        block_id: String,
        item: WorkedItemDto,
    },
    #[serde(rename_all = "camelCase")]
    WorkedItemDelta {
        thread_id: String,
        run_id: String,
        block_id: String,
        item_id: String,
        delta: String,
    },
    #[serde(rename_all = "camelCase")]
    WorkedItemFinished {
        thread_id: String,
        run_id: String,
        block_id: String,
        item: WorkedItemDto,
    },
    #[serde(rename_all = "camelCase")]
    InteractionRequired {
        thread_id: String,
        interaction: InteractionDto,
    },
    #[serde(rename_all = "camelCase")]
    InteractionResolved {
        thread_id: String,
        interaction: InteractionDto,
    },
    #[serde(rename_all = "camelCase")]
    UsageUpdated {
        thread_id: String,
        prompt_tokens: i64,
        #[serde(default)]
        cached_tokens: i64,
        #[serde(default)]
        total_input_tokens: i64,
        #[serde(default)]
        total_output_tokens: i64,
        #[serde(default)]
        total_reasoning_tokens: i64,
        #[serde(default)]
        total_cached_tokens: i64,
        context_window: i64,
    },
    #[serde(rename_all = "camelCase")]
    CompactionStarted {
        thread_id: String,
        block: TimelineBlockDto,
    },
    #[serde(rename_all = "camelCase")]
    CompactionFinished {
        thread_id: String,
        block: TimelineBlockDto,
    },
    #[serde(rename_all = "camelCase")]
    StatusUpdated {
        thread_id: String,
        status: Option<ThreadStatusDto>,
    },
    #[serde(rename_all = "camelCase")]
    BudgetUpdated { budget: BudgetStatusDto },
    #[serde(rename_all = "camelCase")]
    WorkspaceFilesChanged {
        workspace_uri: String,
        paths: Vec<String>,
        /// Too many changes to enumerate; clients should reload the whole tree.
        #[serde(default)]
        full_rescan: bool,
    },
    #[serde(rename_all = "camelCase")]
    WorkspaceDeleted { workspace_uri: String },
    ResyncRequired,
    Heartbeat,
}

impl UserEventPayload {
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
            Self::ResyncRequired => "resync_required",
            Self::Heartbeat => "heartbeat",
        }
    }

    /// Connection-level signals that do not advance the sequence and are never replayed.
    #[must_use]
    pub const fn is_ephemeral(&self) -> bool {
        matches!(self, Self::ResyncRequired | Self::Heartbeat)
    }
}
