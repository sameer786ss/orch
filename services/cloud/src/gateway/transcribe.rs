use std::collections::HashSet;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use axum::{Extension, Json};
use futures::{SinkExt, StreamExt};
use orch_protocol::events::DictationEvent;
use orch_protocol::models::TranscribeTicketResponse;
use serde::Deserialize;
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message as WsMsg;
use uuid::Uuid;

use crate::shared::auth::{self, VerifiedUser};
use crate::shared::config;
use crate::shared::error::{ApiError, ApiResult};
use crate::state::ServerState;

const ASSEMBLYAI_SPEECH_MODEL: &str = "universal-streaming-english";
const ASSEMBLYAI_SAMPLE_RATE: u32 = 16_000;
const ASSEMBLYAI_HARD_TIMEOUT_MS: u64 = 60_000;
const ASSEMBLYAI_TERMINATION_WAIT_MS: u64 = 2_000;
const ASSEMBLYAI_PRICE_PER_HOUR_USD: f64 = 0.15;
const PCM_BYTES_PER_SEC: f64 = 32_000.0;
const MAX_STREAM_AUDIO_BYTES: usize = 4 * 1024 * 1024;
const AAI_CHUNK_BYTES: usize = 3_200;
const AAI_MIN_CHUNK_BYTES: usize = 1_600;

#[derive(Deserialize)]
pub struct StreamQuery {
    #[serde(default)]
    pub ticket: Option<String>,
    #[serde(default)]
    pub lang: Option<String>,
}

#[derive(Deserialize)]
struct ControlMessage {
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Deserialize)]
struct AssemblyAiMsg {
    #[serde(rename = "type")]
    kind: Option<String>,
    turn_order: Option<u64>,
    #[serde(default)]
    turn_is_formatted: Option<bool>,
    #[serde(default)]
    end_of_turn: Option<bool>,
    transcript: Option<String>,
    audio_duration_seconds: Option<f64>,
    session_duration_seconds: Option<f64>,
    error: Option<String>,
}

fn assemblyai_ws_url() -> String {
    format!(
        "wss://streaming.assemblyai.com/v3/ws?speech_model={ASSEMBLYAI_SPEECH_MODEL}&sample_rate={ASSEMBLYAI_SAMPLE_RATE}&encoding=pcm_s16le&format_turns=true&inactivity_timeout=20&end_of_turn_confidence_threshold=0.6&min_end_of_turn_silence_when_confident=400&max_turn_silence=1200"
    )
}

#[utoipa::path(
    post,
    path = "/transcribe/ticket",
    responses((status = 200, body = TranscribeTicketResponse))
)]
pub async fn issue_ticket(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
) -> ApiResult<Json<TranscribeTicketResponse>> {
    state.require_budget(&user.id).await?;
    let ticket = Uuid::new_v4().simple().to_string();
    state
        .transcribe_tickets
        .insert(ticket.clone(), user.id)
        .await;
    Ok(Json(TranscribeTicketResponse { ticket }))
}

