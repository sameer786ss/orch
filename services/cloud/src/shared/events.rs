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
use crate::shared::sse::{sse_response, KEEP_ALIVE_BLOCK};
use crate::state::ServerState;

const USER_EVENT_CAPACITY: usize = 128;

#[derive(Clone, Default)]
pub struct UserEventHub {
    channels: Arc<DashMap<String, broadcast::Sender<UserEvent>>>,
}

impl UserEventHub {
    pub fn new() -> Self {
        Self::default()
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
}

#[utoipa::path(
    get,
    path = "/cloud/events",
    responses((status = 200, description = "SSE stream of UserEvent", content_type = "text/event-stream"))
)]
pub async fn stream_user_events(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
) -> Response {
    let rx = state.user_events.subscribe(&user.id);
    let (tx, out_rx) = mpsc::channel(config::SUBSCRIBER_CHANNEL_CAPACITY);
    let hub = state.user_events.clone();
    let uid = user.id;
    tokio::spawn(async move {
        let mut events = BroadcastStream::new(rx);
        let mut ticker = tokio::time::interval(Duration::from_secs(config::KEEPALIVE_SECS));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        if tx.send(KEEP_ALIVE_BLOCK.to_string()).await.is_err() {
            return;
        }
        loop {
            tokio::select! {
                item = events.next() => {
                    match item {
                        Some(Ok(event)) => {
                            if tx.send(event.to_sse_block()).await.is_err() {
                                break;
                            }
                        }
                        Some(Err(_)) => {
                            let _ = tx.send(UserEvent::ProjectsChanged.to_sse_block()).await;
                        }
                        None => break,
                    }
                }
                _ = ticker.tick() => {
                    if tx.send(KEEP_ALIVE_BLOCK.to_string()).await.is_err() {
                        break;
                    }
                }
            }
        }
        drop(events);
        hub.channels.remove_if(&uid, |_, s| s.receiver_count() == 0);
    });
    sse_response(out_rx)
}
