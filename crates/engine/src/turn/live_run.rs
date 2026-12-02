use std::sync::{Arc, Mutex, MutexGuard};

use orch_protocol::events::{ActiveTurnSnapshot, ChatEvent, SessionRecord, SessionStreamEvent};
use tokio::sync::{broadcast, mpsc, watch};
use tokio_util::sync::CancellationToken;

use crate::config;
use crate::traits::SessionStore;
use orch_protocol::views::apply_event_to_snapshot;

const LIVE_BROADCAST_CAPACITY: usize = 512;
const ENTRY_BATCH_SIZE: usize = 128;

#[derive(Clone)]
pub enum LiveBroadcast {
    Delta(SessionStreamEvent),
    TurnCommitted { run_id: String, last_seq: i64 },
}

struct LiveState {
    snapshot: ActiveTurnSnapshot,
    finished: bool,
    committed_seq: Option<i64>,
    committed_entries: Vec<SessionRecord>,
    committed_from: Option<i64>,
    committed_to: Option<i64>,
}

pub struct LiveRun {
    pub run_id: String,
    pub idempotency_key: Option<String>,
    pub cancel: CancellationToken,
    inner: Mutex<LiveState>,
    tx: broadcast::Sender<LiveBroadcast>,
    done: watch::Sender<bool>,
}

impl LiveRun {
    pub fn new(run_id: String, base_seq: i64, idempotency_key: Option<String>) -> Arc<Self> {
        let (tx, _) = broadcast::channel(LIVE_BROADCAST_CAPACITY);
        let (done, _) = watch::channel(false);
        Arc::new(Self {
            run_id: run_id.clone(),
            idempotency_key,
            cancel: CancellationToken::new(),
            inner: Mutex::new(LiveState {
                snapshot: ActiveTurnSnapshot {
                    run_id,
                    rev: 0,
                    base_seq,
                    items: Vec::new(),
                    notice: None,
                    error: None,
                    usage: None,
                },
                finished: false,
                committed_seq: None,
                committed_entries: Vec::new(),
                committed_from: None,
                committed_to: None,
            }),
            tx,
            done,
        })
    }

