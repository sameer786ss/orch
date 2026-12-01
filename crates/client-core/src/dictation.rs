use std::sync::Arc;

use futures::{SinkExt, StreamExt};
use orch_protocol::events::DictationEvent;
use parking_lot::Mutex;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

use crate::error::{ClientError, ClientResult};
use crate::http::OrchHttpClient;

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
        http: &OrchHttpClient,
        token: &str,
        lang: &str,
        on_event: F,
    ) -> ClientResult<()>
    where
        F: Fn(DictationEvent) + Send + Sync + 'static,
    {
        self.cancel();
        let ticket = http.issue_transcribe_ticket(token).await?;
        let ws_url = http.transcribe_ws_url(Some(&ticket), lang)?;

        let (ws_stream, _) = tokio_tungstenite::connect_async(&ws_url)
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
