use serde::{Deserialize, Serialize};

use super::views::{ActiveTurnView, ChatMessageView};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub enum ToolIcon {
    #[default]
    File,
    Folder,
    Terminal,
    Search,
    Globe,
    Book,
    Cpu,
    ZapOff,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct ToolDisplayInfo {
    pub label: String,
    pub active_label: String,
    pub filename: Option<String>,
    pub full_path: Option<String>,
    pub line_range: Option<String>,
    pub added_lines: Option<u32>,
    pub removed_lines: Option<u32>,
    pub target_text: Option<String>,
    pub icon: ToolIcon,
    pub opens_artifact: bool,
    pub connector: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct TurnUsage {
    pub context_tokens: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cached_tokens: u64,
    pub reasoning_tokens: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct BlobRef {
    pub blob_id: String,
    pub sha256: String,
    pub mime_type: String,
    pub size_bytes: u64,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct SessionRecordPage {
    pub messages: Vec<ChatMessageView>,
    pub has_more: bool,
    pub earliest_seq: Option<i64>,
    #[serde(default)]
    pub last_seq: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub title: Option<String>,
    pub workspace_path: Option<String>,
    pub updated_at: i64,
    pub context_tokens: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cached_tokens: i64,
    pub reasoning_tokens: i64,
    #[serde(default)]
    pub running: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema, utoipa::IntoParams))]
#[serde(rename_all = "camelCase")]
pub struct SessionPageRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct SessionPageResponse {
    pub items: Vec<SessionSummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub enum ToolStatus {
    Running,
    Done,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SessionStreamEvent {
    Committed {
        seq: i64,
        messages: Vec<ChatMessageView>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        usage: Option<TurnUsage>,
    },
    ActiveTurn {
        turn: ActiveTurnView,
    },
    Append {
        #[serde(rename = "runId")]
        run_id: String,
        rev: u64,
        #[serde(rename = "baseSeq")]
        base_seq: i64,
        #[serde(rename = "itemId")]
        item_id: String,
        #[serde(rename = "isReasoning")]
        is_reasoning: bool,
        delta: String,
    },
    FileInvalidated {
        path: String,
    },
    TurnCommitted {
        #[serde(rename = "runId")]
        run_id: String,
        #[serde(rename = "lastSeq")]
        last_seq: i64,
        messages: Vec<ChatMessageView>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        usage: Option<TurnUsage>,
    },
    Done {
        #[serde(rename = "lastSeq")]
        last_seq: i64,
        running: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    Heartbeat,
}

impl SessionStreamEvent {
    pub fn event_name(&self) -> &'static str {
        match self {
            Self::Committed { .. } => "committed",
            Self::ActiveTurn { .. } => "activeTurn",
            Self::Append { .. } => "append",
            Self::FileInvalidated { .. } => "fileInvalidated",
            Self::TurnCommitted { .. } => "turnCommitted",
            Self::Done { .. } => "done",
            Self::Heartbeat => "heartbeat",
        }
    }

    pub fn seq(&self) -> Option<i64> {
        match self {
            Self::Committed { seq, .. } => Some(*seq),
            Self::TurnCommitted { last_seq, .. } | Self::Done { last_seq, .. } => Some(*last_seq),
            Self::ActiveTurn { .. } | Self::Append { .. } | Self::FileInvalidated { .. } | Self::Heartbeat => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum UserEvent {
    SessionChanged {
        seq: u64,
        #[serde(rename = "sessionId")]
        session_id: String,
        workspace: String,
        running: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(rename = "lastSeq")]
        last_seq: i64,
        #[serde(rename = "updatedAt")]
        updated_at: i64,
    },
    SessionDeleted {
        seq: u64,
        #[serde(rename = "sessionId")]
        session_id: String,
        workspace: String,
    },
    ProjectsChanged {
        seq: u64,
    },
    BudgetChanged {
        seq: u64,
    },
    ResyncRequired {
        seq: u64,
        reason: String,
    },
    Heartbeat,
}

impl UserEvent {
    pub fn event_name(&self) -> &'static str {
        match self {
            Self::SessionChanged { .. } => "sessionChanged",
            Self::SessionDeleted { .. } => "sessionDeleted",
            Self::ProjectsChanged { .. } => "projectsChanged",
            Self::BudgetChanged { .. } => "budgetChanged",
            Self::ResyncRequired { .. } => "resyncRequired",
            Self::Heartbeat => "heartbeat",
        }
    }

    pub fn seq(&self) -> Option<u64> {
        match self {
            Self::SessionChanged { seq, .. }
            | Self::SessionDeleted { seq, .. }
            | Self::ProjectsChanged { seq }
            | Self::BudgetChanged { seq }
            | Self::ResyncRequired { seq, .. } => Some(*seq),
            Self::Heartbeat => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum DictationEvent {
    Partial { text: String },
    Final { text: String },
    Error { message: String },
    Stopped,
}
