use serde::{Deserialize, Serialize};
use serde_json::Value;

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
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
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum HistoryUserPart {
    Text {
        text: String,
    },
    Image {
        #[serde(rename = "blobId")]
        blob_id: String,
        sha256: String,
        #[serde(rename = "mimeType")]
        mime_type: String,
        #[serde(rename = "sizeBytes")]
        size_bytes: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        width: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        height: Option<u32>,
        name: String,
    },
    Document {
        #[serde(rename = "blobId")]
        blob_id: String,
        sha256: String,
        #[serde(rename = "mimeType")]
        mime_type: String,
        #[serde(rename = "sizeBytes")]
        size_bytes: u64,
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        path: Option<String>,
    },
    WorkspaceFile {
        path: String,
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[serde(rename = "lineRange")]
        line_range: Option<String>,
        #[serde(default)]
        #[serde(rename = "isMention")]
        is_mention: bool,
    },
    Note {
        text: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ChatEvent {
    User {
        content: Vec<HistoryUserPart>,
    },
    WorkStart,
    WorkStop {
        #[serde(rename = "durationSeconds")]
        duration_seconds: u64,
        stopped: bool,
    },
    ReasoningStart,
    ReasoningDelta {
        text: String,
    },
    ReasoningStop {
        #[serde(rename = "durationSeconds")]
        duration_seconds: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    TextDelta {
        text: String,
    },
    TextStop {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    ToolStart {
        id: String,
        name: String,
        arguments: Value,
        display: ToolDisplayInfo,
    },
    ToolResult {
        #[serde(rename = "callId")]
        call_id: String,
        #[serde(rename = "isError")]
        is_error: bool,
        output: String,
    },
    ToolCall {
        id: String,
        name: String,
        arguments: Value,
        display: ToolDisplayInfo,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        output: Option<String>,
        #[serde(default, skip_serializing_if = "is_false")]
        #[serde(rename = "isError")]
        is_error: bool,
    },
    FileWritten {
        path: String,
    },
    Usage(TurnUsage),
    Notice {
        message: String,
    },
    Compacted {
        id: String,
        #[serde(rename = "originalMessageCount")]
        original_message_count: u64,
        ts: i64,
        #[serde(rename = "contextTokens")]
        context_tokens: u64,
    },
    Cancelled,
    Error {
        message: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        code: Option<String>,
    },
    Done,
}

impl ChatEvent {
    pub fn event_name(&self) -> &'static str {
        match self {
            Self::User { .. } => "user",
            Self::WorkStart => "workStart",
            Self::WorkStop { .. } => "workStop",
            Self::ReasoningStart => "reasoningStart",
            Self::ReasoningDelta { .. } => "reasoningDelta",
            Self::ReasoningStop { .. } => "reasoningStop",
            Self::TextDelta { .. } => "textDelta",
            Self::TextStop { .. } => "textStop",
            Self::ToolStart { .. } => "toolStart",
            Self::ToolResult { .. } => "toolResult",
            Self::ToolCall { .. } => "toolCall",
            Self::FileWritten { .. } => "fileWritten",
            Self::Usage(_) => "usage",
            Self::Notice { .. } => "notice",
            Self::Compacted { .. } => "compacted",
            Self::Cancelled => "cancelled",
            Self::Error { .. } => "error",
            Self::Done => "done",
        }
    }

    pub fn is_done(&self) -> bool {
        matches!(self, Self::Done)
    }

    pub fn notice(message: impl Into<String>) -> Self {
        Self::Notice {
            message: message.into(),
        }
    }

    pub fn error(message: impl Into<String>) -> Self {
        Self::Error {
            message: message.into(),
            code: Some("local".to_string()),
        }
    }

    pub fn error_with_code(message: impl Into<String>, code: impl Into<String>) -> Self {
        Self::Error {
            message: message.into(),
            code: Some(code.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct SessionRecord {
    pub seq: i64,
    pub event: ChatEvent,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct SessionRecordPage {
    pub records: Vec<SessionRecord>,
    pub has_more: bool,
    pub earliest_seq: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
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
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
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
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[serde(rename_all = "camelCase")]
pub struct SessionPageResponse {
    pub items: Vec<SessionSummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "camelCase")]
pub enum ToolStatus {
    Running,
    Done,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LiveTurnItem {
    Work {
        active: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[serde(rename = "durationSeconds")]
        duration_seconds: Option<u64>,
        #[serde(default)]
        stopped: bool,
    },
    Reasoning {
        text: String,
        active: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[serde(rename = "durationSeconds")]
        duration_seconds: Option<u64>,
    },
    ToolCall {
        id: String,
        name: String,
        arguments: Value,
        display: ToolDisplayInfo,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        output: Option<String>,
        status: ToolStatus,
    },
    Text {
        text: String,
        active: bool,
    },
    Compacted {
        id: String,
        #[serde(rename = "originalMessageCount")]
        original_message_count: u64,
        ts: i64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ActiveTurnSnapshot {
    pub run_id: String,
    pub rev: u64,
    pub base_seq: i64,
    pub items: Vec<LiveTurnItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<TurnUsage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SessionStreamEvent {
    Entry {
        record: SessionRecord,
    },
    LiveSnapshot {
        snapshot: ActiveTurnSnapshot,
    },
    Delta {
        #[serde(rename = "runId")]
        run_id: String,
        rev: u64,
        #[serde(rename = "baseSeq")]
        base_seq: i64,
        event: ChatEvent,
    },
    TurnCommitted {
        #[serde(rename = "runId")]
        run_id: String,
        #[serde(rename = "lastSeq")]
        last_seq: i64,
    },
    Done {
        #[serde(rename = "lastSeq")]
        last_seq: i64,
        running: bool,
    },
    Heartbeat,
}

impl SessionStreamEvent {
    pub fn event_name(&self) -> &'static str {
        match self {
            Self::Entry { .. } => "entry",
            Self::LiveSnapshot { .. } => "liveSnapshot",
            Self::Delta { .. } => "delta",
            Self::TurnCommitted { .. } => "turnCommitted",
            Self::Done { .. } => "done",
            Self::Heartbeat => "heartbeat",
        }
    }

    pub fn to_sse_block(&self) -> String {
        match serde_json::to_string(self) {
            Ok(data) => format!("event: {}\ndata: {data}\n\n", self.event_name()),
            Err(_) => {
                "event: done\ndata: {\"type\":\"done\",\"lastSeq\":0,\"running\":false}\n\n"
                    .to_string()
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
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

    pub fn to_sse_block(&self) -> String {
        match serde_json::to_string(self) {
            Ok(data) => format!("event: {}\ndata: {data}\n\n", self.event_name()),
            Err(_) => "event: heartbeat\ndata: {\"type\":\"heartbeat\"}\n\n".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TerminalEvent {
    Data { data: String },
    Exit,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum DictationEvent {
    Partial { text: String },
    Final { text: String },
    Stopped,
    Error { message: String },
}
