use serde::{Deserialize, Serialize};

use crate::events::{
    ActiveTurnSnapshot, ChatEvent, HistoryUserPart, LiveTurnItem, SessionRecord, ToolDisplayInfo,
    ToolStatus, TurnUsage,
};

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

/// Canonical event applier shared between Cloud `LiveRun` and `orch-client-core`.
pub fn apply_event_to_snapshot(snapshot: &mut ActiveTurnSnapshot, event: &ChatEvent) {
    match event {
        ChatEvent::WorkStart => {
            if !matches!(
                snapshot.items.last(),
                Some(LiveTurnItem::Work { active: true, .. })
            ) {
                snapshot.items.push(LiveTurnItem::Work {
                    active: true,
                    duration_seconds: None,
                    stopped: false,
                });
            }
        }
        ChatEvent::WorkStop {
            duration_seconds,
            stopped,
        } => {
            if let Some(LiveTurnItem::Work {
                active,
                duration_seconds: dur,
                stopped: st,
            }) = snapshot
                .items
                .iter_mut()
                .rev()
                .find(|item| matches!(item, LiveTurnItem::Work { active: true, .. }))
            {
                *active = false;
                *dur = Some(*duration_seconds);
                *st = *stopped;
            }
        }
        ChatEvent::ReasoningStart => {
            if !matches!(
                snapshot.items.last(),
                Some(LiveTurnItem::Reasoning { active: true, .. })
            ) {
                snapshot.items.push(LiveTurnItem::Reasoning {
                    text: String::new(),
                    active: true,
                    duration_seconds: None,
                });
            }
        }
        ChatEvent::ReasoningDelta { text } => {
            if let Some(LiveTurnItem::Reasoning {
                text: buf,
                active: true,
                ..
            }) = snapshot.items.last_mut()
            {
                buf.push_str(text);
            } else {
                snapshot.items.push(LiveTurnItem::Reasoning {
                    text: text.clone(),
                    active: true,
                    duration_seconds: None,
                });
            }
        }
        ChatEvent::ReasoningStop {
            duration_seconds,
            text,
        } => {
            if let Some(LiveTurnItem::Reasoning {
                text: buf,
                active,
                duration_seconds: dur,
            }) = snapshot
                .items
                .iter_mut()
                .rev()
                .find(|item| matches!(item, LiveTurnItem::Reasoning { active: true, .. }))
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
            if let Some(LiveTurnItem::Text {
                text: buf,
                active: true,
            }) = snapshot.items.last_mut()
            {
                buf.push_str(text);
            } else {
                snapshot.items.push(LiveTurnItem::Text {
                    text: text.clone(),
                    active: true,
                });
            }
        }
        ChatEvent::TextStop { text } => {
            if let Some(LiveTurnItem::Text { text: buf, active }) = snapshot
                .items
                .iter_mut()
                .rev()
                .find(|item| matches!(item, LiveTurnItem::Text { active: true, .. }))
            {
                if let Some(final_text) = text.as_ref().filter(|s| !s.is_empty()) {
                    *buf = final_text.clone();
                }
                *active = false;
            } else if let Some(final_text) = text.as_ref().filter(|s| !s.is_empty()) {
                snapshot.items.push(LiveTurnItem::Text {
                    text: final_text.clone(),
                    active: false,
                });
            }
        }
        ChatEvent::ToolStart {
            id,
            name,
            arguments,
            display,
        } => {
            snapshot.items.push(LiveTurnItem::ToolCall {
                id: id.clone(),
                name: name.clone(),
                arguments: arguments.clone(),
                display: display.clone(),
                output: None,
                status: ToolStatus::Running,
            });
        }
        ChatEvent::ToolResult {
            call_id,
            is_error,
            output,
        } => {
            if let Some(LiveTurnItem::ToolCall {
                output: out,
                status,
                ..
            }) = snapshot
                .items
                .iter_mut()
                .rev()
                .find(|item| matches!(item, LiveTurnItem::ToolCall { id, .. } if id == call_id))
            {
                *out = Some(output.clone());
                *status = if *is_error {
                    ToolStatus::Error
                } else {
                    ToolStatus::Done
                };
            }
        }
        ChatEvent::ToolCall {
            id,
            name,
            arguments,
            display,
            output,
            is_error,
        } => {
            snapshot.items.push(LiveTurnItem::ToolCall {
                id: id.clone(),
                name: name.clone(),
                arguments: arguments.clone(),
                display: display.clone(),
                output: output.clone(),
                status: if *is_error {
                    ToolStatus::Error
                } else {
                    ToolStatus::Done
                },
            });
        }
        ChatEvent::Compacted {
            id,
            original_message_count,
            ts,
            ..
        } => {
            snapshot.items.push(LiveTurnItem::Compacted {
                id: id.clone(),
                original_message_count: *original_message_count,
                ts: *ts,
            });
        }
        ChatEvent::Usage(usage) => {
            snapshot.usage = Some(*usage);
        }
        ChatEvent::Notice { message } => {
            snapshot.notice = if message.is_empty() {
                None
            } else {
                Some(message.clone())
            };
        }
        ChatEvent::Error { message, .. } => {
            snapshot.error = Some(message.clone());
            finalize_snapshot_items(&mut snapshot.items, true);
        }
        ChatEvent::Cancelled => {
            finalize_snapshot_items(&mut snapshot.items, true);
        }
        ChatEvent::Done => {
            finalize_snapshot_items(&mut snapshot.items, false);
        }
        ChatEvent::User { .. } | ChatEvent::FileWritten { .. } => {}
    }
}

