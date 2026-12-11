use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

use crate::wire::events::{SessionStreamEvent, ToolDisplayInfo, ToolStatus, TurnUsage};
use crate::wire::views::{
    ActiveTurnView, ChatMessageView, MessageItemView, MessageRole, ToolDiffSummary,
};
use rig::message::{AssistantContent, ToolCall, ToolResult};
use rig::streaming::StreamEvent;
use serde_json::Value;
use tokio::sync::{broadcast, mpsc, watch};
use tokio_util::sync::CancellationToken;

use crate::config;
use crate::projection::{project_tool_output, TurnTimingAside};
use crate::tools::{tool_display_info, DiffRecorder};
use crate::traits::SessionStore;

const LIVE_BROADCAST_CAPACITY: usize = 512;

#[derive(Clone)]
pub enum LiveBroadcast {
    Event(SessionStreamEvent),
    TurnCommitted {
        run_id: String,
        last_seq: i64,
        messages: Vec<ChatMessageView>,
        usage: Option<TurnUsage>,
    },
    SaveFailed(String),
}

struct LiveState {
    turn: ActiveTurnView,
    turn_started: Instant,
    work_starts: HashMap<String, Instant>,
    reasoning_starts: HashMap<String, Instant>,
    tool_diffs: BTreeMap<String, ToolDiffSummary>,
    work_open: bool,
    finished: bool,
    save_failed: bool,
    save_error: Option<String>,
    committed_seq: Option<i64>,
}

pub struct LiveRun {
    pub user_id: String,
    pub run_id: String,
    pub idempotency_key: Option<String>,
    pub cancel: CancellationToken,
    pub diff_recorder: Arc<DiffRecorder>,
    inner: Mutex<LiveState>,
    tx: broadcast::Sender<LiveBroadcast>,
    done: watch::Sender<bool>,
}

impl LiveRun {
    pub fn new(
        user_id: String,
        run_id: String,
        base_seq: i64,
        idempotency_key: Option<String>,
    ) -> Arc<Self> {
        let (tx, _) = broadcast::channel(LIVE_BROADCAST_CAPACITY);
        let (done, _) = watch::channel(false);
        Arc::new(Self {
            user_id,
            run_id: run_id.clone(),
            idempotency_key,
            cancel: CancellationToken::new(),
            diff_recorder: Arc::new(DiffRecorder::new()),
            inner: Mutex::new(LiveState {
                turn: ActiveTurnView {
                    run_id: run_id.clone(),
                    rev: 0,
                    base_seq,
                    message: ChatMessageView {
                        id: run_id,
                        role: MessageRole::Assistant,
                        text: None,
                        items: Vec::new(),
                        attachments: Vec::new(),
                        streaming: true,
                        error: None,
                        notice: None,
                        ts: Some(crate::util::now_ms()),
                    },
                    usage: None,
                },
                turn_started: Instant::now(),
                work_starts: HashMap::new(),
                reasoning_starts: HashMap::new(),
                tool_diffs: BTreeMap::new(),
                work_open: false,
                finished: false,
                save_failed: false,
                save_error: None,
                committed_seq: None,
            }),
            tx,
            done,
        })
    }

