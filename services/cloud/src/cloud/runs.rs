use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use orch_protocol::events::{ActiveTurnSnapshot, ChatEvent, SessionStreamEvent};
use orch_protocol::reducer::apply_event_to_snapshot;
use tokio::sync::{broadcast, mpsc, watch};
use tokio_util::sync::CancellationToken;

use crate::cloud::store::CloudSessionStore;
use crate::shared::config;
use crate::shared::sse::KEEP_ALIVE_BLOCK;
use crate::shared::util::now_ms;
use crate::state::ServerState;

const LIVE_BROADCAST_CAPACITY: usize = 512;

struct LiveState {
    snapshot: ActiveTurnSnapshot,
    finished: bool,
    committed_seq: Option<i64>,
}

pub struct LiveRun {
    pub run_id: String,
    pub cancel: CancellationToken,
    inner: Mutex<LiveState>,
    tx: broadcast::Sender<SessionStreamEvent>,
    done: watch::Sender<bool>,
}

impl LiveRun {
    pub fn new(run_id: String, base_seq: i64) -> Arc<Self> {
        let (tx, _) = broadcast::channel(LIVE_BROADCAST_CAPACITY);
        let (done, _) = watch::channel(false);
        Arc::new(Self {
            run_id: run_id.clone(),
            cancel: CancellationToken::new(),
            inner: Mutex::new(LiveState {
                snapshot: ActiveTurnSnapshot {
                    run_id,
                    base_seq,
                    items: Vec::new(),
                    notice: None,
                    error: None,
                    usage: None,
                },
                finished: false,
                committed_seq: None,
            }),
            tx,
            done,
        })
    }

