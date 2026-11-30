use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use bytes::Bytes;
use orch_protocol::events::{ActiveTurnSnapshot, ChatEvent, SessionStreamEvent};
use orch_protocol::reducer::apply_event_to_snapshot;
use tokio::sync::{broadcast, mpsc, watch};
use tokio_util::sync::CancellationToken;

use crate::cloud::store::CloudSessionStore;
use crate::shared::config;
use crate::state::ServerState;

const LIVE_BROADCAST_CAPACITY: usize = 512;
const ENTRY_BATCH_SIZE: usize = 128;

#[derive(Clone)]
pub enum LiveBroadcast {
    Delta(Bytes),
    TurnCommitted { run_id: String, last_seq: i64 },
}

struct LiveState {
    snapshot: ActiveTurnSnapshot,
    finished: bool,
    committed_seq: Option<i64>,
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

    /// Atomically advance `rev`, update `ActiveTurnSnapshot`, and broadcast the single
    /// pre-serialized SSE frame while holding the lock so `snapshot_and_subscribe` never
    /// observes a torn or duplicated boundary.
    pub fn push_event(&self, event: ChatEvent) {
        let mut inner = self.lock();
        inner.snapshot.rev = inner.snapshot.rev.saturating_add(1);
        let rev = inner.snapshot.rev;
        let base_seq = inner.snapshot.base_seq;
        apply_event_to_snapshot(&mut inner.snapshot, &event);
        let sse_bytes = Bytes::from(
            SessionStreamEvent::Delta {
                run_id: self.run_id.clone(),
                rev,
                base_seq,
                event,
            }
            .to_sse_block(),
        );
        let _ = self.tx.send(LiveBroadcast::Delta(sse_bytes));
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
    ) -> (
        ActiveTurnSnapshot,
        bool,
        Option<i64>,
        broadcast::Receiver<LiveBroadcast>,
    ) {
        let inner = self.lock();
        let rx = self.tx.subscribe();
        (inner.snapshot.clone(), inner.finished, inner.committed_seq, rx)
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
    DbError,
}

async fn emit_committed_after(
    store: &CloudSessionStore,
    session_id: &str,
    cursor: &mut i64,
    tx: &mpsc::Sender<Bytes>,
) -> EmitOutcome {
    loop {
        if tx.is_closed() {
            return EmitOutcome::Closed;
        }
        let batch = match store
            .get_entries_after_batch(session_id, *cursor, ENTRY_BATCH_SIZE)
            .await
        {
            Ok(records) => records,
            Err(error) => {
                tracing::error!(session = %session_id, %error, "failed reading committed entries");
                return EmitOutcome::DbError;
            }
        };
        let count = batch.len();
        for record in batch {
            *cursor = (*cursor).max(record.seq);
            let bytes = Bytes::from(SessionStreamEvent::Entry { record }.to_sse_block());
            if tx.send(bytes).await.is_err() {
                return EmitOutcome::Closed;
            }
        }
        if count < ENTRY_BATCH_SIZE {
            return EmitOutcome::Complete;
        }
    }
}

pub fn spawn_session_stream(
    state: ServerState,
    session_id: String,
    after_seq: i64,
) -> mpsc::Receiver<Bytes> {
    let (tx, rx) = mpsc::channel(config::SUBSCRIBER_CHANNEL_CAPACITY);
    let shutdown = state.shutdown.clone();
    tokio::spawn(async move {
        let store = CloudSessionStore::new(
            state.db.clone(),
            state.storage.for_session(&session_id),
        );
        let mut cursor = after_seq.max(0);
        match emit_committed_after(&store, &session_id, &mut cursor, &tx).await {
            EmitOutcome::Complete => {}
            EmitOutcome::Closed | EmitOutcome::DbError => return,
        }

        // Single-VM authoritative live-run coordination: if there is an active in-process run,
        // stream directly from its broadcast channel; otherwise emit Done immediately.
        let live = state
            .active_runs
            .get(&session_id)
            .map(|entry| entry.value().clone());

        if let Some(run) = live {
            let (snapshot, finished, committed_seq, mut sub) = run.snapshot_and_subscribe();
            if snapshot.base_seq > cursor {
                match emit_committed_after(&store, &session_id, &mut cursor, &tx).await {
                    EmitOutcome::Complete => {}
                    EmitOutcome::Closed | EmitOutcome::DbError => return,
                }
            }
            if finished {
                let _ = emit_committed_after(&store, &session_id, &mut cursor, &tx).await;
                let final_seq = committed_seq.unwrap_or(cursor).max(cursor);
                let _ = tx
                    .send(Bytes::from(
                        SessionStreamEvent::Done {
                            last_seq: final_seq,
                            running: false,
                        }
                        .to_sse_block(),
                    ))
                    .await;
                return;
            }

            if tx
                .send(Bytes::from(
                    SessionStreamEvent::LiveSnapshot { snapshot }.to_sse_block(),
                ))
                .await
                .is_err()
            {
                return;
            }

            let heartbeat_bytes = Bytes::from(SessionStreamEvent::Heartbeat.to_sse_block());
            let mut ticker = tokio::time::interval(Duration::from_secs(config::KEEPALIVE_SECS));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

            loop {
                tokio::select! {
                    _ = shutdown.cancelled() => {
                        let _ = tx
                            .send(Bytes::from(
                                SessionStreamEvent::Done {
                                    last_seq: cursor,
                                    running: !run.is_finished(),
                                }
                                .to_sse_block(),
                            ))
                            .await;
                        return;
                    }
                    recv = sub.recv() => {
                        match recv {
                            Ok(LiveBroadcast::TurnCommitted { run_id, last_seq }) => {
                                match emit_committed_after(&store, &session_id, &mut cursor, &tx).await {
                                    EmitOutcome::Complete => {}
                                    EmitOutcome::Closed | EmitOutcome::DbError => return,
                                }
                                let final_seq = last_seq.max(cursor);
                                if tx
                                    .send(Bytes::from(
                                        SessionStreamEvent::TurnCommitted {
                                            run_id,
                                            last_seq: final_seq,
                                        }
                                        .to_sse_block(),
                                    ))
                                    .await
                                    .is_err()
                                {
                                    return;
                                }
                                let _ = tx
                                    .send(Bytes::from(
                                        SessionStreamEvent::Done {
                                            last_seq: final_seq,
                                            running: false,
                                        }
                                        .to_sse_block(),
                                    ))
                                    .await;
                                return;
                            }
                            Ok(LiveBroadcast::Delta(bytes)) => {
                                if tx.send(bytes).await.is_err() {
                                    return;
                                }
                            }
                            Err(broadcast::error::RecvError::Lagged(_)) => {
                                match emit_committed_after(&store, &session_id, &mut cursor, &tx).await {
                                    EmitOutcome::Complete => {}
                                    EmitOutcome::Closed | EmitOutcome::DbError => return,
                                }
                                let (fresh, is_finished, committed_seq) = run.current_state();
                                if is_finished {
                                    let _ = emit_committed_after(&store, &session_id, &mut cursor, &tx).await;
                                    let final_seq = committed_seq.unwrap_or(cursor).max(cursor);
                                    let _ = tx
                                        .send(Bytes::from(
                                            SessionStreamEvent::TurnCommitted {
                                                run_id: run.run_id.clone(),
                                                last_seq: final_seq,
                                            }
                                            .to_sse_block(),
                                        ))
                                        .await;
                                    let _ = tx
                                        .send(Bytes::from(
                                            SessionStreamEvent::Done {
                                                last_seq: final_seq,
                                                running: false,
                                            }
                                            .to_sse_block(),
                                        ))
                                        .await;
                                    return;
                                }
                                if tx
                                    .send(Bytes::from(
                                        SessionStreamEvent::LiveSnapshot { snapshot: fresh }
                                            .to_sse_block(),
                                    ))
                                    .await
                                    .is_err()
                                {
                                    return;
                                }
                            }
                            Err(broadcast::error::RecvError::Closed) => break,
                        }
                    }
                    _ = ticker.tick() => {
                        if tx.send(heartbeat_bytes.clone()).await.is_err() {
                            return;
                        }
                    }
                }
            }
            let _ = emit_committed_after(&store, &session_id, &mut cursor, &tx).await;
            let _ = tx
                .send(Bytes::from(
                    SessionStreamEvent::Done {
                        last_seq: cursor,
                        running: false,
                    }
                    .to_sse_block(),
                ))
                .await;
            return;
        }

        let _ = tx
            .send(Bytes::from(
                SessionStreamEvent::Done {
                    last_seq: cursor,
                    running: false,
                }
                .to_sse_block(),
            ))
            .await;
    });
    rx
}
