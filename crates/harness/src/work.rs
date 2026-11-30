use std::collections::HashMap;
use std::time::Instant;

use serde_json::Value;

use crate::events::{ChatEvent, EventSink, ToolDisplayInfo, TurnUsage};

enum OpenStep {
    Reasoning { started: Instant, text: String },
    Text { text: String },
}

struct ActiveWork {
    started: Instant,
    items: Vec<ChatEvent>,
}

/// Lock-free turn recorder: mutating methods return live events to emit AFTER dropping any lock,
/// maintain chronological `WorkStart` -> items -> `WorkStop` ordering in `completed`, and keep
/// completed records buffered until acknowledged via `ack_completed`.
pub struct TurnRecorder {
    work: Option<ActiveWork>,
    open: Option<OpenStep>,
    pending_tools: HashMap<String, usize>,
    completed: Vec<ChatEvent>,
    committed_text_prefix: String,
}

impl Default for TurnRecorder {
    fn default() -> Self {
        Self::new()
    }
}

impl TurnRecorder {
    pub fn new() -> Self {
        Self {
            work: None,
            open: None,
            pending_tools: HashMap::new(),
            completed: Vec::new(),
            committed_text_prefix: String::new(),
        }
    }

    fn ensure_work(&mut self, live: &mut Vec<ChatEvent>) {
        if self.work.is_some() {
            return;
        }
        live.push(ChatEvent::WorkStart);
        self.work = Some(ActiveWork {
            started: Instant::now(),
            items: Vec::new(),
        });
    }

    fn close_open_step(&mut self, live: &mut Vec<ChatEvent>) {
        let Some(open) = self.open.take() else {
            return;
        };
        match open {
            OpenStep::Reasoning { started, text } => {
                let duration_seconds = started.elapsed().as_secs_f64().round().max(1.0) as u64;
                live.push(ChatEvent::ReasoningStop {
                    duration_seconds,
                    text: None,
                });
                if let Some(work) = &mut self.work {
                    work.items.push(ChatEvent::ReasoningStop {
                        duration_seconds,
                        text: Some(text),
                    });
                }
            }
            OpenStep::Text { text } => {
                live.push(ChatEvent::TextStop { text: None });
                if !text.is_empty() {
                    if !self.committed_text_prefix.is_empty() {
                        self.committed_text_prefix.push('\n');
                    }
                    self.committed_text_prefix.push_str(&text);
                    self.completed.push(ChatEvent::TextStop { text: Some(text) });
                }
            }
        }
    }

    fn close_work(&mut self, stopped: bool, live: &mut Vec<ChatEvent>) {
        let Some(mut active) = self.work.take() else {
            return;
        };
        if !self.pending_tools.is_empty() {
            for (_, idx) in self.pending_tools.drain() {
                if let Some(ChatEvent::ToolCall { is_error, .. }) = active.items.get_mut(idx) {
                    *is_error = true;
                }
            }
        }
        let duration_seconds = active.started.elapsed().as_secs_f64().round().max(1.0) as u64;
        live.push(ChatEvent::WorkStop {
            duration_seconds,
            stopped,
        });
        // Chronological order: WorkStart -> child items -> WorkStop
        self.completed.push(ChatEvent::WorkStart);
        self.completed.extend(active.items);
        self.completed.push(ChatEvent::WorkStop {
            duration_seconds,
            stopped,
        });
    }

    pub fn on_reasoning_delta(&mut self, text: String) -> Vec<ChatEvent> {
        let mut live = Vec::new();
        if text.is_empty() {
            return live;
        }
        if !matches!(self.open, Some(OpenStep::Reasoning { .. })) {
            self.close_open_step(&mut live);
            self.ensure_work(&mut live);
            live.push(ChatEvent::ReasoningStart);
            self.open = Some(OpenStep::Reasoning {
                started: Instant::now(),
                text: String::new(),
            });
        }
        if let Some(OpenStep::Reasoning { text: buf, .. }) = &mut self.open {
            buf.push_str(&text);
        }
        live.push(ChatEvent::ReasoningDelta { text });
        live
    }

