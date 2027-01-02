use orch_protocol::{
    InteractionDto, PushPlatform, RunStatus, ThinkingLevel, ThreadStatusDto, ThreadSummaryDto,
    WorkspaceRefDto,
};
use serde_json::Value;

#[derive(Debug, Clone)]
pub struct StoredWorkspaceRecord {
    pub workspace_uri: String,
    pub label: String,
    pub repo_url: Option<String>,
    pub sandbox_id: Option<String>,
    pub last_used_at: String,
}

impl StoredWorkspaceRecord {
    #[must_use]
    pub fn into_ref_dto(self) -> WorkspaceRefDto {
        WorkspaceRefDto {
            workspace_uri: self.workspace_uri,
            label: self.label,
            repo_url: self.repo_url,
            last_used_at: self.last_used_at,
        }
    }
}

#[derive(Debug, Clone)]
pub struct StoredThreadRecord {
    pub id: String,
    pub title: String,
    /// Title is still the placeholder and should be generated from the first prompt.
    pub auto_title: bool,
    pub workspace_uri: String,
    pub workspace_label: String,
    pub model_id: String,
    pub thinking_level: ThinkingLevel,
    pub active_run_id: Option<String>,
    pub active_run_status: Option<RunStatus>,
    pub task_status: Option<ThreadStatusDto>,
    pub last_prompt_tokens: i64,
    pub last_cached_tokens: i64,
    pub total_input_tokens: i64,
    pub total_output_tokens: i64,
    pub total_reasoning_tokens: i64,
    pub total_cached_tokens: i64,
    pub summary: Option<String>,
    pub summary_up_to_seq: i64,
    pub created_at: String,
    pub updated_at: String,
}

impl StoredThreadRecord {
    #[must_use]
    pub fn to_summary_dto(&self) -> ThreadSummaryDto {
        ThreadSummaryDto {
            id: self.id.clone(),
            title: self.title.clone(),
            workspace_uri: self.workspace_uri.clone(),
            workspace_label: self.workspace_label.clone(),
            model_id: self.model_id.clone(),
            thinking_level: self.thinking_level,
            active_run_id: self.active_run_id.clone(),
            active_run_status: self.active_run_status,
            task_status: self.task_status.clone(),
            last_prompt_tokens: self.last_prompt_tokens,
            last_cached_tokens: self.last_cached_tokens,
            total_input_tokens: self.total_input_tokens,
            total_output_tokens: self.total_output_tokens,
            total_reasoning_tokens: self.total_reasoning_tokens,
            total_cached_tokens: self.total_cached_tokens,
            created_at: self.created_at.clone(),
            updated_at: self.updated_at.clone(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct StoredLlmMessage {
    pub seq: i64,
    pub role: String,
    pub message: Value,
}

#[derive(Debug, Clone)]
pub struct StoredPushEndpoint {
    pub id: String,
    pub platform: PushPlatform,
    pub fcm_token: Option<String>,
    pub web_subscription: Option<Value>,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct ThreadUsageDelta {
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub reasoning_tokens: i64,
    pub cached_tokens: i64,
}

#[derive(Debug, Clone, Default)]
pub struct ThreadPatch {
    pub title: Option<String>,
    pub auto_title: Option<bool>,
    pub model_id: Option<String>,
    pub thinking_level: Option<ThinkingLevel>,
    pub last_prompt_tokens: Option<i64>,
    pub last_cached_tokens: Option<i64>,
    pub usage_delta: Option<ThreadUsageDelta>,
    /// New compacted summary and the last LLM message seq it covers.
    pub summary: Option<(String, i64)>,
    pub task_status: Option<Option<ThreadStatusDto>>,
    /// Bump `updated_at` so the thread sorts as recently active.
    pub touch: bool,
}

#[derive(Debug, Clone)]
pub struct UpsertWorkspaceInput {
    pub user_id: String,
    pub workspace_uri: String,
    /// `None` keeps the stored label (or the default label on insert).
    pub label: Option<String>,
    /// `None` keeps the stored repository URL.
    pub repo_url: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CreateThreadInput {
    pub user_id: String,
    pub title: String,
    pub auto_title: bool,
    pub workspace_uri: String,
    pub model_id: String,
    pub thinking_level: ThinkingLevel,
}

#[derive(Debug, Clone)]
pub struct StoredInteractionRecord {
    pub user_id: String,
    pub interaction: InteractionDto,
}

#[derive(Debug, Clone)]
pub struct AuthHandoffRecord {
    pub code_challenge: String,
    pub firebase_uid: String,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PhoneClaimResult {
    Claimed,
    AlreadyClaimed,
}

#[derive(Debug, Clone)]
pub struct UpsertPushEndpointInput {
    /// Stable hash of the push token/endpoint, independent of the user.
    pub id: String,
    pub user_id: String,
    pub platform: PushPlatform,
    pub fcm_token: Option<String>,
    pub web_subscription: Option<Value>,
    pub device_label: Option<String>,
}

#[derive(Debug, Clone)]
pub struct StoredFileBaseline {
    pub path: String,
    pub base_content: String,
    pub latest_content: String,
}