pub fn finalize_snapshot_items(items: &mut [LiveTurnItem], interrupted: bool) {
    for item in items.iter_mut() {
        match item {
            LiveTurnItem::Work {
                active, stopped, ..
            } if *active => {
                *active = false;
                if interrupted {
                    *stopped = true;
                }
            }
            LiveTurnItem::Reasoning { active, .. } if *active => *active = false,
            LiveTurnItem::Text { active, .. } if *active => *active = false,
            LiveTurnItem::ToolCall { status, .. } if *status == ToolStatus::Running => {
                *status = if interrupted {
                    ToolStatus::Error
                } else {
                    ToolStatus::Done
                };
            }
            _ => {}
        }
    }
}

pub fn live_item_to_view(id_prefix: &str, idx: usize, item: &LiveTurnItem) -> MessageItemView {
    let id = format!("{id_prefix}-{idx}");
    match item {
        LiveTurnItem::Work {
            active,
            duration_seconds,
            stopped,
        } => MessageItemView::Work {
            id,
            active: *active,
            duration_seconds: *duration_seconds,
            stopped: *stopped,
        },
        LiveTurnItem::Reasoning {
            text,
            active,
            duration_seconds,
        } => MessageItemView::Reasoning {
            id,
            text: text.clone(),
            active: *active,
            duration_seconds: *duration_seconds,
        },
        LiveTurnItem::ToolCall {
            id: call_id,
            name,
            arguments,
            display,
            output,
            status,
        } => MessageItemView::ToolCall {
            id: call_id.clone(),
            name: name.clone(),
            arguments_json: arguments.to_string(),
            display: display.clone(),
            output: output.clone(),
            status: *status,
        },
        LiveTurnItem::Text { text, active } => MessageItemView::Text {
            id,
            text: text.clone(),
            active: *active,
        },
        LiveTurnItem::Compacted {
            id: cid,
            original_message_count,
            ts,
        } => MessageItemView::Compacted {
            id: cid.clone(),
            original_message_count: *original_message_count,
            ts: *ts,
        },
    }
}

pub fn snapshot_to_active_turn(snap: &ActiveTurnSnapshot) -> ActiveTurnView {
    let items = snap
        .items
        .iter()
        .enumerate()
        .map(|(idx, item)| live_item_to_view(&snap.run_id, idx, item))
        .collect();
    ActiveTurnView {
        run_id: snap.run_id.clone(),
        rev: snap.rev,
        base_seq: snap.base_seq,
        message: ChatMessageView {
            id: format!("live-{}", snap.run_id),
            role: MessageRole::Assistant,
            text: None,
            items,
            attachments: Vec::new(),
            streaming: true,
            error: snap.error.clone(),
            notice: snap.notice.clone(),
        },
        usage: snap.usage,
    }
}