    fn lock(&self) -> MutexGuard<'_, LiveState> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn set_base_seq(&self, base_seq: i64) {
        self.lock().snapshot.base_seq = base_seq;
    }

    pub fn push_event(&self, event: ChatEvent) {
        {
            let mut inner = self.lock();
            apply_event_to_snapshot(&mut inner.snapshot, &event);
        }
        let _ = self.tx.send(SessionStreamEvent::Delta {
            run_id: self.run_id.clone(),
            event,
        });
    }

    pub fn mark_committed(&self, last_seq: i64) {
        {
            let mut inner = self.lock();
            inner.committed_seq = Some(last_seq);
            inner.finished = true;
        }
        let _ = self.tx.send(SessionStreamEvent::TurnCommitted {
            run_id: self.run_id.clone(),
            last_seq,
        });
        self.done.send_replace(true);
    }

    pub fn finish(&self) {
        self.lock().finished = true;
        self.done.send_replace(true);
    }

    pub fn is_finished(&self) -> bool {
        self.lock().finished
    }

    pub fn snapshot_and_subscribe(&self) -> (ActiveTurnSnapshot, bool, Option<i64>, broadcast::Receiver<SessionStreamEvent>) {
        let rx = self.tx.subscribe();
        let inner = self.lock();
        (inner.snapshot.clone(), inner.finished, inner.committed_seq, rx)
    }

    pub fn current_snapshot(&self) -> ActiveTurnSnapshot {
        self.lock().snapshot.clone()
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

async fn emit_committed_after(
    store: &CloudSessionStore,
    session_id: &str,
    cursor: &mut i64,
    tx: &mpsc::Sender<String>,
) -> bool {
    let Ok(records) = store.get_entries_after(session_id, *cursor).await else {
        return true;
    };
    for record in records {
        *cursor = (*cursor).max(record.seq);
        if tx.send(SessionStreamEvent::Entry { record }.to_sse_block()).await.is_err() {
            return false;
        }
    }
    true
}

pub fn spawn_session_stream(
    state: ServerState,
    session_id: String,
    after_seq: i64,
) -> mpsc::Receiver<String> {
    let (tx, rx) = mpsc::channel(config::SUBSCRIBER_CHANNEL_CAPACITY);
    tokio::spawn(async move {
        let store = CloudSessionStore::new(
            state.db.clone(),
            state.storage.for_session(&session_id),
        );
        let mut cursor = after_seq.max(0);
        if !emit_committed_after(&store, &session_id, &mut cursor, &tx).await {
            return;
        }

        let live = state
            .active_runs
            .get(&session_id)
            .map(|entry| entry.value().clone())
            .filter(|run| !run.is_finished());

        if let Some(run) = live {
            let (snapshot, finished, committed_seq, mut sub) = run.snapshot_and_subscribe();
            if snapshot.base_seq > cursor
                && !emit_committed_after(&store, &session_id, &mut cursor, &tx).await
            {
                return;
            }
            if finished {
                let _ = emit_committed_after(&store, &session_id, &mut cursor, &tx).await;
                let final_seq = committed_seq.unwrap_or(cursor).max(cursor);
                let _ = tx
                    .send(SessionStreamEvent::Done { last_seq: final_seq, running: false }.to_sse_block())
                    .await;
                return;
            }
            if tx
                .send(SessionStreamEvent::LiveSnapshot { snapshot }.to_sse_block())
                .await
                .is_err()
            {
                return;
            }
            let mut ticker = tokio::time::interval(Duration::from_secs(config::KEEPALIVE_SECS));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tokio::select! {
                    recv = sub.recv() => {
                        match recv {
                            Ok(SessionStreamEvent::TurnCommitted { run_id, last_seq }) => {
                                if !emit_committed_after(&store, &session_id, &mut cursor, &tx).await {
                                    return;
                                }
                                let final_seq = last_seq.max(cursor);
                                if tx.send(SessionStreamEvent::TurnCommitted { run_id, last_seq: final_seq }.to_sse_block()).await.is_err() {
                                    return;
                                }
                                let _ = tx.send(SessionStreamEvent::Done { last_seq: final_seq, running: false }.to_sse_block()).await;
                                return;
                            }
                            Ok(event) => {
                                if tx.send(event.to_sse_block()).await.is_err() {
                                    return;
                                }
                            }
                            Err(broadcast::error::RecvError::Lagged(_)) => {
                                let fresh = run.current_snapshot();
                                if tx.send(SessionStreamEvent::LiveSnapshot { snapshot: fresh }.to_sse_block()).await.is_err() {
                                    return;
                                }
                            }
                            Err(broadcast::error::RecvError::Closed) => break,
                        }
                    }
                    _ = ticker.tick() => {
                        if tx.send(KEEP_ALIVE_BLOCK.to_string()).await.is_err() {
                            return;
                        }
                    }
                }
            }
            let _ = emit_committed_after(&store, &session_id, &mut cursor, &tx).await;
            let _ = tx
                .send(SessionStreamEvent::Done { last_seq: cursor, running: false }.to_sse_block())
                .await;
            return;
        }

        let mut failures = 0u32;
        loop {
            match state.db.get_session(&session_id).await {
                Ok(Some(rec)) if rec.is_running(now_ms()) => {
                    failures = 0;
                    if !emit_committed_after(&store, &session_id, &mut cursor, &tx).await {
                        return;
                    }
                    tokio::time::sleep(Duration::from_millis(config::TAIL_POLL_MS)).await;
                    if tx.send(KEEP_ALIVE_BLOCK.to_string()).await.is_err() {
                        return;
                    }
                }
                Ok(_) => {
                    let _ = emit_committed_after(&store, &session_id, &mut cursor, &tx).await;
                    let _ = tx
                        .send(SessionStreamEvent::Done { last_seq: cursor, running: false }.to_sse_block())
                        .await;
                    return;
                }
                Err(error) => {
                    tracing::warn!(session = %session_id, %error, "session stream poll failed");
                    failures += 1;
                    if failures >= config::TAIL_MAX_FAILURES {
                        let _ = tx
                            .send(SessionStreamEvent::Done { last_seq: cursor, running: false }.to_sse_block())
                            .await;
                        return;
                    }
                    tokio::time::sleep(Duration::from_millis(config::TAIL_POLL_MS)).await;
                }
            }
        }
    });
    rx
}
