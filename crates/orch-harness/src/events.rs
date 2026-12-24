use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use dashmap::DashMap;
use orch_protocol::UserEventDto;
use tokio::sync::broadcast;

const MAX_BUFFER_PER_USER: usize = 1000;
const MAX_TRACKED_USERS: usize = 10_000;
const IDLE_USER_TTL: Duration = Duration::from_secs(60 * 60);
const BROADCAST_CAPACITY: usize = 1024;

#[derive(Debug)]
struct UserBufferState {
    seq: u64,
    last_active: Instant,
    history: VecDeque<UserEventDto>,
    tx: broadcast::Sender<Arc<UserEventDto>>,
}

#[derive(Debug)]
pub struct ReplayOutcome {
    pub events: Vec<UserEventDto>,
    pub resync_required: bool,
    pub current_seq: u64,
}

#[derive(Debug)]
pub struct UserSubscription {
    pub replay: ReplayOutcome,
    pub rx: broadcast::Receiver<Arc<UserEventDto>>,
}

/// Per-user monotonic event bus with bounded ring buffer and atomic subscribe+replay.
#[derive(Debug)]
pub struct UserEventHub {
    initial_seq_base: u64,
    users: DashMap<String, Arc<Mutex<UserBufferState>>>,
}

impl Default for UserEventHub {
    fn default() -> Self {
        Self::new()
    }
}

impl UserEventHub {
    #[must_use]
    pub fn new() -> Self {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| u64::try_from(d.as_millis()).unwrap_or(1))
            .unwrap_or(1);
        let initial_seq_base = now_ms.saturating_sub(1_700_000_000_000).saturating_mul(100).max(1);
        Self {
            initial_seq_base,
            users: DashMap::new(),
        }
    }

    fn get_or_create_state(&self, user_id: &str) -> Arc<Mutex<UserBufferState>> {
        if let Some(existing) = self.users.get(user_id) {
            return Arc::clone(existing.value());
        }
        self.prune_idle_users();
        let entry = self
            .users
            .entry(user_id.to_string())
            .or_insert_with(|| {
                let (tx, _) = broadcast::channel(BROADCAST_CAPACITY);
                Arc::new(Mutex::new(UserBufferState {
                    seq: self.initial_seq_base,
                    last_active: Instant::now(),
                    history: VecDeque::with_capacity(MAX_BUFFER_PER_USER),
                    tx,
                }))
            });
        Arc::clone(entry.value())
    }

    fn prune_idle_users(&self) {
        if self.users.len() < MAX_TRACKED_USERS {
            return;
        }
        let now = Instant::now();
        let cutoff = now.checked_sub(IDLE_USER_TTL);
        if let Some(cutoff) = cutoff {
            self.users.retain(|_, state| {
                let Ok(guard) = state.lock() else {
                    return false;
                };
                guard.tx.receiver_count() > 0 || guard.last_active >= cutoff
            });
        }
        if self.users.len() >= MAX_TRACKED_USERS {
            let mut candidates = Vec::new();
            for item in &self.users {
                if let Ok(guard) = item.value().lock()
                    && guard.tx.receiver_count() == 0
                {
                    candidates.push(item.key().clone());
                }
            }
            for key in candidates {
                if self.users.len() < MAX_TRACKED_USERS {
                    break;
                }
                self.users.remove(&key);
            }
        }
    }

    #[must_use]
    pub fn current_seq(&self, user_id: &str) -> u64 {
        self.users
            .get(user_id)
            .and_then(|s| s.lock().ok().map(|g| g.seq))
            .unwrap_or(0)
    }

    /// Atomically computes missed events since `last_seq` and subscribes to live broadcast under the same lock.
    #[must_use]
    pub fn subscribe_with_replay(&self, user_id: &str, last_seq: u64) -> UserSubscription {
        let state_arc = self.get_or_create_state(user_id);
        let mut guard = state_arc
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.last_active = Instant::now();
        let current_seq = guard.seq;
        let rx = guard.tx.subscribe();

        let (events, resync_required) = if last_seq == 0 {
            (Vec::new(), false)
        } else if last_seq > current_seq {
            (Vec::new(), true)
        } else if last_seq == current_seq {
            (Vec::new(), false)
        } else if let Some(oldest) = guard.history.front() {
            if last_seq < oldest.seq().saturating_sub(1) {
                (Vec::new(), true)
            } else {
                let missed = guard
                    .history
                    .iter()
                    .filter(|ev| ev.seq() > last_seq)
                    .cloned()
                    .collect();
                (missed, false)
            }
        } else {
            (Vec::new(), true)
        };

        UserSubscription {
            replay: ReplayOutcome {
                events,
                resync_required,
                current_seq,
            },
            rx,
        }
    }

    pub fn publish_user(&self, user_id: &str, make_event: impl FnOnce(u64) -> UserEventDto) -> UserEventDto {
        let state_arc = self.get_or_create_state(user_id);
        let mut guard = state_arc
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.last_active = Instant::now();

        let next_seq_candidate = guard.seq + 1;
        let built = make_event(next_seq_candidate);
        let is_ephemeral = matches!(
            built,
            UserEventDto::Heartbeat { .. } | UserEventDto::ResyncRequired { .. }
        );

        let final_event = if is_ephemeral {
            match built {
                UserEventDto::Heartbeat { .. } => UserEventDto::Heartbeat { seq: guard.seq },
                UserEventDto::ResyncRequired { .. } => {
                    UserEventDto::ResyncRequired { seq: guard.seq }
                }
                other => other,
            }
        } else {
            guard.seq = next_seq_candidate;
            if guard.history.len() >= MAX_BUFFER_PER_USER {
                guard.history.pop_front();
            }
            guard.history.push_back(built.clone());
            built
        };

        let arc_ev = Arc::new(final_event.clone());
        let _ = guard.tx.send(arc_ev);
        final_event
    }
}