/// Canonical committed record reducer supporting chronological `WorkStart` -> items -> `WorkStop`
/// as well as standalone `WorkStop` records.
pub fn reduce_records(records: &[SessionRecord]) -> Vec<ChatMessageView> {
    let mut messages: Vec<ChatMessageView> = Vec::new();
    let mut current_assistant: Option<ChatMessageView> = None;

    let flush = |cur: &mut Option<ChatMessageView>, out: &mut Vec<ChatMessageView>| {
        if let Some(msg) = cur.take() {
            if !msg.items.is_empty() || msg.error.is_some() || msg.notice.is_some() {
                out.push(msg);
            }
        }
    };

    for rec in records {
        match &rec.event {
            ChatEvent::User { content } => {
                flush(&mut current_assistant, &mut messages);
                let mut text_parts = Vec::new();
                let mut attachments = Vec::new();
                for part in content {
                    match part {
                        HistoryUserPart::Text { text } => {
                            if !text.is_empty() {
                                text_parts.push(text.as_str());
                            }
                        }
                        HistoryUserPart::Note { text } => {
                            if !text.is_empty() {
                                text_parts.push(text.as_str());
                            }
                        }
                        HistoryUserPart::Image {
                            blob_id,
                            mime_type,
                            size_bytes,
                            width,
                            height,
                            name,
                            ..
                        } => {
                            attachments.push(AttachmentView {
                                name: name.clone(),
                                path: None,
                                blob_id: Some(blob_id.clone()),
                                mime_type: Some(mime_type.clone()),
                                size_bytes: Some(*size_bytes),
                                width: *width,
                                height: *height,
                                line_range: None,
                                is_image: true,
                            });
                        }
                        HistoryUserPart::Document {
                            blob_id,
                            mime_type,
                            size_bytes,
                            name,
                            path,
                            ..
                        } => {
                            attachments.push(AttachmentView {
                                name: name.clone(),
                                path: path.clone(),
                                blob_id: Some(blob_id.clone()),
                                mime_type: Some(mime_type.clone()),
                                size_bytes: Some(*size_bytes),
                                width: None,
                                height: None,
                                line_range: None,
                                is_image: false,
                            });
                        }
                        HistoryUserPart::WorkspaceFile {
                            path,
                            name,
                            line_range,
                            is_mention,
                        } => {
                            if !is_mention {
                                attachments.push(AttachmentView {
                                    name: name.clone(),
                                    path: Some(path.clone()),
                                    blob_id: None,
                                    mime_type: None,
                                    size_bytes: None,
                                    width: None,
                                    height: None,
                                    line_range: line_range.clone(),
                                    is_image: false,
                                });
                            }
                        }
                    }
                }
                messages.push(ChatMessageView {
                    id: format!("seq-{}", rec.seq),
                    role: MessageRole::User,
                    text: Some(text_parts.join("\n")),
                    items: Vec::new(),
                    attachments,
                    streaming: false,
                    error: None,
                    notice: None,
                });
            }
            other => {
                let assistant = current_assistant.get_or_insert_with(|| ChatMessageView {
                    id: format!("seq-{}", rec.seq),
                    role: MessageRole::Assistant,
                    text: None,
                    items: Vec::new(),
                    attachments: Vec::new(),
                    streaming: false,
                    error: None,
                    notice: None,
                });
                match other {
                    ChatEvent::WorkStart => {
                        assistant.items.push(MessageItemView::Work {
                            id: format!("seq-{}-work", rec.seq),
                            active: true,
                            duration_seconds: None,
                            stopped: false,
                        });
                    }
                    ChatEvent::WorkStop {
                        duration_seconds,
                        stopped,
                    } => {
                        if let Some(MessageItemView::Work {
                            active,
                            duration_seconds: dur,
                            stopped: st,
                            ..
                        }) = assistant
                            .items
                            .iter_mut()
                            .rev()
                            .find(|item| matches!(item, MessageItemView::Work { active: true, .. }))
                        {
                            *active = false;
                            *dur = Some(*duration_seconds);
                            *st = *stopped;
                        } else {
                            assistant.items.push(MessageItemView::Work {
                                id: format!("seq-{}-work", rec.seq),
                                active: false,
                                duration_seconds: Some(*duration_seconds),
                                stopped: *stopped,
                            });
                        }
                    }
                    ChatEvent::ReasoningStop {
                        duration_seconds,
                        text,
                    } => {
                        if let Some(t) = text.as_ref().filter(|s| !s.trim().is_empty()) {
                            assistant.items.push(MessageItemView::Reasoning {
                                id: format!("seq-{}-reason", rec.seq),
                                text: t.clone(),
                                active: false,
                                duration_seconds: Some(*duration_seconds),
                            });
                        }
                    }
                    ChatEvent::TextStop { text } => {
                        if let Some(t) = text.as_ref().filter(|s| !s.is_empty()) {
                            assistant.items.push(MessageItemView::Text {
                                id: format!("seq-{}-text", rec.seq),
                                text: t.clone(),
                                active: false,
                            });
                        }
                    }
                    ChatEvent::ToolCall {
                        id,
                        name,
                        arguments,
                        display,
                        output,
                        is_error,
                    } => {
                        assistant.items.push(MessageItemView::ToolCall {
                            id: id.clone(),
                            name: name.clone(),
                            arguments_json: arguments.to_string(),
                            display: display.clone(),
                            output: output.clone(),
                            status: if *is_error {
                                ToolStatus::Error
                            } else {
                                ToolStatus::Done
                            },
                        });
                    }
                    ChatEvent::Compacted {
                        id,
                        original_message_count,
                        ts,
                        ..
                    } => {
                        assistant.items.push(MessageItemView::Compacted {
                            id: id.clone(),
                            original_message_count: *original_message_count,
                            ts: *ts,
                        });
                    }
                    ChatEvent::Notice { message } => {
                        assistant.notice = if message.is_empty() {
                            None
                        } else {
                            Some(message.clone())
                        };
                    }
                    ChatEvent::Error { message, .. } => assistant.error = Some(message.clone()),
                    _ => {}
                }
            }
        }
    }
    flush(&mut current_assistant, &mut messages);
    // Finalize any open Work markers on committed records.
    for msg in &mut messages {
        for item in &mut msg.items {
            if let MessageItemView::Work { active, .. } = item {
                *active = false;
            }
        }
    }
    messages
}
