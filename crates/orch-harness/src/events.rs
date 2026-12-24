use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use dashmap::DashMap;
use orch_protocol::{UserEventDto, UserEventPayload};
use tokio::sync::broadcast;

const MAX_HISTORY_EVENTS: usize = 10_000;
const MAX_HISTORY_BYTES: usize = 8 * 1024 * 1024;
const MAX_TRACKED_USERS: usize = 10_000;
const IDLE_USER_TTL: Duration = Duration::from_secs(60 * 60);
const BROADCAST_CAPACITY: usize = 1024;

/// An event serialized once and shared by the replay buffer and every subscriber.
#[derive(Debug)]
pub struct SerializedEvent {
    pub seq: u64,
    pub name: &'static str,
    pub json: String,
}

#[derive(Debug)]
struct UserStream {
    seq: u64,
    last_active: Instant,
    history: VecDeque<Arc<SerializedEvent>>,
    history_bytes: usize,
    tx: broadcast::Sender<Arc<SerializedEvent>>,
}

#[derive(Debug)]
pub struct UserSubscription {
    /// Events after the client's `Last-Event-ID`, oldest first.
    pub replay: Vec<Arc<SerializedEvent>>,
    /// The client is too far behind (or ahead, after a restart) and must refetch state.
    pub resync_required: bool,
    pub rx: broadcast::Receiver<Arc<SerializedEvent>>,
}

fn lock(stream: &Mutex<UserStream>) -> MutexGuard<'_, UserStream> {
    stream.lock().unwrap_or_else(PoisonError::into_inner)
}

fn serialize(seq: u64, payload: UserEventPayload) -> Option<SerializedEvent> {
    let name = payload.event_name();
    match serde_json::to_string(&UserEventDto { seq, payload }) {
        Ok(json) => Some(SerializedEvent { seq, name, json }),
        Err(err) => {
            tracing::error!(error = %err, event = name, "failed to serialize user event");
            None
        }
    }
}

/// Per-user monotonic event bus with a bounded replay buffer and atomic subscribe+replay.
#[derive(Debug)]
pub struct UserEventHub {
    /// Wall-clock derived start so sequence numbers keep increasing across restarts.
    seq_base: u64,
    users: DashMap<String, Arc<Mutex<UserStream>>>,
}

impl Default for UserEventHub {
    fn default() -> Self {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
            .unwrap_or(0);
        Self {
            seq_base: now_ms.saturating_sub(1_700_000_000_000).saturating_mul(100).max(1),
            users: DashMap::new(),
        }
    }
}

impl UserEventHub {
    fn stream(&self, user_id: &str) -> Arc<Mutex<UserStream>> {
        if let Some(existing) = self.users.get(user_id) {
            return Arc::clone(existing.value());
        }
        self.prune_idle_users();
        let entry = self.users.entry(user_id.to_string()).or_insert_with(|| {
            let (tx, _) = broadcast::channel(BROADCAST_CAPACITY);
            Arc::new(Mutex::new(UserStream {
                seq: self.seq_base,
                last_active: Instant::now(),
                history: VecDeque::new(),
                history_bytes: 0,
                tx,
            }))
        });
        Arc::clone(entry.value())
    }

    fn prune_idle_users(&self) {
        if self.users.len() < MAX_TRACKED_USERS {
            return;
        }
        let cutoff = Instant::now().checked_sub(IDLE_USER_TTL);
        self.users.retain(|_, state| {
            let s = lock(state);
            s.tx.receiver_count() > 0 || cutoff.is_some_and(|c| s.last_active >= c)
        });
    }

    #[must_use]
    pub fn current_seq(&self, user_id: &str) -> u64 {
        lock(&self.stream(user_id)).seq
    }

    /// Subscribes to live events and computes what the client missed, under one lock.
    #[must_use]
    pub fn subscribe(&self, user_id: &str, last_seq: Option<u64>) -> UserSubscription {
        let stream = self.stream(user_id);
        let mut s = lock(&stream);
        s.last_active = Instant::now();
        let rx = s.tx.subscribe();
        let (replay, resync_required) = match last_seq {
            None => (Vec::new(), false),
            Some(last) if last == s.seq => (Vec::new(), false),
            Some(last) if last > s.seq => (Vec::new(), true),
            Some(last) => match s.history.front() {
                Some(oldest) if last + 1 >= oldest.seq => (
                    s.history
                        .iter()
                        .filter(|ev| ev.seq > last)
                        .cloned()
                        .collect(),
                    false,
                ),
                _ => (Vec::new(), true),
            },
        };
        UserSubscription {
            replay,
            resync_required,
            rx,
        }
    }

    /// Publishes an event, assigning the next sequence number. Returns that number.
    pub fn publish(&self, user_id: &str, payload: UserEventPayload) -> u64 {
        let stream = self.stream(user_id);
        let mut s = lock(&stream);
        s.last_active = Instant::now();
        let ephemeral = payload.is_ephemeral();
        let seq = if ephemeral { s.seq } else { s.seq + 1 };
        let Some(event) = serialize(seq, payload) else {
            return s.seq;
        };
        let event = Arc::new(event);
        if !ephemeral {
            s.seq = seq;
            s.history_bytes += event.json.len();
            s.history.push_back(Arc::clone(&event));
            while s.history.len() > MAX_HISTORY_EVENTS || s.history_bytes > MAX_HISTORY_BYTES {
                let Some(dropped) = s.history.pop_front() else {
                    break;
                };
                s.history_bytes -= dropped.json.len();
            }
        }
        let _ = s.tx.send(event);
        seq
    }

    /// Builds a connection-level event (heartbeat, resync) at the user's current sequence.
    #[must_use]
    pub fn connection_event(&self, user_id: &str, payload: UserEventPayload) -> Option<Arc<SerializedEvent>> {
        serialize(self.current_seq(user_id), payload).map(Arc::new)
    }
}
