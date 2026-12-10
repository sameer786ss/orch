use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use futures::{SinkExt, StreamExt};
use orch_core::wire::events::DictationEvent;
use orch_core::wire::models::TranscribeTicketResponse;
use parking_lot::Mutex;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;
use url::Url;

use crate::error::{ClientError, ClientResult};

enum DictationControl {
    Stop,
    Cancel,
}

struct ActiveDictation {
    generation: u64,
    pcm_tx: mpsc::Sender<Vec<u8>>,
    ctrl_tx: mpsc::UnboundedSender<DictationControl>,
}

#[derive(Default)]
pub struct DictationManager {
    next_gen: AtomicU64,
    active: Arc<Mutex<Option<ActiveDictation>>>,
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
        on_event: F,
    ) -> ClientResult<()>
    where
        F: Fn(DictationEvent) + Send + Sync + 'static,
    {
        self.cancel();
        let my_gen = self.next_gen.fetch_add(1, Ordering::AcqRel) + 1;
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
            let parsed = serde_json::from_str::<serde_json::Value>(&body).ok();
            let code = parsed
                .as_ref()
                .and_then(|v| v.get("code").and_then(serde_json::Value::as_str))
                .map(str::to_string);
            let message = parsed
                .as_ref()
                .and_then(|v| v.get("error").and_then(serde_json::Value::as_str))
                .map(str::to_string)
                .filter(|s| !s.is_empty())
                .unwrap_or(body);
            return Err(ClientError::http(status, code, message));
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
        ws_url.query_pairs_mut().append_pair("ticket", &ticket);

        let (mut ws_stream, _) = tokio_tungstenite::connect_async(ws_url.as_str())
            .await
            .map_err(|e| ClientError::network(format!("dictation websocket failed: {e}")))?;

        let (pcm_tx, mut pcm_rx) = mpsc::channel::<Vec<u8>>(512);
        let (ctrl_tx, mut ctrl_rx) = mpsc::unbounded_channel::<DictationControl>();
        {
            let mut slot = self.active.lock();
            if self.next_gen.load(Ordering::Acquire) != my_gen {
                drop(slot);
                let _ = ws_stream.close(None).await;
                return Err(ClientError::other("Dictation session cancelled"));
            }
            if let Some(prev) = slot.take() {
                let _ = prev.ctrl_tx.send(DictationControl::Cancel);
            }
            *slot = Some(ActiveDictation {
                generation: my_gen,
                pcm_tx,
                ctrl_tx,
            });
        }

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
                    ctrl = ctrl_rx.recv() => match ctrl {
                        Some(DictationControl::Stop) if !stopping => {
                            stopping = true;
                            flush_timer.as_mut().reset(tokio::time::Instant::now() + std::time::Duration::from_secs(3));
                            if let Err(err) = write.send(Message::Text(r#"{"type":"stop"}"#.into())).await {
                                ended = true;
                                on_event(DictationEvent::Error { message: err.to_string() });
                                break;
                            }
                        }
                        Some(DictationControl::Stop) => {}
                        Some(DictationControl::Cancel) | None => {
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
                            match serde_json::from_str::<DictationEvent>(&text) {
                                Ok(ev) => {
                                    let terminal = matches!(ev, DictationEvent::Stopped | DictationEvent::Error { .. });
                                    on_event(ev);
                                    if terminal {
                                        ended = true;
                                        break;
                                    }
                                }
                                Err(err) => {
                                    ended = true;
                                    on_event(DictationEvent::Error {
                                        message: format!("Invalid dictation event payload: {err}"),
                                    });
                                    break;
                                }
                            }
                        }
                        Some(Ok(Message::Ping(payload))) => {
                            if let Err(err) = write.send(Message::Pong(payload)).await {
                                ended = true;
                                on_event(DictationEvent::Error { message: err.to_string() });
                                break;
                            }
                        }
                        Some(Ok(_)) => {}
                    },
                    pcm = pcm_rx.recv(), if !stopping => match pcm {
                        Some(bytes) => {
                            if !bytes.is_empty()
                                && let Err(err) = write.send(Message::Binary(bytes.into())).await
                            {
                                ended = true;
                                on_event(DictationEvent::Error { message: err.to_string() });
                                break;
                            }
                        }
                        None => break,
                    }
                }
            }
            if !ended {
                on_event(DictationEvent::Stopped);
            }
            let mut slot = active.lock();
            if slot.as_ref().is_some_and(|a| a.generation == my_gen) {
                slot.take();
            }
        });
        Ok(())
    }

    pub fn push_pcm(&self, pcm16: Vec<u8>) {
        if let Some(a) = self.active.lock().as_ref()
            && let Err(mpsc::error::TrySendError::Closed(_)) = a.pcm_tx.try_send(pcm16)
        {
            let _ = a.ctrl_tx.send(DictationControl::Cancel);
        }
    }

    pub fn stop(&self) {
        if let Some(a) = self.active.lock().as_ref() {
            let _ = a.ctrl_tx.send(DictationControl::Stop);
        }
    }

    pub fn cancel(&self) {
        self.next_gen.fetch_add(1, Ordering::AcqRel);
        if let Some(a) = self.active.lock().take() {
            let _ = a.ctrl_tx.send(DictationControl::Cancel);
        }
    }
}