    fn lock(&self) -> MutexGuard<'_, LiveState> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn base_seq(&self) -> i64 {
        self.lock().turn.base_seq
    }

    pub fn set_base_seq(&self, base_seq: i64) {
        self.lock().turn.base_seq = base_seq;
    }

    fn item_id(&self, turn_idx: usize, part_idx: usize) -> String {
        format!("{}-{turn_idx}-{part_idx}", self.run_id)
    }

    fn snapshot_turn(inner: &LiveState) -> ActiveTurnView {
        let mut turn = inner.turn.clone();
        for item in &mut turn.message.items {
            match item {
                MessageItemView::Work {
                    id,
                    active: true,
                    duration_ms,
                    ..
                } => {
                    if let Some(started) = inner.work_starts.get(id) {
                        *duration_ms = Some(started.elapsed().as_millis() as u64);
                    }
                }
                MessageItemView::Reasoning {
                    id,
                    active: true,
                    duration_ms,
                    ..
                } => {
                    if let Some(started) = inner.reasoning_starts.get(id) {
                        *duration_ms = Some(started.elapsed().as_millis() as u64);
                    }
                }
                _ => {}
            }
        }
        turn
    }

    fn emit_snapshot(tx: &broadcast::Sender<LiveBroadcast>, inner: &mut LiveState) {
        inner.turn.rev = inner.turn.rev.saturating_add(1);
        let turn = Self::snapshot_turn(inner);
        let _ = tx.send(LiveBroadcast::Event(SessionStreamEvent::ActiveTurn { turn }));
    }

    fn ensure_work(inner: &mut LiveState, turn_idx: usize) {
        if !inner.work_open {
            inner.work_open = true;
            let work_id = format!(
                "{}-work-{turn_idx}-{}",
                inner.turn.run_id,
                inner.turn.message.items.len()
            );
            inner.work_starts.insert(work_id.clone(), Instant::now());
            inner.turn.message.items.push(MessageItemView::Work {
                id: work_id,
                active: true,
                stopped: false,
                duration_ms: Some(0),
            });
        }
    }

    fn close_work(inner: &mut LiveState, stopped: bool) {
        if !inner.work_open {
            if stopped
                && !inner
                    .turn
                    .message
                    .items
                    .iter()
                    .any(|i| matches!(i, MessageItemView::Work { .. }))
            {
                let elapsed = inner.turn_started.elapsed().as_millis() as u64;
                inner.turn.message.items.insert(
                    0,
                    MessageItemView::Work {
                        id: format!("{}-stopped", inner.turn.run_id),
                        active: false,
                        stopped: true,
                        duration_ms: Some(elapsed),
                    },
                );
            }
            return;
        }
        inner.work_open = false;
        let mut closed_id = None;
        if let Some(MessageItemView::Work {
            id,
            active,
            stopped: st,
            duration_ms,
        }) = inner
            .turn
            .message
            .items
            .iter_mut()
            .rev()
            .find(|i| matches!(i, MessageItemView::Work { active: true, .. }))
        {
            *active = false;
            *st = stopped;
            if let Some(started) = inner.work_starts.get(id) {
                *duration_ms = Some(started.elapsed().as_millis() as u64);
            }
            closed_id = Some(id.clone());
        }
        if let Some(id) = closed_id {
            inner.work_starts.remove(&id);
        }
    }

    fn deactivate_open_items(inner: &mut LiveState, interrupted: bool) {
        Self::close_work(inner, interrupted);
        let mut finished_reasoning = Vec::new();
        for item in &mut inner.turn.message.items {
            match item {
                MessageItemView::Text { active, .. } if *active => {
                    *active = false;
                }
                MessageItemView::Reasoning {
                    id,
                    active,
                    duration_ms,
                    ..
                } if *active => {
                    *active = false;
                    if let Some(started) = inner.reasoning_starts.get(id) {
                        *duration_ms = Some(started.elapsed().as_millis() as u64);
                    }
                    finished_reasoning.push(id.clone());
                }
                MessageItemView::ToolCall { status, .. } if *status == ToolStatus::Running => {
                    *status = if interrupted { ToolStatus::Error } else { ToolStatus::Done };
                }
                _ => {}
            }
        }
        for id in finished_reasoning {
            inner.reasoning_starts.remove(&id);
        }
    }

    pub fn on_stream_event(&self, turn_idx: usize, event: StreamEvent) {
        let mut inner = self.lock();
        match event {
            StreamEvent::Reasoning { part, text } => {
                if text.is_empty() {
                    return;
                }
                let id = self.item_id(turn_idx, part.index());
                if let Some(MessageItemView::Reasoning { text: buf, .. }) = inner
                    .turn
                    .message
                    .items
                    .iter_mut()
                    .find(|i| matches!(i, MessageItemView::Reasoning { id: eid, .. } if *eid == id))
                {
                    buf.push_str(&text);
                    inner.turn.rev = inner.turn.rev.saturating_add(1);
                    let _ = self.tx.send(LiveBroadcast::Event(SessionStreamEvent::Append {
                        run_id: self.run_id.clone(),
                        rev: inner.turn.rev,
                        base_seq: inner.turn.base_seq,
                        item_id: id,
                        is_reasoning: true,
                        delta: text,
                    }));
                } else {
                    if text.trim().is_empty() {
                        return;
                    }
                    Self::ensure_work(&mut inner, turn_idx);
                    inner.reasoning_starts.insert(id.clone(), Instant::now());
                    inner.turn.message.items.push(MessageItemView::Reasoning {
                        id,
                        text,
                        active: true,
                        duration_ms: Some(0),
                    });
                    Self::emit_snapshot(&self.tx, &mut inner);
                }
            }
            StreamEvent::Text { part, text } => {
                if text.is_empty() {
                    return;
                }
                let id = self.item_id(turn_idx, part.index());
                if let Some(pos) = inner
                    .turn
                    .message
                    .items
                    .iter()
                    .position(|i| matches!(i, MessageItemView::Text { id: eid, .. } if *eid == id))
                {
                    let closed_work = inner.work_open;
                    Self::close_work(&mut inner, false);
                    if let Some(MessageItemView::Text { text: buf, .. }) =
                        inner.turn.message.items.get_mut(pos)
                    {
                        buf.push_str(&text);
                    }
                    if closed_work {
                        Self::emit_snapshot(&self.tx, &mut inner);
                        return;
                    }
                    inner.turn.rev = inner.turn.rev.saturating_add(1);
                    let _ = self.tx.send(LiveBroadcast::Event(SessionStreamEvent::Append {
                        run_id: self.run_id.clone(),
                        rev: inner.turn.rev,
                        base_seq: inner.turn.base_seq,
                        item_id: id,
                        is_reasoning: false,
                        delta: text,
                    }));
                } else {
                    if text.trim().is_empty() {
                        return;
                    }
                    Self::close_work(&mut inner, false);
                    inner.turn.message.items.push(MessageItemView::Text {
                        id,
                        text,
                        active: true,
                    });
                    Self::emit_snapshot(&self.tx, &mut inner);
                }
            }
            StreamEvent::End { part, content } => {
                let id = self.item_id(turn_idx, part.index());
                match content {
                    AssistantContent::Text(t) => {
                        if let Some(pos) = inner
                            .turn
                            .message
                            .items
                            .iter()
                            .position(|i| matches!(i, MessageItemView::Text { id: eid, .. } if *eid == id))
                        {
                            if !t.text.trim().is_empty() {
                                if let Some(MessageItemView::Text { text, active, .. }) =
                                    inner.turn.message.items.get_mut(pos)
                                {
                                    *text = t.text;
                                    *active = false;
                                }
                            } else {
                                inner.turn.message.items.remove(pos);
                            }
                        } else if !t.text.trim().is_empty() {
                            Self::close_work(&mut inner, false);
                            inner.turn.message.items.push(MessageItemView::Text {
                                id,
                                text: t.text,
                                active: false,
                            });
                        }
                        Self::emit_snapshot(&self.tx, &mut inner);
                    }
                    AssistantContent::Reasoning(r) => {
                        let elapsed = inner
                            .reasoning_starts
                            .remove(&id)
                            .map(|s| s.elapsed().as_millis() as u64);
                        if let Some(pos) = inner
                            .turn
                            .message
                            .items
                            .iter()
                            .position(|i| matches!(i, MessageItemView::Reasoning { id: eid, .. } if *eid == id))
                        {
                            if !r.redacted && !r.text.trim().is_empty() {
                                if let Some(MessageItemView::Reasoning {
                                    text,
                                    active,
                                    duration_ms,
                                    ..
                                }) = inner.turn.message.items.get_mut(pos)
                                {
                                    *text = r.text;
                                    *active = false;
                                    if elapsed.is_some() {
                                        *duration_ms = elapsed;
                                    }
                                }
                            } else {
                                inner.turn.message.items.remove(pos);
                            }
                        } else if !r.redacted && !r.text.trim().is_empty() {
                            Self::ensure_work(&mut inner, turn_idx);
                            inner.turn.message.items.push(MessageItemView::Reasoning {
                                id,
                                text: r.text,
                                active: false,
                                duration_ms: elapsed,
                            });
                        }
                        Self::emit_snapshot(&self.tx, &mut inner);
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    fn display_for_call(call: &ToolCall) -> (String, ToolDisplayInfo) {
        let arguments = Value::Object(call.function.arguments.clone());
        let name = call.function.name.to_string();
        let display = tool_display_info(&name, &arguments);
        (name, display)
    }

    pub fn on_tool_call(&self, turn_idx: usize, call: &ToolCall) {
        let mut inner = self.lock();
        let id = call.id.to_string();
        if inner.turn.message.items.iter().any(|i| {
            matches!(
                i,
                MessageItemView::ToolCall {
                    id: eid,
                    status: ToolStatus::Running,
                    ..
                } if *eid == id
            )
        }) {
            return;
        }
        Self::ensure_work(&mut inner, turn_idx);
        let (name, display) = Self::display_for_call(call);
        inner.turn.message.items.push(MessageItemView::ToolCall {
            id,
            name,
            display,
            output: None,
            status: ToolStatus::Running,
            diff: None,
        });
        Self::emit_snapshot(&self.tx, &mut inner);
    }

    pub fn on_tool_committed(&self, call: &ToolCall) {
        let mut inner = self.lock();
        let id = call.id.to_string();
        let (next_name, mut next_display) = Self::display_for_call(call);
        if let Some(MessageItemView::ToolCall {
            name,
            display,
            diff,
            ..
        }) = inner
            .turn
            .message
            .items
            .iter_mut()
            .rev()
            .find(|i| matches!(i, MessageItemView::ToolCall { id: eid, .. } if *eid == id))
        {
            if let Some(ref d) = *diff {
                next_display.added_lines = (d.added_lines > 0).then_some(d.added_lines);
                next_display.removed_lines = (d.removed_lines > 0).then_some(d.removed_lines);
            }
            if *name != next_name || *display != next_display {
                *name = next_name;
                *display = next_display;
                Self::emit_snapshot(&self.tx, &mut inner);
            }
        }
    }

    pub fn on_tool_result(&self, result: &ToolResult) {
        let mut inner = self.lock();
        let call_id = result.call.to_string();
        let mut recorded_diff: Option<ToolDiffSummary> = None;
        let mut updated = false;
        if let Some(MessageItemView::ToolCall {
            name,
            display,
            output,
            status,
            diff,
            ..
        }) = inner
            .turn
            .message
            .items
            .iter_mut()
            .rev()
            .find(|i| matches!(i, MessageItemView::ToolCall { id, .. } if *id == call_id))
        {
            *output = project_tool_output(name, &result.content);
            *status = if result.is_error { ToolStatus::Error } else { ToolStatus::Done };
            if !result.is_error
                && matches!(name.as_str(), "write" | "edit" | "delete")
                && let Some(raw_path) = display.full_path.as_deref()
                && let Some(summary) = self.diff_recorder.take(name, raw_path)
            {
                display.added_lines = (summary.added_lines > 0).then_some(summary.added_lines);
                display.removed_lines = (summary.removed_lines > 0).then_some(summary.removed_lines);
                *diff = Some(summary.clone());
                recorded_diff = Some(summary);
            }
            updated = true;
        }
        if let Some(summary) = recorded_diff {
            inner.tool_diffs.insert(call_id, summary);
        }
        if updated {
            Self::emit_snapshot(&self.tx, &mut inner);
        }
    }

    pub fn on_model_retried(&self, turn_idx: usize) {
        let mut inner = self.lock();
        let prefix = format!("{}-{turn_idx}-", self.run_id);
        let work_prefix = format!("{}-work-{turn_idx}-", self.run_id);
        inner.turn.message.items.retain(|i| match i {
            MessageItemView::Text { id, .. } | MessageItemView::Reasoning { id, .. } => {
                !id.starts_with(&prefix)
            }
            MessageItemView::Work { id, .. } => !id.starts_with(&work_prefix),
            _ => true,
        });
        inner.work_starts.retain(|id, _| !id.starts_with(&work_prefix));
        inner.reasoning_starts.retain(|id, _| !id.starts_with(&prefix));
        if !inner
            .turn
            .message
            .items
            .iter()
            .any(|i| matches!(i, MessageItemView::Work { active: true, .. }))
        {
            inner.work_open = false;
        }
        Self::emit_snapshot(&self.tx, &mut inner);
    }

    pub fn on_usage(&self, usage: TurnUsage) {
        let mut inner = self.lock();
        inner.turn.usage = Some(usage);
        Self::emit_snapshot(&self.tx, &mut inner);
    }

    pub fn on_compacted(&self, id: String, original_message_count: u64, ts: i64) {
        let mut inner = self.lock();
        Self::deactivate_open_items(&mut inner, false);
        inner.turn.message.items.push(MessageItemView::Compacted {
            id,
            original_message_count,
            ts,
        });
        inner.turn.message.notice = None;
        Self::emit_snapshot(&self.tx, &mut inner);
    }

    pub fn set_notice(&self, notice: Option<String>) {
        let mut inner = self.lock();
        let next = notice.filter(|s| !s.trim().is_empty());
        if inner.turn.message.notice != next {
            inner.turn.message.notice = next;
            Self::emit_snapshot(&self.tx, &mut inner);
        }
    }

    pub fn push_file_invalidated(&self, path: String) {
        let _ = self.tx.send(LiveBroadcast::Event(SessionStreamEvent::FileInvalidated {
            path,
        }));
    }

    pub fn on_run_ended_uncommitted(&self, interrupted: bool, error: Option<String>) {
        let mut inner = self.lock();
        Self::deactivate_open_items(&mut inner, interrupted);
        inner.turn.message.streaming = false;
        if error.is_some() {
            inner.turn.message.error = error;
        }
        Self::emit_snapshot(&self.tx, &mut inner);
    }

    pub fn export_turn_timing(&self) -> TurnTimingAside {
        let inner = self.lock();
        let mut work_durations_ms = Vec::new();
        let mut reasoning_durations_ms = Vec::new();
        for item in &inner.turn.message.items {
            match item {
                MessageItemView::Work {
                    id,
                    active,
                    duration_ms,
                    ..
                } => {
                    let ms = if *active {
                        inner.work_starts.get(id).map(|s| s.elapsed().as_millis() as u64)
                    } else {
                        *duration_ms
                    };
                    work_durations_ms.push(ms);
                }
                MessageItemView::Reasoning {
                    id,
                    active,
                    duration_ms,
                    ..
                } => {
                    let ms = if *active {
                        inner
                            .reasoning_starts
                            .get(id)
                            .map(|s| s.elapsed().as_millis() as u64)
                    } else {
                        *duration_ms
                    };
                    reasoning_durations_ms.push(ms);
                }
                _ => {}
            }
        }
        TurnTimingAside {
            work_durations_ms,
            reasoning_durations_ms,
        }
    }

    pub fn export_turn_diffs(&self) -> BTreeMap<String, ToolDiffSummary> {
        self.lock().tool_diffs.clone()
    }

    pub fn record_committed_seq(&self, seq: i64) {
        let mut inner = self.lock();
        inner.committed_seq = Some(inner.committed_seq.map_or(seq, |prev| prev.max(seq)));
        inner.turn.base_seq = inner.turn.base_seq.max(seq);
    }

    pub fn emit_committed(&self, seq: i64, messages: Vec<ChatMessageView>) {
        let mut inner = self.lock();
        inner.committed_seq = Some(inner.committed_seq.map_or(seq, |prev| prev.max(seq)));
        inner.turn.base_seq = inner.turn.base_seq.max(seq);
        if !messages.is_empty() {
            let _ = self.tx.send(LiveBroadcast::Event(SessionStreamEvent::Committed {
                seq,
                messages,
                usage: None,
            }));
        }
    }

    pub fn mark_committed(
        &self,
        last_seq: i64,
        messages: Vec<ChatMessageView>,
        usage: Option<TurnUsage>,
    ) {
        {
            let mut inner = self.lock();
            inner.committed_seq = Some(last_seq);
            inner.turn.message.streaming = false;
            inner.finished = true;
            let _ = self.tx.send(LiveBroadcast::TurnCommitted {
                run_id: self.run_id.clone(),
                last_seq,
                messages,
                usage,
            });
        }
        let _ = self.done.send_replace(true);
    }

    pub fn mark_save_failed(&self, error: String) {
        {
            let mut inner = self.lock();
            Self::deactivate_open_items(&mut inner, true);
            inner.turn.message.streaming = false;
            inner.turn.message.error = Some(error.clone());
            inner.save_failed = true;
            inner.save_error = Some(error.clone());
            inner.finished = true;
            Self::emit_snapshot(&self.tx, &mut inner);
            let _ = self.tx.send(LiveBroadcast::SaveFailed(error));
        }
        let _ = self.done.send_replace(true);
    }

    pub fn finish(&self) {
        self.lock().finished = true;
        let _ = self.done.send_replace(true);
    }

    pub fn is_finished(&self) -> bool {
        self.lock().finished
    }

    pub fn snapshot_and_subscribe(
        &self,
    ) -> (
        ActiveTurnView,
        bool,
        bool,
        Option<String>,
        Option<i64>,
        broadcast::Receiver<LiveBroadcast>,
    ) {
        let inner = self.lock();
        (
            Self::snapshot_turn(&inner),
            inner.finished,
            inner.save_failed,
            inner.save_error.clone(),
            inner.committed_seq,
            self.tx.subscribe(),
        )
    }

    pub fn current_state(&self) -> (ActiveTurnView, bool, bool, Option<String>, Option<i64>) {
        let inner = self.lock();
        (
            Self::snapshot_turn(&inner),
            inner.finished,
            inner.save_failed,
            inner.save_error.clone(),
            inner.committed_seq,
        )
    }

    pub async fn wait_finished(&self) {
        let mut watcher = self.done.subscribe();
        while !self.is_finished() {
            if watcher.changed().await.is_err() {
                return;
            }
        }
    }
}

enum EmitOutcome {
    Complete,
    Closed,
    StoreError,
}

async fn emit_committed_after(
    store: &dyn SessionStore,
    session_id: &str,
    cursor: &mut i64,
    tx: &mpsc::Sender<SessionStreamEvent>,
) -> EmitOutcome {
    if tx.is_closed() {
        return EmitOutcome::Closed;
    }
    let (latest_seq, messages) = match store.get_messages_after(session_id, *cursor).await {
        Ok(res) => res,
        Err(error) => {
            tracing::error!(session = %session_id, %error, "failed reading committed messages");
            return EmitOutcome::StoreError;
        }
    };
    if !messages.is_empty() && latest_seq > *cursor {
        if tx
            .send(SessionStreamEvent::Committed {
                seq: latest_seq,
                messages,
                usage: None,
            })
            .await
            .is_err()
        {
            return EmitOutcome::Closed;
        }
        *cursor = latest_seq;
    }
    EmitOutcome::Complete
}

pub fn spawn_session_stream(
    store: Arc<dyn SessionStore>,
    live: Option<Arc<LiveRun>>,
    shutdown: CancellationToken,
    session_id: String,
    after_seq: i64,
) -> mpsc::Receiver<SessionStreamEvent> {
    let (tx, rx) = mpsc::channel(config::SUBSCRIBER_CHANNEL_CAPACITY);
    tokio::spawn(async move {
        let mut cursor = after_seq.max(0);
        let Some(run) = live else {
            if !matches!(
                emit_committed_after(store.as_ref(), &session_id, &mut cursor, &tx).await,
                EmitOutcome::Complete
            ) {
                return;
            }
            let _ = tx
                .send(SessionStreamEvent::Done {
                    last_seq: cursor,
                    running: false,
                    error: None,
                })
                .await;
            return;
        };
        let (initial_turn, finished, save_failed, save_error, committed_seq, mut sub) =
            run.snapshot_and_subscribe();
        if finished {
            if !save_failed {
                let _ = emit_committed_after(store.as_ref(), &session_id, &mut cursor, &tx).await;
            } else {
                let _ = tx.send(SessionStreamEvent::ActiveTurn { turn: initial_turn }).await;
            }
            let final_seq = if save_failed {
                cursor
            } else {
                committed_seq.unwrap_or(cursor).max(cursor)
            };
            let _ = tx
                .send(SessionStreamEvent::Done {
                    last_seq: final_seq,
                    running: false,
                    error: save_error,
                })
                .await;
            return;
        }
        if !matches!(
            emit_committed_after(store.as_ref(), &session_id, &mut cursor, &tx).await,
            EmitOutcome::Complete
        ) {
            return;
        }
        let (turn, finished_now, save_failed_now, save_error_now, committed_seq_now) =
            run.current_state();
        if finished_now {
            if !save_failed_now {
                if !matches!(
                    emit_committed_after(store.as_ref(), &session_id, &mut cursor, &tx).await,
                    EmitOutcome::Complete
                ) {
                    return;
                }
            } else {
                let _ = tx.send(SessionStreamEvent::ActiveTurn { turn }).await;
            }
            let final_seq = if save_failed_now {
                cursor
            } else {
                committed_seq_now.unwrap_or(cursor).max(cursor)
            };
            let _ = tx
                .send(SessionStreamEvent::Done {
                    last_seq: final_seq,
                    running: false,
                    error: save_error_now,
                })
                .await;
            return;
        }
        let mut sent_rev = turn.rev;
        if tx.send(SessionStreamEvent::ActiveTurn { turn }).await.is_err() {
            return;
        }

        loop {
            tokio::select! {
                _ = shutdown.cancelled() => {
                    let _ = tx
                        .send(SessionStreamEvent::Done {
                            last_seq: cursor,
                            running: !run.is_finished(),
                            error: None,
                        })
                        .await;
                    return;
                }
                recv = sub.recv() => match recv {
                    Ok(LiveBroadcast::TurnCommitted { run_id, last_seq, messages, usage }) => {
                        let final_seq = last_seq.max(cursor);
                        if tx
                            .send(SessionStreamEvent::TurnCommitted {
                                run_id,
                                last_seq: final_seq,
                                messages,
                                usage,
                            })
                            .await
                            .is_err()
                        {
                            return;
                        }
                        let _ = tx
                            .send(SessionStreamEvent::Done {
                                last_seq: final_seq,
                                running: false,
                                error: None,
                            })
                            .await;
                        return;
                    }
                    Ok(LiveBroadcast::SaveFailed(error)) => {
                        let _ = tx
                            .send(SessionStreamEvent::Done {
                                last_seq: cursor,
                                running: false,
                                error: Some(error),
                            })
                            .await;
                        return;
                    }
                    Ok(LiveBroadcast::Event(ev)) => {
                        match &ev {
                            SessionStreamEvent::Committed { seq, .. } => {
                                if *seq <= cursor {
                                    continue;
                                }
                                cursor = *seq;
                            }
                            SessionStreamEvent::ActiveTurn { turn } => {
                                if turn.rev <= sent_rev {
                                    continue;
                                }
                                sent_rev = turn.rev;
                            }
                            SessionStreamEvent::Append { rev, .. } => {
                                if *rev <= sent_rev {
                                    continue;
                                }
                                sent_rev = *rev;
                            }
                            _ => {}
                        }
                        if tx.send(ev).await.is_err() {
                            return;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        let (fresh, is_finished, is_save_failed, err, committed_seq) =
                            run.current_state();
                        if is_finished {
                            if !is_save_failed {
                                if !matches!(
                                    emit_committed_after(store.as_ref(), &session_id, &mut cursor, &tx).await,
                                    EmitOutcome::Complete
                                ) {
                                    return;
                                }
                            } else {
                                let _ = tx.send(SessionStreamEvent::ActiveTurn { turn: fresh }).await;
                            }
                            let final_seq = if is_save_failed {
                                cursor
                            } else {
                                committed_seq.unwrap_or(cursor).max(cursor)
                            };
                            let _ = tx
                                .send(SessionStreamEvent::Done {
                                    last_seq: final_seq,
                                    running: false,
                                    error: err,
                                })
                                .await;
                            return;
                        }
                        if !matches!(
                            emit_committed_after(store.as_ref(), &session_id, &mut cursor, &tx).await,
                            EmitOutcome::Complete
                        ) {
                            return;
                        }
                        sent_rev = fresh.rev;
                        if tx.send(SessionStreamEvent::ActiveTurn { turn: fresh }).await.is_err() {
                            return;
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                },
            }
        }
        let _ = emit_committed_after(store.as_ref(), &session_id, &mut cursor, &tx).await;
        let _ = tx
            .send(SessionStreamEvent::Done {
                last_seq: cursor,
                running: false,
                error: None,
            })
            .await;
    });
    rx
}
