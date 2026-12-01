use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::http::HeaderMap;
use axum::response::Response;
use axum::{Extension, Json};
use futures::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use crate::cloud::e2b::{
    parse_process_event, ConnectFrame, ConnectFrameDecoder, EnvdProcessEvent, SandboxLease,
};
use crate::cloud::workspace;
use crate::shared::auth::{self, VerifiedUser};
use crate::shared::config;
use crate::shared::crypto;
use crate::shared::error::{ApiError, ApiResult};
use crate::shared::extract::ApiQuery;
use crate::state::ServerState;

#[derive(Deserialize)]
pub struct TerminalQuery {
    pub workspace: String,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
    pub ticket: Option<String>,
}

#[derive(Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct TerminalTicketResponse {
    pub ticket: String,
}

#[utoipa::path(
    post,
    path = "/cloud/terminal/ticket",
    responses((status = 200, body = TerminalTicketResponse))
)]
pub async fn issue_ticket(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
) -> ApiResult<Json<TerminalTicketResponse>> {
    if state.is_draining() {
        return Err(ApiError::unavailable("Server is restarting, please reconnect"));
    }
    let ticket = crypto::random_token_url_safe(24).map_err(ApiError::internal)?;
    state
        .terminal_tickets
        .insert(ticket.clone(), user.id)
        .await;
    Ok(Json(TerminalTicketResponse { ticket }))
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum ClientControlMsg {
    Resize { cols: u16, rows: u16 },
    Close,
}

#[utoipa::path(
    get,
    path = "/cloud/terminal",
    params(
        ("workspace" = String, Query, description = "Workspace URI"),
        ("cols" = Option<u16>, Query, description = "Initial terminal columns"),
        ("rows" = Option<u16>, Query, description = "Initial terminal rows"),
        ("ticket" = Option<String>, Query, description = "Single-use WebSocket auth ticket")
    ),
    responses((status = 101, description = "Binary WebSocket PTY stream (binary frames for I/O, JSON text frames for control)"))
)]
pub async fn ws_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ApiQuery(query): ApiQuery<TerminalQuery>,
    ws: WebSocketUpgrade,
) -> ApiResult<Response> {
    if state.is_draining() {
        return Err(ApiError::unavailable("Server is restarting, please reconnect"));
    }
    let user_id = match query.ticket.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        Some(ticket) => state
            .terminal_tickets
            .remove(ticket)
            .await
            .ok_or_else(ApiError::unauthorized)?,
        None => auth::verify_headers(&state, &headers).await?.id,
    };
    let cloud_ws = workspace::normalize(&query.workspace)?;
    let lease = Arc::new(state.sandbox_manager.acquire(&user_id, &cloud_ws).await?);
    let cols = query.cols.unwrap_or(80).clamp(10, 500);
    let rows = query.rows.unwrap_or(24).clamp(4, 200);
    let repo_dir = cloud_ws.repo_dir;
    let shutdown = state.shutdown.clone();

    Ok(ws.on_upgrade(move |socket| bridge(socket, lease, repo_dir, cols, rows, shutdown)))
}

async fn send_control(
    sender: &mut futures::stream::SplitSink<WebSocket, Message>,
    val: Value,
) -> bool {
    sender.send(Message::Text(val.to_string().into())).await.is_ok()
}

