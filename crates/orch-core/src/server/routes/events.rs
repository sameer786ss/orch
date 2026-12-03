use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::http::header::HeaderName;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::IntoResponse;
use axum::Extension;
use futures::StreamExt;
use crate::config as hconfig;
use crate::wire::events::UserEvent;
use tokio::sync::mpsc;
use tokio_stream::wrappers::{BroadcastStream, ReceiverStream};

use crate::server::backend::{OrchBackend, OrchUser};
use crate::server::error::{OrchdError, OrchdResult};

#[utoipa::path(
    get,
    path = "/events",
    responses((status = 200, description = "User-scoped SSE event stream", content_type = "text/event-stream"))
)]
pub async fn stream_user_events(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
) -> OrchdResult<impl IntoResponse> {
    if backend.is_draining() {
        return Err(OrchdError::unavailable("Server is restarting, please reconnect"));
    }
    let hub = backend.user_events().clone();
    let rx = hub.subscribe(&user.id);
    let (tx, out_rx) = mpsc::channel::<UserEvent>(hconfig::SUBSCRIBER_CHANNEL_CAPACITY);
    let shutdown = backend.shutdown();
    let uid = user.id;

    tokio::spawn(async move {
        let mut events = BroadcastStream::new(rx);
        loop {
            tokio::select! {
                _ = shutdown.cancelled() => break,
                _ = tx.closed() => break,
                item = events.next() => match item {
                    Some(Ok(event)) => {
                        if tx.send(event).await.is_err() {
                            break;
                        }
                    }
                    Some(Err(_)) => {
                        let resync = UserEvent::ResyncRequired {
                            seq: hub.next_seq(),
                            reason: "lagged".to_string(),
                        };
                        if tx.send(resync).await.is_err() {
                            break;
                        }
                    }
                    None => break,
                },
            }
        }
        drop(events);
        hub.cleanup_if_empty(&uid);
    });

    let stream = ReceiverStream::new(out_rx).map(|ev| {
        let mut builder = Event::default().event(ev.event_name());
        if let Some(seq) = ev.seq() {
            builder = builder.id(seq.to_string());
        }
        let event = builder
            .json_data(&ev)
            .unwrap_or_else(|_| Event::default().event("heartbeat").data(r#"{"type":"heartbeat"}"#));
        Ok::<_, Infallible>(event)
    });

    let sse = Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(hconfig::STREAM_KEEPALIVE_SECS))
            .text("heartbeat"),
    );
    Ok(([(HeaderName::from_static("x-accel-buffering"), "no")], sse))
}
