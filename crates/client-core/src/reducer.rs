use std::sync::atomic::{AtomicU64, Ordering};
use orch_protocol::events::{
    ActiveTurnSnapshot, ChatEvent, HistoryUserPart, LiveTurnItem, SessionRecord,
    SessionStreamEvent, ToolDisplayInfo, ToolStatus, TurnUsage,
};
use orch_protocol::reducer::apply_event_to_snapshot;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MessageRole {
    User,
    Assistant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentView {
    pub name: String,
    pub path: Option<String>,
    pub data_url: Option<String>,
    pub is_image: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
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
        original_message_count: usize,
        ts: i64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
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
#[serde(rename_all = "camelCase")]
pub struct SessionStateView {
    pub messages: Vec<ChatMessageView>,
    pub last_seq: i64,
    pub earliest_seq: Option<i64>,
    pub has_more: bool,
    pub streaming: bool,
    pub usage: Option<TurnUsage>,
    pub last_file_written: Option<String>,
}

#[derive(Default)]
pub struct SessionEpoch {
    counter: AtomicU64,
}

impl SessionEpoch {
    pub fn next(&self) -> u64 {
        self.counter.fetch_add(1, Ordering::SeqCst) + 1
    }
    pub fn current(&self) -> u64 {
        self.counter.load(Ordering::SeqCst)
    }
    pub fn is_current(&self, token: u64) -> bool {
        self.current() == token
    }
}

#[derive(Debug, Clone, Default)]
pub struct SessionLogState {
    pub committed: Vec<SessionRecord>,
    pub optimistic_user: Option<ChatMessageView>,
    pub live: Option<ActiveTurnSnapshot>,
    pub tail_error: Option<String>,
    pub last_seq: i64,
    pub earliest_seq: Option<i64>,
    pub has_more: bool,
    pub usage: Option<TurnUsage>,
}

impl SessionLogState {
    pub fn reset(&mut self) {
        self.committed.clear();
        self.optimistic_user = None;
        self.live = None;
        self.tail_error = None;
        self.last_seq = 0;
        self.earliest_seq = None;
        self.has_more = false;
        self.usage = None;
    }

    pub fn load_page(&mut self, records: Vec<SessionRecord>, has_more: bool, earliest_seq: Option<i64>) {
        self.committed = records;
        self.committed.sort_by_key(|r| r.seq);
        self.committed.dedup_by_key(|r| r.seq);
        self.optimistic_user = None;
        self.live = None;
        self.tail_error = None;
        self.last_seq = self.committed.last().map(|r| r.seq).unwrap_or(0);
        self.earliest_seq = earliest_seq.or_else(|| self.committed.first().map(|r| r.seq));
        self.has_more = has_more;
    }

    pub fn prepend_page(&mut self, mut older: Vec<SessionRecord>, has_more: bool, earliest_seq: Option<i64>) {
        older.append(&mut self.committed);
        older.sort_by_key(|r| r.seq);
        older.dedup_by_key(|r| r.seq);
        self.committed = older;
        self.earliest_seq = earliest_seq.or_else(|| self.committed.first().map(|r| r.seq));
        self.has_more = has_more;
    }

    pub fn begin_optimistic_turn(&mut self, run_id: String, text: &str, attachments: Vec<AttachmentView>) {
        self.tail_error = None;
        let trimmed = text.trim();
        self.optimistic_user = if !trimmed.is_empty() || !attachments.is_empty() {
            Some(ChatMessageView {
                id: format!("opt-{run_id}"),
                role: MessageRole::User,
                text: Some(trimmed.to_string()),
                items: Vec::new(),
                attachments,
                streaming: false,
                error: None,
                notice: None,
            })
        } else {
            None
        };
        self.live = Some(ActiveTurnSnapshot {
            run_id,
            base_seq: self.last_seq,
            items: Vec::new(),
            notice: None,
            error: None,
            usage: None,
        });
    }

    pub fn abort_optimistic_turn(&mut self) {
        self.optimistic_user = None;
        self.live = None;
    }

    pub fn set_tail_error(&mut self, message: String) {
        if let Some(live) = &mut self.live {
            live.error = Some(message);
        } else {
            self.tail_error = Some(message);
        }
    }

    pub fn apply_stream_event(&mut self, event: &SessionStreamEvent) {
        match event {
            SessionStreamEvent::Entry { record } => {
                if matches!(record.event, ChatEvent::User { .. }) {
                    self.optimistic_user = None;
                }
                if self.committed.last().is_none_or(|last| record.seq > last.seq) {
                    self.committed.push(record.clone());
                } else if !self.committed.iter().any(|r| r.seq == record.seq) {
                    self.committed.push(record.clone());
                    self.committed.sort_by_key(|r| r.seq);
                }
                self.last_seq = self.last_seq.max(record.seq);
                if self.earliest_seq.is_none() {
                    self.earliest_seq = Some(record.seq);
                }
            }
            SessionStreamEvent::LiveSnapshot { snapshot } => {
                self.tail_error = None;
                self.last_seq = self.last_seq.max(snapshot.base_seq);
                if let Some(u) = snapshot.usage {
                    self.usage = Some(u);
                }
                self.live = Some(snapshot.clone());
            }
            SessionStreamEvent::Delta { run_id, event } => {
                if let ChatEvent::Usage(u) = event {
                    self.usage = Some(*u);
                }
                let snap = self.live.get_or_insert_with(|| ActiveTurnSnapshot {
                    run_id: run_id.clone(),
                    base_seq: self.last_seq,
                    items: Vec::new(),
                    notice: None,
                    error: None,
                    usage: None,
                });
                apply_event_to_snapshot(snap, event);
            }
            SessionStreamEvent::TurnCommitted { last_seq, .. } => {
                self.last_seq = self.last_seq.max(*last_seq);
                self.optimistic_user = None;
                self.live = None;
            }
            SessionStreamEvent::Done { last_seq, running } => {
                self.last_seq = self.last_seq.max(*last_seq);
                if !running {
                    if let Some(err) = self.live.as_ref().and_then(|l| l.error.clone()) {
                        self.tail_error = Some(err);
                    }
                    self.live = None;
                }
            }
        }
    }

    pub fn render_messages(&self) -> Vec<ChatMessageView> {
        let mut messages = reduce_records(&self.committed);
        if let Some(user) = &self.optimistic_user {
            messages.push(user.clone());
        }
        if let Some(live) = &self.live {
            messages.push(snapshot_to_message(live));
        } else if let Some(err) = &self.tail_error {
            if let Some(last) = messages.last_mut().filter(|m| m.role == MessageRole::Assistant) {
                if last.error.is_none() {
                    last.error = Some(err.clone());
                }
            } else {
                messages.push(ChatMessageView {
                    id: format!("err-{}", self.last_seq),
                    role: MessageRole::Assistant,
                    text: None,
                    items: Vec::new(),
                    attachments: Vec::new(),
                    streaming: false,
                    error: Some(err.clone()),
                    notice: None,
                });
            }
        }
        messages
    }

    pub fn snapshot(&self, last_file_written: Option<String>) -> SessionStateView {
        SessionStateView {
            messages: self.render_messages(),
            last_seq: self.last_seq,
            earliest_seq: self.earliest_seq,
            has_more: self.has_more,
            streaming: self.live.is_some(),
            usage: self.usage,
            last_file_written,
        }
    }
}

fn live_item_to_view(id_prefix: &str, idx: usize, item: &LiveTurnItem) -> MessageItemView {
    let id = format!("{id_prefix}-{idx}");
    match item {
        LiveTurnItem::Work { active, duration_seconds, stopped } => MessageItemView::Work {
            id,
            active: *active,
            duration_seconds: *duration_seconds,
            stopped: *stopped,
        },
        LiveTurnItem::Reasoning { text, active, duration_seconds } => MessageItemView::Reasoning {
            id,
            text: text.clone(),
            active: *active,
            duration_seconds: *duration_seconds,
        },
        LiveTurnItem::ToolCall { id: call_id, name, arguments, display, output, status } => {
            MessageItemView::ToolCall {
                id: call_id.clone(),
                name: name.clone(),
                arguments_json: arguments.to_string(),
                display: display.clone(),
                output: output.clone(),
                status: *status,
            }
        }
        LiveTurnItem::Text { text, active } => MessageItemView::Text { id, text: text.clone(), active: *active },
        LiveTurnItem::Compacted { id: cid, original_message_count, ts } => MessageItemView::Compacted {
            id: cid.clone(),
            original_message_count: *original_message_count,
            ts: *ts,
        },
    }
}

fn snapshot_to_message(snap: &ActiveTurnSnapshot) -> ChatMessageView {
    let items = snap
        .items
        .iter()
        .enumerate()
        .map(|(idx, item)| live_item_to_view(&snap.run_id, idx, item))
        .collect();
    ChatMessageView {
        id: format!("live-{}", snap.run_id),
        role: MessageRole::Assistant,
        text: None,
        items,
        attachments: Vec::new(),
        streaming: true,
        error: snap.error.clone(),
        notice: snap.notice.clone(),
    }
}

pub fn reduce_records(records: &[SessionRecord]) -> Vec<ChatMessageView> {
    let mut messages: Vec<ChatMessageView> = Vec::new();
    let mut current_assistant: Option<ChatMessageView> = None;
    let flush = |cur: &mut Option<ChatMessageView>, out: &mut Vec<ChatMessageView>| {
        if let Some(msg) = cur.take() {
            out.push(msg);
        }
    };
    for rec in records {
        match &rec.event {
            ChatEvent::User { content } => {
                flush(&mut current_assistant, &mut messages);
                let mut text_parts = Vec::new();
                let mut attachments = Vec::new();
                for (i, part) in content.iter().enumerate() {
                    match part {
                        HistoryUserPart::Text { text } => {
                            if !text.is_empty() {
                                text_parts.push(text.as_str());
                            }
                        }
                        HistoryUserPart::Image { mime_type, data, uri } => {
                            let data_url = data
                                .as_ref()
                                .map(|b64| format!("data:{mime_type};base64,{b64}"))
                                .or_else(|| uri.clone());
                            attachments.push(AttachmentView {
                                name: format!("image-{}", i + 1),
                                path: None,
                                data_url,
                                is_image: true,
                            });
                        }
                        HistoryUserPart::Document { name, path } => {
                            attachments.push(AttachmentView {
                                name: name.clone(),
                                path: path.clone(),
                                data_url: None,
                                is_image: false,
                            });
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
                    ChatEvent::WorkStop { duration_seconds, stopped } => {
                        assistant.items.push(MessageItemView::Work {
                            id: format!("seq-{}-work", rec.seq),
                            active: false,
                            duration_seconds: Some(*duration_seconds),
                            stopped: *stopped,
                        });
                    }
                    ChatEvent::ReasoningStop { duration_seconds, text } => {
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
                    ChatEvent::ToolCall { id, name, arguments, display, output, is_error } => {
                        assistant.items.push(MessageItemView::ToolCall {
                            id: id.clone(),
                            name: name.clone(),
                            arguments_json: arguments.to_string(),
                            display: display.clone(),
                            output: output.clone(),
                            status: if *is_error { ToolStatus::Error } else { ToolStatus::Done },
                        });
                    }
                    ChatEvent::Compacted { id, original_message_count, ts, .. } => {
                        assistant.items.push(MessageItemView::Compacted {
                            id: id.clone(),
                            original_message_count: *original_message_count,
                            ts: *ts,
                        });
                    }
                    ChatEvent::Notice { message } => assistant.notice = Some(message.clone()),
                    ChatEvent::Error { message, .. } => assistant.error = Some(message.clone()),
                    _ => {}
                }
            }
        }
    }
    flush(&mut current_assistant, &mut messages);
    messages
}