async fn bridge(
    socket: WebSocket,
    lease: Arc<SandboxLease>,
    repo_dir: String,
    cols: u16,
    rows: u16,
    shutdown: CancellationToken,
) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let mut envs = HashMap::new();
    envs.insert("TERM".to_string(), "xterm-256color".to_string());
    envs.insert("COLORTERM".to_string(), "truecolor".to_string());
    envs.insert("TERM_PROGRAM".to_string(), "Orch".to_string());

    let resp = match lease
        .manager
        .start_process_stream(
            &lease.conn,
            "/bin/bash",
            &["-l"],
            Some(&repo_dir),
            Some(envs),
            Some((cols, rows)),
            true,
        )
        .await
    {
        Ok(resp) => resp,
        Err(err) => {
            tracing::warn!(error = %err.message(), "failed to start E2B terminal PTY");
            let _ = send_control(&mut ws_tx, json!({ "type": "exit" })).await;
            let _ = ws_tx.close().await;
            return;
        }
    };
    let mut pty_stream = resp.bytes_stream();
    let mut decoder = ConnectFrameDecoder::default();
    let mut pid: Option<u64> = None;
    let mut pending_inputs: Vec<Vec<u8>> = Vec::new();
    let mut pending_resize: Option<(u16, u16)> = None;
    let mut exit_code: Option<i32> = None;
    let mut exited = false;

    let mut ping_interval = tokio::time::interval(Duration::from_secs(config::TERMINAL_PING_SECS));
    ping_interval.tick().await;
    let idle_timeout = Duration::from_secs(config::TERMINAL_IDLE_TIMEOUT_SECS);
    let mut last_client_activity = Instant::now();

    loop {
        tokio::select! {
            biased;
            _ = shutdown.cancelled() => {
                break;
            }
            _ = ping_interval.tick() => {
                if last_client_activity.elapsed() >= idle_timeout {
                    tracing::debug!("closing idle terminal websocket");
                    break;
                }
                if ws_tx.send(Message::Ping(Vec::new().into())).await.is_err() {
                    break;
                }
            }
            ws_item = ws_rx.next() => {
                match ws_item {
                    Some(Ok(Message::Binary(bytes))) => {
                        last_client_activity = Instant::now();
                        if bytes.is_empty() {
                            continue;
                        }
                        if let Some(p) = pid {
                            if lease.manager.send_input_pty(&lease.conn, p, &bytes).await.is_err() {
                                break;
                            }
                        } else if pending_inputs.len() < 64 {
                            pending_inputs.push(bytes.to_vec());
                        }
                    }
                    Some(Ok(Message::Text(text))) => {
                        last_client_activity = Instant::now();
                        match serde_json::from_str::<ClientControlMsg>(&text) {
                            Ok(ClientControlMsg::Resize { cols, rows }) => {
                                let c = cols.clamp(10, 500);
                                let r = rows.clamp(4, 200);
                                if let Some(p) = pid {
                                    let _ = lease.manager.update_pty(&lease.conn, p, c, r).await;
                                } else {
                                    pending_resize = Some((c, r));
                                }
                            }
                            Ok(ClientControlMsg::Close) => break,
                            Err(_) => {}
                        }
                    }
                    Some(Ok(Message::Pong(_))) => {
                        last_client_activity = Instant::now();
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        last_client_activity = Instant::now();
                        if ws_tx.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                }
            }
            pty_item = pty_stream.next() => {
                match pty_item {
                    None => break,
                    Some(Err(err)) => {
                        tracing::warn!(error = %err, "E2B terminal stream ended with error");
                        break;
                    }
                    Some(Ok(chunk)) => {
                        decoder.push(&chunk);
                        loop {
                            match decoder.next_frame() {
                                Ok(None) => break,
                                Ok(Some(ConnectFrame::EndStream(_))) => {
                                    exited = true;
                                    break;
                                }
                                Ok(Some(ConnectFrame::Message(val))) => {
                                    if let Some(process_event) = parse_process_event(&val) {
                                        match process_event {
                                            EnvdProcessEvent::Start { pid: process_pid } => {
                                                pid = Some(process_pid);
                                                if let Some((c, r)) = pending_resize.take() {
                                                    let _ = lease.manager.update_pty(&lease.conn, process_pid, c, r).await;
                                                }
                                                for bytes in pending_inputs.drain(..) {
                                                    let _ = lease.manager.send_input_pty(&lease.conn, process_pid, &bytes).await;
                                                }
                                            }
                                            EnvdProcessEvent::Data { stdout, stderr, pty } => {
                                                for bytes in [pty, stdout, stderr].into_iter().flatten() {
                                                    if !bytes.is_empty()
                                                        && ws_tx.send(Message::Binary(bytes.into())).await.is_err()
                                                    {
                                                        exited = true;
                                                        break;
                                                    }
                                                }
                                            }
                                            EnvdProcessEvent::End { exit_code: code } => {
                                                exit_code = Some(code);
                                                exited = true;
                                            }
                                        }
                                    }
                                }
                                Err(_) => {
                                    exited = true;
                                    break;
                                }
                            }
                            if exited {
                                break;
                            }
                        }
                        if exited {
                            break;
                        }
                    }
                }
            }
        }
    }

    let _ = send_control(
        &mut ws_tx,
        json!({ "type": "exit", "exitCode": exit_code }),
    )
    .await;
    let _ = ws_tx.close().await;

    if let Some(p) = pid {
        let _ = lease
            .manager
            .send_signal(&lease.conn, p, "SIGNAL_SIGKILL")
            .await;
    }
    drop(lease);
}
