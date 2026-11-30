use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::response::Response;
use axum::Extension;
use dashmap::DashMap;
use futures::StreamExt;
use orch_protocol::events::UserEvent;
use tokio::sync::{broadcast, mpsc};
use tokio_stream::wrappers::BroadcastStream;

use crate::shared::auth::VerifiedUser;
use crate::shared::config;
use crate::shared::error::{ApiError, ApiResult};
use crate::shared::sse::sse_response;
use crate::state::ServerState;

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

    pub fn emit(&self, user_id: &str, event: UserEvent) {
        if let Some(sender) = self.channels.get(user_id) {
            let _ = sender.send(event);
            if sender.receiver_count() == 0 {
                drop(sender);
                self.channels
                    .remove_if(user_id, |_, tx| tx.receiver_count() == 0);
            }
        }
    }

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
        self.emit(
            user_id,
            UserEvent::ProjectsChanged {
                seq: self.next_seq(),
            },
        );
    }

    pub fn emit_github_changed(&self, user_id: &str) {
        self.emit(
            user_id,
            UserEvent::GithubChanged {
                seq: self.next_seq(),
            },
        );
    }

    pub fn emit_budget_changed(&self, user_id: &str) {
        self.emit(
            user_id,
            UserEvent::BudgetChanged {
                seq: self.next_seq(),
            },
        );
    }
}

#[utoipa::path(
    get,
    path = "/cloud/events",
    responses((status = 200, description = "SSE stream of UserEvent", content_type = "text/event-stream"))
)]
pub async fn stream_user_events(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
) -> ApiResult<Response> {
    if state.is_draining() {
        return Err(ApiError::unavailable("Server is restarting, please reconnect"));
    }
    let rx = state.user_events.subscribe(&user.id);
    let (tx, out_rx) = mpsc::channel(config::SUBSCRIBER_CHANNEL_CAPACITY);
    let hub = state.user_events.clone();
    let shutdown = state.shutdown.clone();
    let uid = user.id;
    tokio::spawn(async move {
        let mut events = BroadcastStream::new(rx);
        let mut ticker = tokio::time::interval(Duration::from_secs(config::KEEPALIVE_SECS));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let heartbeat_block = UserEvent::Heartbeat.to_sse_block();
        if tx.send(heartbeat_block.clone()).await.is_err() {
            return;
        }
        loop {
            tokio::select! {
                _ = shutdown.cancelled() => break,
                item = events.next() => {
                    match item {
                        Some(Ok(event)) => {
                            if tx.send(event.to_sse_block()).await.is_err() {
                                break;
                            }
                        }
                        Some(Err(_)) => {
                            let resync = UserEvent::ResyncRequired {
                                seq: hub.next_seq(),
                                reason: "lagged".to_string(),
                            };
                            if tx.send(resync.to_sse_block()).await.is_err() {
                                break;
                            }
                        }
                        None => break,
                    }
                }
                _ = ticker.tick() => {
                    if tx.send(heartbeat_block.clone()).await.is_err() {
                        break;
                    }
                }
            }
        }
        drop(events);
        hub.channels.remove_if(&uid, |_, s| s.receiver_count() == 0);
    });
    Ok(sse_response(out_rx))
}
