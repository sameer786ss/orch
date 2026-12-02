use std::sync::Arc;

use futures::{SinkExt, StreamExt};
use orch_protocol::events::DictationEvent;
use orch_protocol::models::TranscribeTicketResponse;
use parking_lot::Mutex;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use url::Url;

use crate::error::{ClientError, ClientResult};

enum DictationCmd {
    Pcm(Vec<u8>),
    Stop,
    Cancel,
}

#[derive(Default)]
pub struct DictationManager {
    active: Arc<Mutex<Option<mpsc::Sender<DictationCmd>>>>,
}

impl DictationManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn start<F>(
        &self,
        http: &reqwest::Client,
        gateway_base_url: &str,
        token: &str,
        lang: &str,
        on_event: F,
    ) -> ClientResult<()>
    where
        F: Fn(DictationEvent) + Send + Sync + 'static,
    {
        self.cancel();
        let base = gateway_base_url.trim_end_matches('/');
        let ticket_resp = http
            .post(format!("{base}/transcribe/ticket"))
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
            .json::<TranscribeTicketResponse>()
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
        let mut ws_url = Url::parse(&format!("{ws_base}/transcribe/stream"))
            .map_err(ClientError::network)?;
        ws_url
            .query_pairs_mut()
            .append_pair("ticket", &ticket)
            .append_pair("lang", lang);

        let (ws_stream, _) = tokio_tungstenite::connect_async(ws_url.as_str())
            .await
            .map_err(|e| ClientError::network(format!("dictation websocket failed: {e}")))?;

        let (tx, mut rx) = mpsc::channel::<DictationCmd>(128);
        *self.active.lock() = Some(tx);

        let active = self.active.clone();
        tokio::spawn(async move {
            let (mut write, mut read) = ws_stream.split();
            let mut stopping = false;
            let mut ended = false;
            let flush_timer = tokio::time::sleep(std::time::Duration::from_secs(3));
            tokio::pin!(flush_timer);

            loop {
                tokio::select! {
                    biased;
                    cmd = rx.recv() => match cmd {
                        Some(DictationCmd::Pcm(bytes)) if !stopping => {
                            if !bytes.is_empty() && write.send(Message::Binary(bytes.into())).await.is_err() {
                                break;
                            }
                        }
                        Some(DictationCmd::Pcm(_)) => {}
                        Some(DictationCmd::Stop) => {
                            if !stopping {
                                stopping = true;
                                flush_timer.as_mut().reset(tokio::time::Instant::now() + std::time::Duration::from_secs(3));
                                let _ = write.send(Message::Text(r#"{"type":"stop"}"#.into())).await;
                            }
                        }
                        Some(DictationCmd::Cancel) | None => {
                            ended = true;
                            let _ = write.close().await;
                            break;
                        }
                    },
                    _ = &mut flush_timer, if stopping => {
                        break;
                    },
                    frame = read.next() => match frame {
                        None | Some(Ok(Message::Close(_))) => break,
                        Some(Err(err)) => {
                            ended = true;
                            on_event(DictationEvent::Error { message: err.to_string() });
                            break;
                        }
                        Some(Ok(Message::Text(text))) => {
                            if let Ok(ev) = serde_json::from_str::<DictationEvent>(&text) {
                                let terminal = matches!(ev, DictationEvent::Stopped | DictationEvent::Error { .. });
                                on_event(ev);
                                if terminal {
                                    ended = true;
                                    break;
                                }
                            }
                        }
                        Some(Ok(Message::Ping(payload))) => {
                            let _ = write.send(Message::Pong(payload)).await;
                        }
                        Some(Ok(_)) => {}
                    }
                }
            }
            if !ended {
                on_event(DictationEvent::Stopped);
            }
            let _ = active.lock().take();
        });
        Ok(())
    }

    pub fn push_pcm(&self, pcm16: Vec<u8>) {
        if let Some(tx) = self.active.lock().as_ref() {
            let _ = tx.try_send(DictationCmd::Pcm(pcm16));
        }
    }

    pub fn stop(&self) {
        if let Some(tx) = self.active.lock().as_ref() {
            let _ = tx.try_send(DictationCmd::Stop);
        }
    }

    pub fn cancel(&self) {
        if let Some(tx) = self.active.lock().take() {
            let _ = tx.try_send(DictationCmd::Cancel);
        }
    }
}
