use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::response::Response;
use axum::{Extension, Json};
use futures::{SinkExt, StreamExt};
use crate::wire::models::TerminalTicketResponse;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use crate::server::backend::{OpenedTerminal, OrchBackend, OrchUser};
use crate::server::error::{OrchdError, OrchdResult};

const TERMINAL_PING_SECS: u64 = 30;
const TERMINAL_IDLE_TIMEOUT_SECS: u64 = 90;
const TERMINAL_WRITE_TIMEOUT_SECS: u64 = 5;

#[derive(Deserialize)]
pub struct TerminalQuery {
    pub workspace: String,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
    pub ticket: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum ClientControlMsg {
    Resize { cols: u16, rows: u16 },
    Close,
}

#[utoipa::path(
    post,
    path = "/terminal/ticket",
    responses((status = 200, body = TerminalTicketResponse))
)]
pub async fn issue_ticket(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
) -> OrchdResult<Json<TerminalTicketResponse>> {
    if backend.is_draining() {
        return Err(OrchdError::unavailable("Server is restarting, please reconnect"));
    }
    let ticket = backend.issue_terminal_ticket(&user).await?;
    Ok(Json(TerminalTicketResponse { ticket }))
}

pub async fn ws_handler(
    State(backend): State<Arc<dyn OrchBackend>>,
    headers: HeaderMap,
    Query(query): Query<TerminalQuery>,
    ws: WebSocketUpgrade,
) -> OrchdResult<Response> {
    if backend.is_draining() {
        return Err(OrchdError::unavailable("Server is restarting, please reconnect"));
    }
    let user = backend
        .redeem_terminal_ticket(query.ticket.as_deref(), &headers)
        .await?;
    let cols = query.cols.unwrap_or(80).clamp(10, 500);
    let rows = query.rows.unwrap_or(24).clamp(4, 200);
    let opened = backend
        .open_terminal(&user, &query.workspace, cols, rows)
        .await?;
    let shutdown = backend.shutdown();
    Ok(ws.on_upgrade(move |socket| bridge(socket, opened, shutdown)))
}

async fn send_ws(
    sender: &mut futures::stream::SplitSink<WebSocket, Message>,
    msg: Message,
) -> bool {
    tokio::time::timeout(
        Duration::from_secs(TERMINAL_WRITE_TIMEOUT_SECS),
        sender.send(msg),
    )
    .await
    .is_ok_and(|res| res.is_ok())
}

async fn send_control(
    sender: &mut futures::stream::SplitSink<WebSocket, Message>,
    val: Value,
) -> bool {
    send_ws(sender, Message::Text(val.to_string().into())).await
}

async fn bridge(socket: WebSocket, mut opened: OpenedTerminal, shutdown: CancellationToken) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let mut ping_interval = tokio::time::interval(Duration::from_secs(TERMINAL_PING_SECS));
    ping_interval.tick().await;
    let idle_timeout = Duration::from_secs(TERMINAL_IDLE_TIMEOUT_SECS);
    let mut last_activity = Instant::now();

    loop {
        tokio::select! {
            biased;
            _ = shutdown.cancelled() => break,
            _ = ping_interval.tick() => {
                if last_activity.elapsed() >= idle_timeout {
                    break;
                }
                if !send_ws(&mut ws_tx, Message::Ping(Vec::new().into())).await {
                    break;
                }
            }
            ws_item = ws_rx.next() => match ws_item {
                Some(Ok(Message::Binary(bytes))) => {
                    last_activity = Instant::now();
                    if !bytes.is_empty() && opened.session.write(bytes.to_vec()).await.is_err() {
                        break;
                    }
                }
                Some(Ok(Message::Text(text))) => {
                    last_activity = Instant::now();
                    match serde_json::from_str::<ClientControlMsg>(&text) {
                        Ok(ClientControlMsg::Resize { cols, rows }) => {
                            let _ = opened.session.resize(cols.clamp(10, 500), rows.clamp(4, 200)).await;
                        }
                        Ok(ClientControlMsg::Close) => break,
                        Err(_) => {}
                    }
                }
                Some(Ok(Message::Pong(_))) => last_activity = Instant::now(),
                Some(Ok(Message::Ping(payload))) => {
                    last_activity = Instant::now();
                    if !send_ws(&mut ws_tx, Message::Pong(payload)).await {
                        break;
                    }
                }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
            },
            pty_chunk = opened.output_rx.recv() => match pty_chunk {
                Some(bytes) => {
                    if !bytes.is_empty() && !send_ws(&mut ws_tx, Message::Binary(bytes)).await {
                        break;
                    }
                }
                None => break,
            }
        }
    }

    let _ = send_control(&mut ws_tx, json!({ "type": "exit" })).await;
    let _ = tokio::time::timeout(Duration::from_secs(TERMINAL_WRITE_TIMEOUT_SECS), ws_tx.close()).await;
    opened.session.kill();
}
