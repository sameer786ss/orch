use orch_protocol::{
    ApprovalDecision, PushPlatform, RunInfoDto, ThinkingLevel, ThreadStatusDto, ThreadSummaryDto,
    TimelineBlockDto, ToolPolicyDto, ToolPolicyScope, WorkspaceRefDto,
};
use serde_json::Value;

#[derive(Debug, Clone)]
pub struct StoredWorkspaceRecord {
    pub user_id: String,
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
    pub user_id: String,
    pub title: String,
    pub workspace_uri: String,
    pub workspace_label: String,
    pub model_id: String,
    pub thinking_level: ThinkingLevel,
    pub active_run_id: Option<String>,
    pub active_run_status: Option<orch_protocol::RunStatus>,
    pub task_status: Option<ThreadStatusDto>,
    pub last_prompt_tokens: i64,
    pub summary: Option<String>,
    pub summary_up_to_seq: i64,
    pub created_at: String,
    pub updated_at: String,
}

impl StoredThreadRecord {
    #[must_use]
    pub fn into_summary_dto(self) -> ThreadSummaryDto {
        ThreadSummaryDto {
            id: self.id,
            title: self.title,
            workspace_uri: self.workspace_uri,
            workspace_label: self.workspace_label,
            model_id: self.model_id,
            thinking_level: self.thinking_level,
            active_run_id: self.active_run_id,
            active_run_status: self.active_run_status,
            task_status: self.task_status,
            last_prompt_tokens: self.last_prompt_tokens,
            created_at: self.created_at,
            updated_at: self.updated_at,
        }
    }
}

#[derive(Debug, Clone)]
pub struct StoredLlmMessage {
    pub id: String,
    pub thread_id: String,
    pub seq: i64,
    pub role: String,
    pub message_json: Value,
    pub created_at: String,
}

#[derive(Debug, Clone)]
pub struct StoredPushEndpoint {
    pub id: String,
    pub user_id: String,
    pub platform: PushPlatform,
    pub fcm_token: Option<String>,
    pub web_subscription_json: Option<Value>,
    pub device_label: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default)]
pub struct ThreadPatch {
    pub title: Option<String>,
    pub model_id: Option<String>,
    pub thinking_level: Option<ThinkingLevel>,
    pub workspace_uri: Option<String>,
    pub workspace_label: Option<String>,
    pub last_prompt_tokens: Option<i64>,
    pub summary: Option<Option<String>>,
    pub summary_up_to_seq: Option<i64>,
    pub task_status: Option<Option<ThreadStatusDto>>,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone)]
pub struct UpsertWorkspaceInput {
    pub user_id: String,
    pub workspace_uri: String,
    pub label: String,
    pub repo_url: Option<String>,
    pub sandbox_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CreateThreadInput {
    pub id: String,
    pub user_id: String,
    pub title: String,
    pub workspace_uri: String,
    pub workspace_label: String,
    pub model_id: String,
    pub thinking_level: ThinkingLevel,
}

#[derive(Debug, Clone)]
pub struct CreateToolPolicyInput {
    pub id: String,
    pub user_id: String,
    pub scope: ToolPolicyScope,
    pub workspace_uri: Option<String>,
    pub pattern: String,
}

#[derive(Debug, Clone)]
pub struct InteractionResolution {
    pub decision: Option<ApprovalDecision>,
    pub answer: Option<String>,
}

#[derive(Debug, Clone)]
pub struct StoredInteractionRecord {
    pub user_id: String,
    pub interaction: orch_protocol::InteractionDto,
}

#[derive(Debug, Clone)]
pub struct AuthHandoffRecord {
    pub code: String,
    pub code_challenge: String,
    pub firebase_uid: String,
    pub expires_at: String,
}

#[derive(Debug, Clone)]
pub enum PhoneClaimResult {
    Claimed,
    AlreadyClaimedBy(String),
}

#[derive(Debug, Clone)]
pub struct UpsertPushEndpointInput {
    pub id: String,
    pub user_id: String,
    pub platform: PushPlatform,
    pub fcm_token: Option<String>,
    pub web_subscription_json: Option<Value>,
    pub device_label: Option<String>,
}

pub type NewTimelineBlock = TimelineBlockDto;
pub type ActiveRun = RunInfoDto;
pub type SavedPolicy = ToolPolicyDto;
