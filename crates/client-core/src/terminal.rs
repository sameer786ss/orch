use std::sync::Arc;
use std::time::Duration;

use dashmap::DashMap;
use futures::{SinkExt, StreamExt};
use orch_protocol::models::TerminalTicketResponse;
use serde_json::json;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use url::Url;

use crate::error::{ClientError, ClientResult};

enum TerminalCommand {
    Input(Vec<u8>),
    Resize(u16, u16),
    Close,
}

#[derive(Clone, Default)]
pub struct TerminalManager {
    sessions: Arc<DashMap<String, mpsc::Sender<TerminalCommand>>>,
}

impl TerminalManager {
    pub fn new() -> Self {
        Self::default()
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn open<FOpen, FData, FExit, FErr>(
        &self,
        http: &reqwest::Client,
        gateway_base_url: &str,
        token: &str,
        id: String,
        workspace: &str,
        cols: u16,
        rows: u16,
        on_open: FOpen,
        on_data: FData,
        on_exit: FExit,
        on_error: FErr,
    ) -> ClientResult<()>
    where
        FOpen: Fn() + Send + Sync + 'static,
        FData: Fn(Vec<u8>) + Send + Sync + 'static,
        FExit: Fn() + Send + Sync + 'static,
        FErr: Fn(String) + Send + Sync + 'static,
    {
        self.close(&id);
        let base = gateway_base_url.trim_end_matches('/');
        let ticket_resp = http
            .post(format!("{base}/cloud/terminal/ticket"))
            .bearer_auth(token)
            .send()
            .await
            .map_err(ClientError::request)?;
        if !ticket_resp.status().is_success() {
            let status = ticket_resp.status().as_u16();
            let body = ticket_resp.text().await.unwrap_or_default();
            return Err(ClientError::http(status, None, body));
        }
        let ticket = ticket_resp
            .json::<TerminalTicketResponse>()
            .await
            .map_err(ClientError::network)?
            .ticket;
        let ws_base = if let Some(rest) = base.strip_prefix("https://") {
            format!("wss://{rest}")
        } else if let Some(rest) = base.strip_prefix("http://") {
            format!("ws://{rest}")
        } else {
            return Err(ClientError::other("Invalid gateway URL"));
        };
        let mut ws_url = Url::parse(&format!("{ws_base}/cloud/terminal"))
            .map_err(ClientError::network)?;
        ws_url
            .query_pairs_mut()
            .append_pair("workspace", workspace)
            .append_pair("cols", &cols.to_string())
            .append_pair("rows", &rows.to_string())
            .append_pair("ticket", &ticket);

        let (ws_stream, _) = tokio_tungstenite::connect_async(ws_url.as_str())
            .await
            .map_err(|e| ClientError::network(format!("terminal websocket failed: {e}")))?;

        let (tx, mut rx) = mpsc::channel::<TerminalCommand>(256);
        self.sessions.insert(id.clone(), tx);
        on_open();

        let sessions = self.sessions.clone();
        tokio::spawn(async move {
            let (mut write, mut read) = ws_stream.split();
            let mut ping = tokio::time::interval(Duration::from_secs(25));
            ping.tick().await;
            let mut exited_notified = false;

            loop {
                tokio::select! {
                    biased;
                    cmd = rx.recv() => match cmd {
                        Some(TerminalCommand::Input(bytes)) => {
                            if write.send(Message::Binary(bytes.into())).await.is_err() {
                                break;
                            }
                        }
                        Some(TerminalCommand::Resize(c, r)) => {
                            let msg = json!({ "type": "resize", "cols": c, "rows": r }).to_string();
                            if write.send(Message::Text(msg.into())).await.is_err() {
                                break;
                            }
                        }
                        Some(TerminalCommand::Close) | None => {
                            let msg = json!({ "type": "close" }).to_string();
                            let _ = write.send(Message::Text(msg.into())).await;
                            let _ = write.close().await;
                            break;
                        }
                    },
                    _ = ping.tick() => {
                        if write.send(Message::Ping(Vec::new().into())).await.is_err() {
                            break;
                        }
                    }
                    msg = read.next() => match msg {
                        None => break,
                        Some(Err(err)) => {
                            on_error(err.to_string());
                            break;
                        }
                        Some(Ok(Message::Binary(bytes))) => {
                            if !bytes.is_empty() {
                                on_data(bytes.to_vec());
                            }
                        }
                        Some(Ok(Message::Text(text))) => {
                            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                                match val.get("type").and_then(|t| t.as_str()) {
                                    Some("exit") => {
                                        exited_notified = true;
                                        on_exit();
                                        break;
                                    }
                                    Some("error") => {
                                        let m = val
                                            .get("message")
                                            .and_then(|s| s.as_str())
                                            .unwrap_or("Terminal error.")
                                            .to_string();
                                        on_error(m);
                                    }
                                    _ => {}
                                }
                            }
                        }
                        Some(Ok(Message::Ping(payload))) => {
                            let _ = write.send(Message::Pong(payload)).await;
                        }
                        Some(Ok(Message::Close(_))) => break,
                        Some(Ok(_)) => {}
                    }
                }
            }

            sessions.remove(&id);
            if !exited_notified {
                on_exit();
            }
        });
        Ok(())
    }

    pub fn write(&self, id: &str, data: Vec<u8>) -> ClientResult<()> {
        if let Some(tx) = self.sessions.get(id) {
            let _ = tx.try_send(TerminalCommand::Input(data));
        }
        Ok(())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> ClientResult<()> {
        if let Some(tx) = self.sessions.get(id) {
            let _ = tx.try_send(TerminalCommand::Resize(cols, rows));
        }
        Ok(())
    }

    pub fn close(&self, id: &str) {
        if let Some((_, tx)) = self.sessions.remove(id) {
            let _ = tx.try_send(TerminalCommand::Close);
        }
    }
}
