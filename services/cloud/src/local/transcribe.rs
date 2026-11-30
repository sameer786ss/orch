use std::time::Duration;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{header, HeaderMap};
use axum::{Extension, Json};
use orch_protocol::models::TranscribeResponse;
use reqwest::multipart::{Form, Part};
use serde::Deserialize;

use crate::shared::auth::VerifiedUser;
use crate::shared::config;
use crate::shared::error::{ApiError, ApiResult};
use crate::state::ServerState;

const SERVICE: &str = "Transcription service";
const REQUEST_TIMEOUT_SECS: u64 = 60;

#[derive(Deserialize)]
struct Transcription {
    text: String,
}

fn audio_format_from_headers(headers: &HeaderMap) -> ApiResult<(&'static str, &'static str)> {
    let raw = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| {
            ApiError::bad_request(
                "Content-Type header is required. Use audio/wav, audio/mp4, audio/mpeg, audio/ogg, audio/opus, audio/webm, or audio/flac.",
            )
        })?;
    let mime = raw
        .split(';')
        .next()
        .unwrap_or(raw)
        .trim()
        .to_ascii_lowercase();
    match mime.as_str() {
        "audio/wav" | "audio/x-wav" | "audio/wave" => Ok(("wav", "audio/wav")),
        "audio/mpeg" | "audio/mp3" => Ok(("mp3", "audio/mpeg")),
        "audio/mp4" | "audio/m4a" | "audio/x-m4a" => Ok(("m4a", "audio/mp4")),
        "audio/ogg" | "application/ogg" => Ok(("ogg", "audio/ogg")),
        "audio/opus" => Ok(("opus", "audio/opus")),
        "audio/webm" | "video/webm" => Ok(("webm", "audio/webm")),
        "audio/flac" | "audio/x-flac" => Ok(("flac", "audio/flac")),
        _ => Err(ApiError::bad_request(format!(
            "Unsupported audio Content-Type '{mime}'. Use audio/wav, audio/mp4, audio/mpeg, audio/ogg, audio/opus, audio/webm, or audio/flac."
        ))),
    }
}

#[utoipa::path(
    post,
    path = "/cloud/transcribe",
    request_body(content = Vec<u8>, content_type = "audio/wav"),
    responses((status = 200, body = TranscribeResponse))
)]
pub async fn handle(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Json<TranscribeResponse>> {
    if body.is_empty() {
        return Err(ApiError::bad_request("audio body is required"));
    }
    let (ext, mime) = audio_format_from_headers(&headers)?;
    state.require_budget(&user.id).await?;

    let byte_len = body.len();
    let part = Part::bytes(body.to_vec())
        .file_name(format!("audio.{ext}"))
        .mime_str(mime)
        .map_err(ApiError::internal)?;
    let form = Form::new()
        .part("file", part)
        .text("model", config::GROQ_TRANSCRIBE_MODEL);

    let response = state
        .http
        .post(config::GROQ_TRANSCRIBE_URL)
        .bearer_auth(&state.config.groq_api_key)
        .multipart(form)
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .send()
        .await
        .map_err(|error| ApiError::unreachable(SERVICE, error))?;
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(ApiError::upstream_failure(SERVICE, status.as_u16(), &detail));
    }
    let transcription: Transcription = response
        .json()
        .await
        .map_err(|error| ApiError::unreachable(SERVICE, error))?;

    let cost = ((byte_len as f64) / (1024.0 * 1024.0) * config::TRANSCRIBE_COST_PER_MB_USD)
        .max(config::TRANSCRIBE_MIN_COST_USD);
    state.record_cost(&user.id, cost).await;

    Ok(Json(TranscribeResponse {
        text: transcription.text,
    }))
}
