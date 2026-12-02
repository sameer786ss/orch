use serde::{Deserialize, Serialize};

use crate::events::{ActiveTurnSnapshot, ChatEvent, LiveTurnItem, ToolDisplayInfo, ToolStatus, TurnUsage};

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

pub fn finalize_snapshot_items(items: &mut [LiveTurnItem], interrupted: bool) {
    for item in items.iter_mut() {
        match item {
            LiveTurnItem::Work { active, stopped, .. } if *active => {
                *active = false;
                if interrupted {
                    *stopped = true;
                }
            }
            LiveTurnItem::Reasoning { active, .. } | LiveTurnItem::Text { active, .. } if *active => {
                *active = false;
            }
            LiveTurnItem::ToolCall { status, .. } if *status == ToolStatus::Running => {
                *status = if interrupted { ToolStatus::Error } else { ToolStatus::Done };
            }
            _ => {}
        }
    }
}

pub fn apply_event_to_snapshot(snapshot: &mut ActiveTurnSnapshot, event: &ChatEvent) {
    match event {
        ChatEvent::WorkStart => {
            if !matches!(snapshot.items.last(), Some(LiveTurnItem::Work { active: true, .. })) {
                snapshot.items.push(LiveTurnItem::Work {
                    active: true,
                    duration_seconds: None,
                    stopped: false,
                });
            }
        }
        ChatEvent::WorkStop { duration_seconds, stopped } => {
            if let Some(LiveTurnItem::Work { active, duration_seconds: dur, stopped: st }) = snapshot
                .items
                .iter_mut()
                .rev()
                .find(|i| matches!(i, LiveTurnItem::Work { active: true, .. }))
            {
                *active = false;
                *dur = Some(*duration_seconds);
                *st = *stopped;
            }
        }
        ChatEvent::ReasoningStart => {
            if !matches!(snapshot.items.last(), Some(LiveTurnItem::Reasoning { active: true, .. })) {
                snapshot.items.push(LiveTurnItem::Reasoning {
                    text: String::new(),
                    active: true,
                    duration_seconds: None,
                });
            }
        }
        ChatEvent::ReasoningDelta { text } => {
            if let Some(LiveTurnItem::Reasoning { text: buf, active: true, .. }) = snapshot.items.last_mut() {
                buf.push_str(text);
            } else {
                snapshot.items.push(LiveTurnItem::Reasoning {
                    text: text.clone(),
                    active: true,
                    duration_seconds: None,
                });
            }
        }
        ChatEvent::ReasoningStop { duration_seconds, text } => {
            if let Some(LiveTurnItem::Reasoning { text: buf, active, duration_seconds: dur }) = snapshot
                .items
                .iter_mut()
                .rev()
                .find(|i| matches!(i, LiveTurnItem::Reasoning { active: true, .. }))
            {
                if let Some(final_text) = text.as_ref().filter(|s| !s.is_empty()) {
                    *buf = final_text.clone();
                }
                *active = false;
                *dur = Some(*duration_seconds);
            } else if let Some(final_text) = text.as_ref().filter(|s| !s.is_empty()) {
                snapshot.items.push(LiveTurnItem::Reasoning {
                    text: final_text.clone(),
                    active: false,
                    duration_seconds: Some(*duration_seconds),
                });
            }
        }
        ChatEvent::TextDelta { text } => {
            if let Some(LiveTurnItem::Text { text: buf, active: true }) = snapshot.items.last_mut() {
                buf.push_str(text);
            } else {
                snapshot.items.push(LiveTurnItem::Text { text: text.clone(), active: true });
            }
        }
        ChatEvent::TextStop { text } => {
            if let Some(LiveTurnItem::Text { text: buf, active }) = snapshot
                .items
                .iter_mut()
                .rev()
                .find(|i| matches!(i, LiveTurnItem::Text { active: true, .. }))
            {
                if let Some(final_text) = text.as_ref().filter(|s| !s.is_empty()) {
                    *buf = final_text.clone();
                }
                *active = false;
            } else if let Some(final_text) = text.as_ref().filter(|s| !s.is_empty()) {
                snapshot.items.push(LiveTurnItem::Text { text: final_text.clone(), active: false });
            }
        }
        ChatEvent::ToolStart { id, name, arguments, display } => {
            snapshot.items.push(LiveTurnItem::ToolCall {
                id: id.clone(),
                name: name.clone(),
                arguments: arguments.clone(),
                display: display.clone(),
                output: None,
                status: ToolStatus::Running,
            });
        }
        ChatEvent::ToolResult { call_id, is_error, output } => {
            if let Some(LiveTurnItem::ToolCall { output: out, status, .. }) = snapshot
                .items
                .iter_mut()
                .rev()
                .find(|i| matches!(i, LiveTurnItem::ToolCall { id, .. } if id == call_id))
            {
                *out = Some(output.clone());
                *status = if *is_error { ToolStatus::Error } else { ToolStatus::Done };
            }
        }
        ChatEvent::ToolCall { id, name, arguments, display, output, is_error } => {
            snapshot.items.push(LiveTurnItem::ToolCall {
                id: id.clone(),
                name: name.clone(),
                arguments: arguments.clone(),
                display: display.clone(),
                output: output.clone(),
                status: if *is_error { ToolStatus::Error } else { ToolStatus::Done },
            });
        }
        ChatEvent::Compacted { id, original_message_count, ts, .. } => {
            snapshot.items.push(LiveTurnItem::Compacted {
                id: id.clone(),
                original_message_count: *original_message_count,
                ts: *ts,
            });
        }
        ChatEvent::Usage(usage) => snapshot.usage = Some(*usage),
        ChatEvent::Notice { message } => snapshot.notice = (!message.is_empty()).then(|| message.clone()),
        ChatEvent::Error { message, .. } => {
            snapshot.error = Some(message.clone());
            finalize_snapshot_items(&mut snapshot.items, true);
        }
        ChatEvent::Cancelled => finalize_snapshot_items(&mut snapshot.items, true),
        ChatEvent::Done => finalize_snapshot_items(&mut snapshot.items, false),
        ChatEvent::User { .. } | ChatEvent::FileWritten { .. } => {}
    }
}