pub async fn stream_ws(
    State(state): State<ServerState>,
    Query(query): Query<StreamQuery>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> ApiResult<impl IntoResponse> {
    let user_id = if let Some(ticket) = query.ticket.as_deref().filter(|t| !t.trim().is_empty()) {
        state
            .transcribe_tickets
            .remove(ticket)
            .await
            .ok_or_else(ApiError::unauthorized)?
    } else {
        auth::verify_headers(&state, &headers).await?.id
    };
    state.require_budget(&user_id).await?;
    let _ = query.lang;

    Ok(ws
        .max_message_size(512 * 1024)
        .on_upgrade(move |socket| run_session(state, user_id, socket)))
}

async fn send_event(
    tx: &mut futures::stream::SplitSink<WebSocket, Message>,
    event: &DictationEvent,
) -> bool {
    match serde_json::to_string(event) {
        Ok(json) => tx.send(Message::Text(json.into())).await.is_ok(),
        Err(_) => false,
    }
}

async fn close_client(tx: &mut futures::stream::SplitSink<WebSocket, Message>) {
    let _ = tx.send(Message::Close(None)).await;
    let _ = tx.close().await;
}

async fn flush_pcm_buf<S>(pcm_buf: &mut Vec<u8>, aai_tx: &mut S) -> bool
where
    S: futures::Sink<WsMsg> + Unpin,
{
    if pcm_buf.is_empty() {
        return true;
    }
    if pcm_buf.len() % 2 != 0 {
        pcm_buf.push(0);
    }
    if pcm_buf.len() < AAI_MIN_CHUNK_BYTES {
        pcm_buf.resize(AAI_MIN_CHUNK_BYTES, 0);
    }
    let mut ok = true;
    for chunk in pcm_buf.chunks(AAI_CHUNK_BYTES) {
        let mut out = chunk.to_vec();
        if out.len() < AAI_MIN_CHUNK_BYTES {
            out.resize(AAI_MIN_CHUNK_BYTES, 0);
        }
        if aai_tx.send(WsMsg::Binary(out.into())).await.is_err() {
            ok = false;
            break;
        }
    }
    pcm_buf.clear();
    ok
}

async fn run_session(state: ServerState, user_id: String, socket: WebSocket) {
    let (mut ws_tx, mut ws_rx) = socket.split();

    let mut req = match assemblyai_ws_url().into_client_request() {
        Ok(r) => r,
        Err(err) => {
            tracing::error!(error = %err, "invalid dictation websocket request");
            let _ = send_event(
                &mut ws_tx,
                &DictationEvent::Error {
                    message: "Dictation service is unavailable".into(),
                },
            )
            .await;
            close_client(&mut ws_tx).await;
            return;
        }
    };
    let auth_header = match http::HeaderValue::from_str(&state.config.assemblyai_api_key) {
        Ok(v) => v,
        Err(_) => {
            tracing::error!("invalid dictation API key configuration");
            let _ = send_event(
                &mut ws_tx,
                &DictationEvent::Error {
                    message: "Dictation service is not configured".into(),
                },
            )
            .await;
            close_client(&mut ws_tx).await;
            return;
        }
    };
    req.headers_mut().insert(http::header::AUTHORIZATION, auth_header);

    let (aai_stream, _) = match tokio::time::timeout(
        Duration::from_secs(config::HTTP_CONNECT_TIMEOUT_SECS),
        tokio_tungstenite::connect_async(req),
    )
    .await
    {
        Ok(Ok(conn)) => conn,
        Ok(Err(err)) => {
            tracing::warn!(error = %err, "dictation upstream connection failed");
            let _ = send_event(
                &mut ws_tx,
                &DictationEvent::Error {
                    message: "Dictation connection failed".into(),
                },
            )
            .await;
            close_client(&mut ws_tx).await;
            return;
        }
        Err(_) => {
            let _ = send_event(
                &mut ws_tx,
                &DictationEvent::Error {
                    message: "Dictation connection timed out".into(),
                },
            )
            .await;
            close_client(&mut ws_tx).await;
            return;
        }
    };

    let (mut aai_tx, mut aai_rx) = aai_stream.split();
    let mut committed_turns = HashSet::<u64>::new();
    let mut began = false;
    let mut terminating = false;
    let mut total_bytes: usize = 0;
    let mut reported_secs: Option<f64> = None;
    let mut pcm_buf: Vec<u8> = Vec::with_capacity(AAI_CHUNK_BYTES * 2);

    let hard_timer = tokio::time::sleep(Duration::from_millis(ASSEMBLYAI_HARD_TIMEOUT_MS));
    tokio::pin!(hard_timer);
    let flush_timer = tokio::time::sleep(Duration::from_millis(ASSEMBLYAI_TERMINATION_WAIT_MS));
    tokio::pin!(flush_timer);

    macro_rules! begin_terminate {
        () => {
            if !terminating {
                terminating = true;
                let _ = flush_pcm_buf(&mut pcm_buf, &mut aai_tx).await;
                let _ = aai_tx
                    .send(WsMsg::Text(r#"{"type":"Terminate"}"#.into()))
                    .await;
                flush_timer
                    .as_mut()
                    .reset(Instant::now() + Duration::from_millis(ASSEMBLYAI_TERMINATION_WAIT_MS));
            }
        };
    }

    loop {
        tokio::select! {
            biased;
            frame = ws_rx.next(), if !terminating => match frame {
                Some(Ok(Message::Binary(pcm))) => {
                    if pcm.is_empty() {
                        continue;
                    }
                    total_bytes = total_bytes.saturating_add(pcm.len());
                    if total_bytes > MAX_STREAM_AUDIO_BYTES {
                        begin_terminate!();
                        continue;
                    }
                    pcm_buf.extend_from_slice(&pcm);
                    let mut send_failed = false;
                    while pcm_buf.len() >= AAI_CHUNK_BYTES {
                        let chunk: Vec<u8> = pcm_buf.drain(..AAI_CHUNK_BYTES).collect();
                        if aai_tx.send(WsMsg::Binary(chunk.into())).await.is_err() {
                            send_failed = true;
                            break;
                        }
                    }
                    if send_failed {
                        break;
                    }
                }
                Some(Ok(Message::Text(text))) => {
                    if let Ok(ctrl) = serde_json::from_str::<ControlMessage>(&text) {
                        match ctrl.kind.as_str() {
                            "stop" | "Terminate" => {
                                begin_terminate!();
                            }
                            "force_endpoint" | "ForceEndpoint" => {
                                if !flush_pcm_buf(&mut pcm_buf, &mut aai_tx).await
                                    || aai_tx
                                        .send(WsMsg::Text(r#"{"type":"ForceEndpoint"}"#.into()))
                                        .await
                                        .is_err()
                                {
                                    break;
                                }
                            }
                            "keep_alive" | "KeepAlive" => {
                                let _ = aai_tx
                                    .send(WsMsg::Text(r#"{"type":"KeepAlive"}"#.into()))
                                    .await;
                            }
                            _ => {}
                        }
                    }
                }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => {
                    begin_terminate!();
                }
                Some(Ok(Message::Ping(_))) | Some(Ok(Message::Pong(_))) => {}
            },
            _ = &mut hard_timer, if began && !terminating => {
                begin_terminate!();
            },
            _ = &mut flush_timer, if terminating => {
                let _ = send_event(&mut ws_tx, &DictationEvent::Stopped).await;
                break;
            },
            msg = aai_rx.next() => match msg {
                Some(Ok(WsMsg::Text(raw))) => {
                    let Ok(parsed) = serde_json::from_str::<AssemblyAiMsg>(&raw) else {
                        continue;
                    };
                    if let Some(err) = parsed.error {
                        let _ = send_event(&mut ws_tx, &DictationEvent::Error { message: err }).await;
                        break;
                    }
                    match parsed.kind.as_deref() {
                        Some("Begin") => {
                            began = true;
                            hard_timer.as_mut().reset(
                                Instant::now() + Duration::from_millis(ASSEMBLYAI_HARD_TIMEOUT_MS),
                            );
                        }
                        Some("Turn") => {
                            let text = parsed.transcript.unwrap_or_default();
                            let trimmed = text.trim();
                            if trimmed.is_empty() {
                                continue;
                            }
                            let turn_order = parsed.turn_order.unwrap_or(0);
                            if !parsed.end_of_turn.unwrap_or(false)
                                || !parsed.turn_is_formatted.unwrap_or(false)
                            {
                                if !send_event(
                                    &mut ws_tx,
                                    &DictationEvent::Partial {
                                        text: trimmed.to_string(),
                                    },
                                )
                                .await
                                {
                                    begin_terminate!();
                                }
                            } else if committed_turns.insert(turn_order)
                                && !send_event(
                                    &mut ws_tx,
                                    &DictationEvent::Final {
                                        text: trimmed.to_string(),
                                    },
                                )
                                .await
                            {
                                begin_terminate!();
                            }
                        }
                        Some("Termination") => {
                            reported_secs = parsed
                                .session_duration_seconds
                                .or(parsed.audio_duration_seconds);
                            let _ = send_event(&mut ws_tx, &DictationEvent::Stopped).await;
                            break;
                        }
                        _ => {}
                    }
                }
                Some(Ok(WsMsg::Ping(p))) => {
                    let _ = aai_tx.send(WsMsg::Pong(p)).await;
                }
                Some(Ok(WsMsg::Close(frame))) => {
                    if !terminating {
                        if let Some(cf) = frame.filter(|f| {
                            f.code
                                != tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode::Normal
                                && !f.reason.trim().is_empty()
                        }) {
                            tracing::warn!(code = ?cf.code, reason = %cf.reason, "dictation upstream closed with reason");
                            let _ = send_event(
                                &mut ws_tx,
                                &DictationEvent::Error {
                                    message: cf.reason.to_string(),
                                },
                            )
                            .await;
                            break;
                        }
                    }
                    let _ = send_event(&mut ws_tx, &DictationEvent::Stopped).await;
                    break;
                }
                None => {
                    let _ = send_event(&mut ws_tx, &DictationEvent::Stopped).await;
                    break;
                }
                Some(Err(err)) => {
                    if !terminating {
                        tracing::warn!(error = %err, "dictation upstream stream error");
                        let _ = send_event(
                            &mut ws_tx,
                            &DictationEvent::Error {
                                message: "Dictation stream error".into(),
                            },
                        )
                        .await;
                    } else {
                        let _ = send_event(&mut ws_tx, &DictationEvent::Stopped).await;
                    }
                    break;
                }
                Some(Ok(_)) => {}
            }
        }
    }

    let _ = aai_tx.close().await;
    close_client(&mut ws_tx).await;

    let secs = reported_secs
        .filter(|s| *s > 0.0)
        .unwrap_or_else(|| (total_bytes as f64) / PCM_BYTES_PER_SEC);
    if secs > 0.0 {
        let cost = (secs * (ASSEMBLYAI_PRICE_PER_HOUR_USD / 3600.0))
            .max(config::TRANSCRIBE_MIN_COST_USD);
        state.record_cost(&user_id, cost).await;
    }
}
