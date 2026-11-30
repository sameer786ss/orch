use std::sync::atomic::{AtomicU64, Ordering};

use orch_protocol::events::{
    ActiveTurnSnapshot, ChatEvent, LiveTurnItem, SessionRecord, SessionStreamEvent, TurnUsage,
};
pub use orch_protocol::reducer::{
    apply_event_to_snapshot, finalize_snapshot_items, live_item_to_view, reduce_records,
    snapshot_to_active_turn, ActiveTurnView, AttachmentView, ChatMessageView, MessageItemView,
    MessageRole, SessionPatch,
};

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

#[derive(Debug, Default)]
pub struct ApplyOutcome {
    pub patches: Vec<SessionPatch>,
    pub needs_resync: bool,
}

/// Incremental session log state that stores immutable committed `ChatMessageView` pages
/// separately from the single live active turn, emitting O(1) `SessionPatch` increments
/// without ever re-reducing historical messages during streaming.
#[derive(Debug, Clone, Default)]
pub struct SessionLogState {
    pub session_id: String,
    pub committed_messages: Vec<ChatMessageView>,
    pub pending_assistant_records: Vec<SessionRecord>,
    pub optimistic_user: Option<ChatMessageView>,
    pub live: Option<ActiveTurnSnapshot>,
    pub tail_error: Option<String>,
    pub last_seq: i64,
    pub earliest_seq: Option<i64>,
    pub has_more: bool,
    pub usage: Option<TurnUsage>,
}

impl SessionLogState {
    pub fn reset(&mut self) -> SessionPatch {
        self.session_id.clear();
        self.committed_messages.clear();
        self.pending_assistant_records.clear();
        self.optimistic_user = None;
        self.live = None;
        self.tail_error = None;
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
        self.tail_error = None;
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
        self.tail_error = None;
        let trimmed = text.trim();
        let opt = if !trimmed.is_empty() || !attachments.is_empty() {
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
        } else {
            self.tail_error = Some(message.clone());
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
                    let cleared_opt = self.optimistic_user.take().is_some();
                    if cleared_opt {
                        outcome
                            .patches
                            .push(SessionPatch::OptimisticUserSet { message: None });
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
                self.tail_error = None;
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
            SessionStreamEvent::Delta {
                run_id,
                rev,
                base_seq,
                event,
            } => {
                if let ChatEvent::FileWritten { path } = event {
                    outcome
                        .patches
                        .push(SessionPatch::FileInvalidated { path: path.clone() });
                }
                if let ChatEvent::Usage(u) = event {
                    self.usage = Some(*u);
                }
                self.last_seq = self.last_seq.max(*base_seq);

                // Monotonic revision enforcement per run_id.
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

                let is_same_run = self
                    .live
                    .as_ref()
                    .is_some_and(|existing| existing.run_id == *run_id);
                if !is_same_run {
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
                // Fast O(1) text/reasoning append path when extending an already-open item.
                let fast_append = match event {
                    ChatEvent::TextDelta { text } if !text.is_empty() => {
                        match snap.items.last() {
                            Some(LiveTurnItem::Text { active: true, .. }) => {
                                Some((false, snap.items.len() - 1, text.clone()))
                            }
                            _ => None,
                        }
                    }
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
                    outcome
                        .patches
                        .push(SessionPatch::OptimisticUserSet { message: None });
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
                    self.tail_error = Some(message.clone());
                    outcome.patches.push(SessionPatch::SessionError { message });
                }
            }
        }
        outcome
    }
}
