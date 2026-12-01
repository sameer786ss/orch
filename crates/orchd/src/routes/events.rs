use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::response::Response;
use axum::Extension;
use futures::StreamExt;
use orch_engine::config as hconfig;
use orch_protocol::events::UserEvent;
use tokio::sync::mpsc;
use tokio_stream::wrappers::BroadcastStream;

use crate::backend::{OrchBackend, OrchUser};
use crate::error::{OrchdError, OrchdResult};
use crate::sse::sse_response;

pub async fn stream_user_events(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
) -> OrchdResult<Response> {
    if backend.is_draining() {
        return Err(OrchdError::unavailable("Server is restarting, please reconnect"));
    }
    let hub = backend.user_events().clone();
    let rx = hub.subscribe(&user.id);
    let (tx, out_rx) = mpsc::channel(hconfig::SUBSCRIBER_CHANNEL_CAPACITY);
    let shutdown = backend.shutdown();
    let uid = user.id;

    tokio::spawn(async move {
        let mut events = BroadcastStream::new(rx);
        let mut ticker = tokio::time::interval(Duration::from_secs(hconfig::STREAM_KEEPALIVE_SECS));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let heartbeat = UserEvent::Heartbeat.to_sse_block();
        if tx.send(heartbeat.clone()).await.is_err() {
            return;
        }
        loop {
            tokio::select! {
                _ = shutdown.cancelled() => break,
                item = events.next() => match item {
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
                },
                _ = ticker.tick() => {
                    if tx.send(heartbeat.clone()).await.is_err() {
                        break;
                    }
                }
            }
        }
        drop(events);
        hub.cleanup_if_empty(&uid);
    });

    Ok(sse_response(out_rx))
}
