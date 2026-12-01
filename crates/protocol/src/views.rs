use serde::{Deserialize, Serialize};

use crate::events::{ToolDisplayInfo, ToolStatus, TurnUsage};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(rename_all = "camelCase")]
pub enum MessageRole {
    User,
    Assistant,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[serde(rename_all = "camelCase")]
pub struct AttachmentView {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blob_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_range: Option<String>,
    pub is_image: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum MessageItemView {
    Work {
        id: String,
        active: bool,
        #[serde(rename = "durationSeconds")]
        duration_seconds: Option<u64>,
        stopped: bool,
    },
    Reasoning {
        id: String,
        text: String,
        active: bool,
        #[serde(rename = "durationSeconds")]
        duration_seconds: Option<u64>,
    },
    ToolCall {
        id: String,
        name: String,
        #[serde(rename = "argumentsJson")]
        arguments_json: String,
        display: ToolDisplayInfo,
        output: Option<String>,
        status: ToolStatus,
    },
    Text {
        id: String,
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
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[serde(rename_all = "camelCase")]
pub struct ChatMessageView {
    pub id: String,
    pub role: MessageRole,
    pub text: Option<String>,
    pub items: Vec<MessageItemView>,
    pub attachments: Vec<AttachmentView>,
    pub streaming: bool,
    pub error: Option<String>,
    pub notice: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[serde(rename_all = "camelCase")]
pub struct ActiveTurnView {
    pub run_id: String,
    pub rev: u64,
    pub base_seq: i64,
    pub message: ChatMessageView,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<TurnUsage>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Record))]
#[serde(rename_all = "camelCase")]
pub struct SessionViewState {
    pub session_id: String,
    pub messages: Vec<ChatMessageView>,
    pub optimistic_user: Option<ChatMessageView>,
    pub active_turn: Option<ActiveTurnView>,
    pub has_more: bool,
    pub earliest_seq: Option<i64>,
    pub last_seq: i64,
    pub usage: Option<TurnUsage>,
    pub streaming: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[cfg_attr(feature = "uniffi", derive(uniffi::Enum))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SessionPatch {
    SessionReset {
        #[serde(rename = "sessionId")]
        session_id: String,
        messages: Vec<ChatMessageView>,
        #[serde(rename = "hasMore")]
        has_more: bool,
        #[serde(rename = "earliestSeq")]
        earliest_seq: Option<i64>,
        #[serde(rename = "lastSeq")]
        last_seq: i64,
        #[serde(rename = "activeTurn")]
        active_turn: Option<ActiveTurnView>,
        usage: Option<TurnUsage>,
    },
    HistoryPrepended {
        messages: Vec<ChatMessageView>,
        #[serde(rename = "hasMore")]
        has_more: bool,
        #[serde(rename = "earliestSeq")]
        earliest_seq: Option<i64>,
    },
    OptimisticUserSet {
        message: Option<ChatMessageView>,
    },
    ActiveTurnUpdated {
        turn: ActiveTurnView,
    },
    ActiveTextAppended {
        #[serde(rename = "runId")]
        run_id: String,
        rev: u64,
        #[serde(rename = "itemId")]
        item_id: String,
        #[serde(rename = "isReasoning")]
        is_reasoning: bool,
        delta: String,
    },
    TurnCommitted {
        #[serde(rename = "runId")]
        run_id: Option<String>,
        messages: Vec<ChatMessageView>,
        #[serde(rename = "lastSeq")]
        last_seq: i64,
        usage: Option<TurnUsage>,
        #[serde(rename = "stillStreaming")]
        still_streaming: bool,
    },
    FileInvalidated {
        path: String,
    },
    SessionError {
        message: String,
    },
}