    fn lock(&self) -> MutexGuard<'_, LiveState> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn base_seq(&self) -> i64 {
        self.lock().snapshot.base_seq
    }

    pub fn set_base_seq(&self, base_seq: i64) {
        self.lock().snapshot.base_seq = base_seq;
    }

    pub fn push_event(&self, event: ChatEvent) {
        let mut inner = self.lock();
        inner.snapshot.rev = inner.snapshot.rev.saturating_add(1);
        let rev = inner.snapshot.rev;
        let base_seq = inner.snapshot.base_seq;
        apply_event_to_snapshot(&mut inner.snapshot, &event);
        let msg = SessionStreamEvent::Delta {
            run_id: self.run_id.clone(),
            rev,
            base_seq,
            event,
        };
        let _ = self.tx.send(LiveBroadcast::Delta(msg));
    }

    pub fn record_committed_entries(&self, first_seq: Option<i64>, events: Vec<ChatEvent>) {
        let Some(start) = first_seq.filter(|&s| s > 0) else {
            return;
        };
        if events.is_empty() {
            return;
        }
        let end = start + events.len() as i64 - 1;
        let mut inner = self.lock();
        match (inner.committed_from, inner.committed_to) {
            (None, None) => {
                inner.committed_from = Some(start);
                inner.committed_to = Some(end);
                inner.committed_entries.extend(
                    events
                        .into_iter()
                        .enumerate()
                        .map(|(i, event)| SessionRecord { seq: start + i as i64, event }),
                );
            }
            (Some(_), Some(to)) if start == to + 1 => {
                inner.committed_to = Some(end);
                inner.committed_entries.extend(
                    events
                        .into_iter()
                        .enumerate()
                        .map(|(i, event)| SessionRecord { seq: start + i as i64, event }),
                );
            }
            (Some(_), Some(to)) if end <= to => {}
            _ => {
                inner.committed_entries.clear();
                inner.committed_from = None;
                inner.committed_to = None;
            }
        }
    }

    fn committed_entries_slice(&self, after_seq: i64, target_seq: i64) -> Option<Vec<SessionRecord>> {
        if after_seq >= target_seq {
            return Some(Vec::new());
        }
        let inner = self.lock();
        let (from, to) = (inner.committed_from?, inner.committed_to?);
        (after_seq >= from - 1 && to >= target_seq).then(|| {
            inner
                .committed_entries
                .iter()
                .filter(|r| r.seq > after_seq && r.seq <= target_seq)
                .cloned()
                .collect()
        })
    }

    pub fn mark_committed(&self, last_seq: i64) {
        {
            let mut inner = self.lock();
            inner.committed_seq = Some(last_seq);
            inner.finished = true;
            let _ = self.tx.send(LiveBroadcast::TurnCommitted {
                run_id: self.run_id.clone(),
                last_seq,
            });
        }
        self.done.send_replace(true);
    }

    pub fn finish(&self) {
        self.lock().finished = true;
        self.done.send_replace(true);
    }

    pub fn is_finished(&self) -> bool {
        self.lock().finished
    }

    pub fn snapshot_and_subscribe(
        &self,
    ) -> (ActiveTurnSnapshot, bool, Option<i64>, broadcast::Receiver<LiveBroadcast>) {
        let inner = self.lock();
        (inner.snapshot.clone(), inner.finished, inner.committed_seq, self.tx.subscribe())
    }

    pub fn current_state(&self) -> (ActiveTurnSnapshot, bool, Option<i64>) {
        let inner = self.lock();
        (inner.snapshot.clone(), inner.finished, inner.committed_seq)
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
    live: Option<&LiveRun>,
    session_id: &str,
    cursor: &mut i64,
    max_seq: Option<i64>,
    tx: &mpsc::Sender<SessionStreamEvent>,
) -> EmitOutcome {
    if tx.is_closed() {
        return EmitOutcome::Closed;
    }
    if max_seq.is_some_and(|m| *cursor >= m) {
        return EmitOutcome::Complete;
    }
    if let (Some(run), Some(target)) = (live, max_seq)
        && let Some(cached) = run.committed_entries_slice(*cursor, target)
    {
        for record in cached {
            *cursor = (*cursor).max(record.seq);
            if tx.send(SessionStreamEvent::Entry { record }).await.is_err() {
                return EmitOutcome::Closed;
            }
        }
        return EmitOutcome::Complete;
    }
    loop {
        if tx.is_closed() {
            return EmitOutcome::Closed;
        }
        if max_seq.is_some_and(|m| *cursor >= m) {
            return EmitOutcome::Complete;
        }
        let batch = match store.get_entries_after_batch(session_id, *cursor, ENTRY_BATCH_SIZE).await {
            Ok(records) => records,
            Err(error) => {
                tracing::error!(session = %session_id, %error, "failed reading committed entries");
                return EmitOutcome::StoreError;
            }
        };
        let count = batch.len();
        for record in batch {
            if max_seq.is_some_and(|m| record.seq > m) {
                return EmitOutcome::Complete;
            }
            *cursor = (*cursor).max(record.seq);
            if tx.send(SessionStreamEvent::Entry { record }).await.is_err() {
                return EmitOutcome::Closed;
            }
        }
        if count < ENTRY_BATCH_SIZE {
            return EmitOutcome::Complete;
        }
    }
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
                emit_committed_after(store.as_ref(), None, &session_id, &mut cursor, None, &tx).await,
                EmitOutcome::Complete
            ) {
                return;
            }
            let _ = tx.send(SessionStreamEvent::Done { last_seq: cursor, running: false }).await;
            return;
        };
        let (snapshot, finished, committed_seq, mut sub) = run.snapshot_and_subscribe();
        if finished {
            let cap = committed_seq.filter(|&s| s > 0);
            let _ = emit_committed_after(store.as_ref(), Some(run.as_ref()), &session_id, &mut cursor, cap, &tx).await;
            let _ = tx
                .send(SessionStreamEvent::Done {
                    last_seq: committed_seq.unwrap_or(cursor).max(cursor),
                    running: false,
                })
                .await;
            return;
        }
        let pre_cap = (snapshot.base_seq > 0).then_some(snapshot.base_seq);
        if !matches!(
            emit_committed_after(store.as_ref(), Some(run.as_ref()), &session_id, &mut cursor, pre_cap, &tx).await,
            EmitOutcome::Complete
        ) {
            return;
        }
        if tx.send(SessionStreamEvent::LiveSnapshot { snapshot }).await.is_err() {
            return;
        }

        loop {
            tokio::select! {
                _ = shutdown.cancelled() => {
                    let _ = tx
                        .send(SessionStreamEvent::Done {
                            last_seq: cursor,
                            running: !run.is_finished(),
                        })
                        .await;
                    return;
                }
                recv = sub.recv() => match recv {
                    Ok(LiveBroadcast::TurnCommitted { run_id, last_seq }) => {
                        let cap = (last_seq > 0).then_some(last_seq);
                        if !matches!(
                            emit_committed_after(store.as_ref(), Some(run.as_ref()), &session_id, &mut cursor, cap, &tx).await,
                            EmitOutcome::Complete
                        ) {
                            return;
                        }
                        let final_seq = last_seq.max(cursor);
                        if tx
                            .send(SessionStreamEvent::TurnCommitted {
                                run_id,
                                last_seq: final_seq,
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
                            })
                            .await;
                        return;
                    }
                    Ok(LiveBroadcast::Delta(ev)) => {
                        if tx.send(ev).await.is_err() {
                            return;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        let (fresh, is_finished, committed_seq) = run.current_state();
                        if is_finished {
                            let cap = committed_seq.filter(|&s| s > 0);
                            let _ = emit_committed_after(store.as_ref(), Some(run.as_ref()), &session_id, &mut cursor, cap, &tx).await;
                            let final_seq = committed_seq.unwrap_or(cursor).max(cursor);
                            let _ = tx
                                .send(SessionStreamEvent::TurnCommitted {
                                    run_id: run.run_id.clone(),
                                    last_seq: final_seq,
                                })
                                .await;
                            let _ = tx
                                .send(SessionStreamEvent::Done {
                                    last_seq: final_seq,
                                    running: false,
                                })
                                .await;
                            return;
                        }
                        let lag_cap = (fresh.base_seq > 0).then_some(fresh.base_seq);
                        if !matches!(
                            emit_committed_after(store.as_ref(), Some(run.as_ref()), &session_id, &mut cursor, lag_cap, &tx).await,
                            EmitOutcome::Complete
                        ) {
                            return;
                        }
                        if tx.send(SessionStreamEvent::LiveSnapshot { snapshot: fresh }).await.is_err() {
                            return;
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                },
            }
        }
        let _ = emit_committed_after(store.as_ref(), Some(run.as_ref()), &session_id, &mut cursor, None, &tx).await;
        let _ = tx.send(SessionStreamEvent::Done { last_seq: cursor, running: false }).await;
    });
    rx
}
