use std::sync::atomic::{AtomicU64, Ordering};

use orch_protocol::events::{
    ActiveTurnSnapshot, ChatEvent, HistoryUserPart, LiveTurnItem, SessionRecord,
    SessionStreamEvent, ToolStatus, TurnUsage,
};
pub use orch_protocol::views::{
    ActiveTurnView, AttachmentView, ChatMessageView, MessageItemView, MessageRole, SessionPatch,
    SessionViewState,
};

pub fn finalize_snapshot_items(items: &mut [LiveTurnItem], interrupted: bool) {
    for item in items.iter_mut() {
        match item {
            LiveTurnItem::Work { active, stopped, .. } if *active => {
                *active = false;
                if interrupted {
                    *stopped = true;
                }
            }
            LiveTurnItem::Reasoning { active, .. } | LiveTurnItem::Text { active, .. }
                if *active =>
            {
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
            if let Some(LiveTurnItem::Work {
                active,
                duration_seconds: d,
                stopped: s,
            }) = snapshot
                .items
                .iter_mut()
                .rev()
                .find(|i| matches!(i, LiveTurnItem::Work { active: true, .. }))
            {
                *active = false;
                *d = Some(*duration_seconds);
                *s = *stopped;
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
            if let Some(LiveTurnItem::Reasoning { text: buf, active: true, .. }) =
                snapshot.items.last_mut()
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
        ChatEvent::ReasoningStop { text, duration_seconds } => {
            let final_text = text.as_deref().unwrap_or("");
            if let Some(LiveTurnItem::Reasoning {
                text: buf,
                active,
                duration_seconds: d,
            }) = snapshot
                .items
                .iter_mut()
                .rev()
                .find(|i| matches!(i, LiveTurnItem::Reasoning { active: true, .. }))
            {
                if !final_text.is_empty() {
                    *buf = final_text.to_string();
                }
                *active = false;
                *d = Some(*duration_seconds);
            } else if !final_text.is_empty() {
                snapshot.items.push(LiveTurnItem::Reasoning {
                    text: final_text.to_string(),
                    active: false,
                    duration_seconds: Some(*duration_seconds),
                });
            }
        }
        ChatEvent::TextDelta { text } => {
            if let Some(LiveTurnItem::Text { text: buf, active: true }) = snapshot.items.last_mut() {
                buf.push_str(text);
            } else {
                snapshot.items.push(LiveTurnItem::Text {
                    text: text.clone(),
                    active: true,
                });
            }
        }
        ChatEvent::TextStop { text } => {
            let final_text = text.as_deref().unwrap_or("");
            if let Some(LiveTurnItem::Text { text: buf, active }) = snapshot
                .items
                .iter_mut()
                .rev()
                .find(|i| matches!(i, LiveTurnItem::Text { active: true, .. }))
            {
                if !final_text.is_empty() {
                    *buf = final_text.to_string();
                }
                *active = false;
            } else if !final_text.is_empty() {
                snapshot.items.push(LiveTurnItem::Text {
                    text: final_text.to_string(),
                    active: false,
                });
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
        ChatEvent::ToolResult { call_id, output, is_error } => {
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
        ChatEvent::Usage(u) => {
            snapshot.usage = Some(*u);
        }
        ChatEvent::Notice { message } => {
            snapshot.notice = (!message.is_empty()).then(|| message.clone());
        }
        ChatEvent::Error { message, .. } => {
            snapshot.error = Some(message.clone());
            finalize_snapshot_items(&mut snapshot.items, true);
        }
        ChatEvent::Cancelled => finalize_snapshot_items(&mut snapshot.items, true),
        ChatEvent::Done => finalize_snapshot_items(&mut snapshot.items, false),
        ChatEvent::User { .. } | ChatEvent::FileWritten { .. } => {}
    }
}

pub fn live_item_to_view(id_prefix: &str, idx: usize, item: &LiveTurnItem) -> MessageItemView {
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
        LiveTurnItem::ToolCall { id, name, arguments, display, output, status } => {
            MessageItemView::ToolCall {
                id: id.clone(),
                name: name.clone(),
                arguments_json: serde_json::to_string(arguments).unwrap_or_else(|_| "{}".to_string()),
                display: display.clone(),
                output: output.clone(),
                status: *status,
            }
        }
        LiveTurnItem::Text { text, active } => MessageItemView::Text {
            id,
            text: text.clone(),
            active: *active,
        },
        LiveTurnItem::Compacted { id, original_message_count, ts } => MessageItemView::Compacted {
            id: id.clone(),
            original_message_count: *original_message_count,
            ts: *ts,
        },
    }
}

pub fn snapshot_to_active_turn(snap: &ActiveTurnSnapshot) -> ActiveTurnView {
    ActiveTurnView {
        run_id: snap.run_id.clone(),
        rev: snap.rev,
        base_seq: snap.base_seq,
        message: ChatMessageView {
            id: format!("live-{}", snap.run_id),
            role: MessageRole::Assistant,
            text: None,
            items: snap
                .items
                .iter()
                .enumerate()
                .map(|(idx, item)| live_item_to_view(&snap.run_id, idx, item))
                .collect(),
            attachments: Vec::new(),
            streaming: true,
            error: snap.error.clone(),
            notice: snap.notice.clone(),
        },
        usage: snap.usage,
    }
}

pub fn reduce_records(records: &[SessionRecord]) -> Vec<ChatMessageView> {
    let mut messages = Vec::new();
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
                        HistoryUserPart::Text { text } | HistoryUserPart::Note { text } => {
                            if !text.is_empty() {
                                text_parts.push(text.as_str());
                            }
                        }
                        HistoryUserPart::Image {
                            blob_id,
                            mime_type,
                            name,
                            size_bytes,
                            width,
                            height,
                            ..
                        } => attachments.push(AttachmentView {
                            name: name.clone(),
                            path: None,
                            blob_id: Some(blob_id.clone()),
                            mime_type: Some(mime_type.clone()),
                            size_bytes: Some(*size_bytes),
                            width: *width,
                            height: *height,
                            line_range: None,
                            is_image: true,
                        }),
                        HistoryUserPart::Document {
                            blob_id,
                            mime_type,
                            name,
                            size_bytes,
                            path,
                            ..
                        } => attachments.push(AttachmentView {
                            name: name.clone(),
                            path: path.clone(),
                            blob_id: Some(blob_id.clone()),
                            mime_type: Some(mime_type.clone()),
                            size_bytes: Some(*size_bytes),
                            width: None,
                            height: None,
                            line_range: None,
                            is_image: false,
                        }),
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
            ev => {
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
                match ev {
                    ChatEvent::WorkStart => assistant.items.push(MessageItemView::Work {
                        id: format!("seq-{}-work", rec.seq),
                        active: true,
                        duration_seconds: None,
                        stopped: false,
                    }),
                    ChatEvent::WorkStop { duration_seconds, stopped } => {
                        if let Some(MessageItemView::Work {
                            active,
                            duration_seconds: d,
                            stopped: s,
                            ..
                        }) = assistant
                            .items
                            .iter_mut()
                            .rev()
                            .find(|i| matches!(i, MessageItemView::Work { active: true, .. }))
                        {
                            *active = false;
                            *d = Some(*duration_seconds);
                            *s = *stopped;
                        } else {
                            assistant.items.push(MessageItemView::Work {
                                id: format!("seq-{}-work", rec.seq),
                                active: false,
                                duration_seconds: Some(*duration_seconds),
                                stopped: *stopped,
                            });
                        }
                    }
                    ChatEvent::ReasoningStop { text, duration_seconds } => {
                        if let Some(t) = text.as_deref().filter(|t| !t.trim().is_empty()) {
                            assistant.items.push(MessageItemView::Reasoning {
                                id: format!("seq-{}-reason", rec.seq),
                                text: t.to_string(),
                                active: false,
                                duration_seconds: Some(*duration_seconds),
                            });
                        }
                    }
                    ChatEvent::TextStop { text } => {
                        if let Some(t) = text.as_deref().filter(|t| !t.is_empty()) {
                            assistant.items.push(MessageItemView::Text {
                                id: format!("seq-{}-text", rec.seq),
                                text: t.to_string(),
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
                            arguments_json: serde_json::to_string(arguments)
                                .unwrap_or_else(|_| "{}".to_string()),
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
                    ChatEvent::Notice { message } => {
                        assistant.notice = (!message.is_empty()).then(|| message.clone());
                    }
                    ChatEvent::Error { message, .. } => {
                        assistant.error = Some(message.clone());
                    }
                    _ => {}
                }
            }
        }
    }
    flush(&mut current_assistant, &mut messages);

    for msg in &mut messages {
        for item in &mut msg.items {
            if let MessageItemView::Work { active, .. } = item {
                *active = false;
            }
        }
    }
    messages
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

#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyOutcome {
    pub patches: Vec<SessionPatch>,
    pub needs_resync: bool,
}

#[derive(Debug, Clone, Default)]
pub struct SessionLogState {
    pub session_id: String,
    pub committed_messages: Vec<ChatMessageView>,
    pub pending_assistant_records: Vec<SessionRecord>,
    pub optimistic_user: Option<ChatMessageView>,
    pub live: Option<ActiveTurnSnapshot>,
    pub last_seq: i64,
    pub earliest_seq: Option<i64>,
    pub has_more: bool,
    pub usage: Option<TurnUsage>,
}

impl SessionLogState {
    pub fn view_state(&self) -> SessionViewState {
        SessionViewState {
            session_id: self.session_id.clone(),
            messages: self.committed_messages.clone(),
            optimistic_user: self.optimistic_user.clone(),
            active_turn: self.live.as_ref().map(snapshot_to_active_turn),
            has_more: self.has_more,
            earliest_seq: self.earliest_seq,
            last_seq: self.last_seq,
            usage: self.usage,
            streaming: self.live.is_some(),
        }
    }

    pub fn reset(&mut self) -> SessionPatch {
        self.session_id.clear();
        self.committed_messages.clear();
        self.pending_assistant_records.clear();
        self.optimistic_user = None;
        self.live = None;
        self.last_seq = 0;
        self.earliest_seq = None;
        self.has_more = false;
        self.usage = None;
        self.reset_patch()
    }

    pub fn reset_patch(&self) -> SessionPatch {
        SessionPatch::SessionReset {
            session_id: self.session_id.clone(),
            messages: self.committed_messages.clone(),
            has_more: self.has_more,
            earliest_seq: self.earliest_seq,
            last_seq: self.last_seq,
            active_turn: self.live.as_ref().map(snapshot_to_active_turn),
            usage: self.usage,
        }
    }

    pub fn load_page(
        &mut self,
        session_id: impl Into<String>,
        mut records: Vec<SessionRecord>,
        has_more: bool,
        earliest_seq: Option<i64>,
    ) -> SessionPatch {
        records.sort_by_key(|r| r.seq);
        records.dedup_by_key(|r| r.seq);
        self.session_id = session_id.into();
        self.last_seq = records.last().map(|r| r.seq).unwrap_or(0);
        self.earliest_seq = earliest_seq.or_else(|| records.first().map(|r| r.seq));
        self.has_more = has_more;
        self.committed_messages = reduce_records(&records);
        self.pending_assistant_records.clear();
        self.optimistic_user = None;
        self.live = None;
        self.reset_patch()
    }

    pub fn prepend_page(
        &mut self,
        mut older: Vec<SessionRecord>,
        has_more: bool,
        earliest_seq: Option<i64>,
    ) -> SessionPatch {
        older.sort_by_key(|r| r.seq);
        older.dedup_by_key(|r| r.seq);
        if let Some(current_earliest) = self.earliest_seq {
            older.retain(|r| r.seq < current_earliest);
        }
        let prepended = reduce_records(&older);
        if !prepended.is_empty() {
            let mut merged = Vec::with_capacity(prepended.len() + self.committed_messages.len());
            merged.extend(prepended.iter().cloned());
            merged.append(&mut self.committed_messages);
            self.committed_messages = merged;
        }
        self.earliest_seq = earliest_seq
            .or_else(|| older.first().map(|r| r.seq))
            .or(self.earliest_seq);
        self.has_more = has_more;
        SessionPatch::HistoryPrepended {
            messages: prepended,
            has_more: self.has_more,
            earliest_seq: self.earliest_seq,
        }
    }

    pub fn begin_optimistic_turn(
        &mut self,
        run_id: String,
        text: &str,
        attachments: Vec<AttachmentView>,
    ) -> Vec<SessionPatch> {
        let trimmed = text.trim();
        let opt = (!trimmed.is_empty() || !attachments.is_empty()).then(|| ChatMessageView {
            id: format!("opt-{run_id}"),
            role: MessageRole::User,
            text: Some(trimmed.to_string()),
            items: Vec::new(),
            attachments,
            streaming: false,
            error: None,
            notice: None,
        });
        self.optimistic_user = opt.clone();
        let snap = ActiveTurnSnapshot {
            run_id,
            rev: 0,
            base_seq: self.last_seq,
            items: Vec::new(),
            notice: None,
            error: None,
            usage: None,
        };
        let active_view = snapshot_to_active_turn(&snap);
        self.live = Some(snap);
        vec![
            SessionPatch::OptimisticUserSet { message: opt },
            SessionPatch::ActiveTurnUpdated { turn: active_view },
        ]
    }

    pub fn abort_optimistic_turn(&mut self) -> Vec<SessionPatch> {
        self.optimistic_user = None;
        self.live = None;
        vec![
            SessionPatch::OptimisticUserSet { message: None },
            SessionPatch::TurnCommitted {
                run_id: None,
                messages: Vec::new(),
                last_seq: self.last_seq,
                usage: self.usage,
                still_streaming: false,
            },
        ]
    }

    pub fn set_tail_error(&mut self, message: String) -> SessionPatch {
        if let Some(live) = &mut self.live {
            live.error = Some(message.clone());
        }
        SessionPatch::SessionError { message }
    }

    fn flush_pending_assistant(&mut self) -> Vec<ChatMessageView> {
        if self.pending_assistant_records.is_empty() {
            return Vec::new();
        }
        let batch = std::mem::take(&mut self.pending_assistant_records);
        let views = reduce_records(&batch);
        self.committed_messages.extend(views.iter().cloned());
        views
    }

    pub fn apply_stream_event(&mut self, event: &SessionStreamEvent) -> ApplyOutcome {
        let mut outcome = ApplyOutcome::default();
        match event {
            SessionStreamEvent::Heartbeat => {}
            SessionStreamEvent::Entry { record } => {
                if record.seq <= self.last_seq {
                    return outcome;
                }
                self.last_seq = record.seq;
                if self.earliest_seq.is_none() {
                    self.earliest_seq = Some(record.seq);
                }
                if matches!(record.event, ChatEvent::User { .. }) {
                    let mut committed = self.flush_pending_assistant();
                    let user_views = reduce_records(std::slice::from_ref(record));
                    self.committed_messages.extend(user_views.iter().cloned());
                    committed.extend(user_views);
                    if self.optimistic_user.take().is_some() {
                        outcome.patches.push(SessionPatch::OptimisticUserSet { message: None });
                    }
                    outcome.patches.push(SessionPatch::TurnCommitted {
                        run_id: None,
                        messages: committed,
                        last_seq: self.last_seq,
                        usage: self.usage,
                        still_streaming: self.live.is_some(),
                    });
                } else {
                    self.pending_assistant_records.push(record.clone());
                }
            }
            SessionStreamEvent::LiveSnapshot { snapshot } => {
                let flushed = self.flush_pending_assistant();
                if !flushed.is_empty() {
                    outcome.patches.push(SessionPatch::TurnCommitted {
                        run_id: None,
                        messages: flushed,
                        last_seq: self.last_seq,
                        usage: self.usage,
                        still_streaming: true,
                    });
                }
                self.last_seq = self.last_seq.max(snapshot.base_seq);
                if let Some(u) = snapshot.usage {
                    self.usage = Some(u);
                }
                self.live = Some(snapshot.clone());
                outcome.patches.push(SessionPatch::ActiveTurnUpdated {
                    turn: snapshot_to_active_turn(snapshot),
                });
            }
            SessionStreamEvent::Delta { run_id, rev, base_seq, event } => {
                if let ChatEvent::FileWritten { path } = event {
                    outcome
                        .patches
                        .push(SessionPatch::FileInvalidated { path: path.clone() });
                }
                if let ChatEvent::Usage(u) = event {
                    self.usage = Some(*u);
                }
                self.last_seq = self.last_seq.max(*base_seq);

                if let Some(existing) = &self.live {
                    if existing.run_id == *run_id {
                        if *rev > 0 && *rev <= existing.rev {
                            return outcome;
                        }
                        if existing.rev > 0 && *rev > existing.rev + 1 {
                            outcome.needs_resync = true;
                        }
                    }
                }

                if !self.live.as_ref().is_some_and(|e| e.run_id == *run_id) {
                    self.live = Some(ActiveTurnSnapshot {
                        run_id: run_id.clone(),
                        rev: 0,
                        base_seq: *base_seq,
                        items: Vec::new(),
                        notice: None,
                        error: None,
                        usage: self.usage,
                    });
                }

                let snap = self.live.as_mut().expect("live snapshot initialized");
                let fast_append = match event {
                    ChatEvent::TextDelta { text } if !text.is_empty() => match snap.items.last() {
                        Some(LiveTurnItem::Text { active: true, .. }) => {
                            Some((false, snap.items.len() - 1, text.clone()))
                        }
                        _ => None,
                    },
                    ChatEvent::ReasoningDelta { text } if !text.is_empty() => {
                        match snap.items.last() {
                            Some(LiveTurnItem::Reasoning { active: true, .. }) => {
                                Some((true, snap.items.len() - 1, text.clone()))
                            }
                            _ => None,
                        }
                    }
                    _ => None,
                };

                apply_event_to_snapshot(snap, event);
                snap.rev = snap.rev.max(*rev);
                snap.base_seq = snap.base_seq.max(*base_seq);

                if let Some((is_reasoning, idx, delta)) = fast_append {
                    outcome.patches.push(SessionPatch::ActiveTextAppended {
                        run_id: snap.run_id.clone(),
                        rev: snap.rev,
                        item_id: format!("{}-{idx}", snap.run_id),
                        is_reasoning,
                        delta,
                    });
                } else {
                    outcome.patches.push(SessionPatch::ActiveTurnUpdated {
                        turn: snapshot_to_active_turn(snap),
                    });
                }
            }
            SessionStreamEvent::TurnCommitted { run_id, last_seq } => {
                self.last_seq = self.last_seq.max(*last_seq);
                let committed = self.flush_pending_assistant();
                let cleared_opt = self.optimistic_user.take().is_some();
                self.live = None;
                if cleared_opt {
                    outcome.patches.push(SessionPatch::OptimisticUserSet { message: None });
                }
                outcome.patches.push(SessionPatch::TurnCommitted {
                    run_id: Some(run_id.clone()),
                    messages: committed,
                    last_seq: self.last_seq,
                    usage: self.usage,
                    still_streaming: false,
                });
            }
            SessionStreamEvent::Done { last_seq, running } => {
                self.last_seq = self.last_seq.max(*last_seq);
                let committed = self.flush_pending_assistant();
                let err = if !*running {
                    let e = self.live.as_ref().and_then(|l| l.error.clone());
                    self.live = None;
                    e
                } else {
                    None
                };
                if !committed.is_empty() || !*running {
                    outcome.patches.push(SessionPatch::TurnCommitted {
                        run_id: None,
                        messages: committed,
                        last_seq: self.last_seq,
                        usage: self.usage,
                        still_streaming: *running,
                    });
                }
                if let Some(message) = err {
                    outcome.patches.push(SessionPatch::SessionError { message });
                }
            }
        }
        outcome
    }
}