    pub fn on_text_delta(&mut self, text: String) -> Vec<ChatEvent> {
        let mut live = Vec::new();
        if text.is_empty() {
            return live;
        }
        if !matches!(self.open, Some(OpenStep::Text { .. })) {
            self.close_open_step(&mut live);
            self.close_work(false, &mut live);
            self.open = Some(OpenStep::Text {
                text: String::new(),
            });
        }
        if let Some(OpenStep::Text { text: buf }) = &mut self.open {
            buf.push_str(&text);
        }
        live.push(ChatEvent::TextDelta { text });
        live
    }

    pub fn on_tool_call(
        &mut self,
        id: String,
        name: String,
        arguments: Value,
        display: ToolDisplayInfo,
    ) -> Vec<ChatEvent> {
        let mut live = Vec::new();
        self.close_open_step(&mut live);
        self.ensure_work(&mut live);
        live.push(ChatEvent::ToolStart {
            id: id.clone(),
            name: name.clone(),
            arguments: arguments.clone(),
            display: display.clone(),
        });
        if let Some(work) = &mut self.work {
            let idx = work.items.len();
            self.pending_tools.insert(id.clone(), idx);
            work.items.push(ChatEvent::ToolCall {
                id,
                name,
                arguments,
                display,
                output: None,
                is_error: false,
            });
        }
        live
    }

    pub fn on_tool_result(&mut self, call_id: String, is_error: bool, output: String) -> Vec<ChatEvent> {
        let live = vec![ChatEvent::ToolResult {
            call_id: call_id.clone(),
            is_error,
            output: output.clone(),
        }];
        if let Some(idx) = self.pending_tools.remove(&call_id) {
            if let Some(work) = &mut self.work {
                if let Some(ChatEvent::ToolCall {
                    output: slot_out,
                    is_error: slot_err,
                    ..
                }) = work.items.get_mut(idx)
                {
                    *slot_out = Some(output);
                    *slot_err = is_error;
                }
            }
        }
        live
    }

    pub fn usage_event(usage: TurnUsage) -> ChatEvent {
        ChatEvent::Usage(usage)
    }

    pub fn reset_partial_text(&mut self) {
        self.committed_text_prefix.clear();
    }

    /// Peek unacknowledged completed events without dropping them; call `ack_completed(n)`
    /// only after `SessionStore::commit_step` succeeds.
    pub fn peek_completed(&self) -> Vec<ChatEvent> {
        self.completed.clone()
    }

    pub fn ack_completed(&mut self, count: usize) {
        let n = count.min(self.completed.len());
        self.completed.drain(..n);
    }

    pub fn close_for_compaction(
        &mut self,
        id: String,
        original_message_count: u64,
        ts: i64,
        context_tokens: u64,
    ) -> (Vec<ChatEvent>, Vec<ChatEvent>) {
        let mut live = Vec::new();
        self.close_open_step(&mut live);
        self.close_work(false, &mut live);
        let event = ChatEvent::Compacted {
            id,
            original_message_count,
            ts,
            context_tokens,
        };
        live.push(event.clone());
        self.completed.push(event);
        (live, self.completed.clone())
    }

    pub fn finish(
        &mut self,
        stopped: bool,
        failure_message: Option<&str>,
    ) -> (Vec<ChatEvent>, Vec<ChatEvent>, String) {
        let mut live = Vec::new();
        self.close_open_step(&mut live);
        self.close_work(stopped, &mut live);
        if let Some(message) = failure_message {
            self.completed.push(ChatEvent::error(message));
        }
        let partial_text = std::mem::take(&mut self.committed_text_prefix);
        (live, self.completed.clone(), partial_text)
    }
}

pub fn emit_all(sink: &dyn EventSink, events: Vec<ChatEvent>) {
    for event in events {
        sink.send(event);
    }
}
