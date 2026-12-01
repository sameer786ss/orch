use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use dashmap::DashMap;
use orch_protocol::events::UserEvent;
use tokio::sync::broadcast;

const USER_EVENT_CAPACITY: usize = 128;

#[derive(Clone)]
pub struct UserEventHub {
    channels: Arc<DashMap<String, broadcast::Sender<UserEvent>>>,
    seq: Arc<AtomicU64>,
}

impl Default for UserEventHub {
    fn default() -> Self {
        Self::new()
    }
}

impl UserEventHub {
    pub fn new() -> Self {
        Self {
            channels: Arc::new(DashMap::new()),
            seq: Arc::new(AtomicU64::new(1)),
        }
    }

    pub fn next_seq(&self) -> u64 {
        self.seq.fetch_add(1, Ordering::Relaxed)
    }

    pub fn subscribe(&self, user_id: &str) -> broadcast::Receiver<UserEvent> {
        self.channels
            .entry(user_id.to_string())
            .or_insert_with(|| broadcast::channel(USER_EVENT_CAPACITY).0)
            .subscribe()
    }

    pub fn cleanup_if_empty(&self, user_id: &str) {
        self.channels
            .remove_if(user_id, |_, tx| tx.receiver_count() == 0);
    }

    pub fn emit(&self, user_id: &str, event: UserEvent) {
        if let Some(sender) = self.channels.get(user_id) {
            let _ = sender.send(event);
            if sender.receiver_count() == 0 {
                drop(sender);
                self.cleanup_if_empty(user_id);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn emit_session_changed(
        &self,
        user_id: &str,
        session_id: String,
        workspace: String,
        running: bool,
        title: Option<String>,
        last_seq: i64,
        updated_at: i64,
    ) {
        self.emit(
            user_id,
            UserEvent::SessionChanged {
                seq: self.next_seq(),
                session_id,
                workspace,
                running,
                title,
                last_seq,
                updated_at,
            },
        );
    }

    pub fn emit_session_deleted(&self, user_id: &str, session_id: String, workspace: String) {
        self.emit(
            user_id,
            UserEvent::SessionDeleted {
                seq: self.next_seq(),
                session_id,
                workspace,
            },
        );
    }

    pub fn emit_projects_changed(&self, user_id: &str) {
        self.emit(user_id, UserEvent::ProjectsChanged { seq: self.next_seq() });
    }

    pub fn emit_budget_changed(&self, user_id: &str) {
        self.emit(user_id, UserEvent::BudgetChanged { seq: self.next_seq() });
    }
}
