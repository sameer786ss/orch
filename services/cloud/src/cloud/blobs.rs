use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::http::{header, HeaderMap, HeaderValue};
use axum::response::Response;
use axum::{Extension, Json};
use futures::stream::{self, StreamExt, TryStreamExt};
use orch_protocol::events::BlobRef;
use ring::digest::{Context, SHA256};
use serde::Deserialize;
use tokio_util::io::ReaderStream;

use crate::shared::auth::VerifiedUser;
use crate::shared::config;
use crate::shared::error::{ApiError, ApiResult};
use crate::shared::extract::{ApiPath, ApiQuery};
use crate::shared::util::{now_ms, safe_file_name};
use crate::state::ServerState;

#[derive(Deserialize)]
pub struct UploadBlobQuery {
    name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct BlobRecord {
    blob_id: String,
    sha256: String,
    mime_type: String,
    size_bytes: i64,
    name: String,
    width: Option<i32>,
    height: Option<i32>,
    r2_key: String,
}

impl BlobRecord {
    fn into_ref(self) -> BlobRef {
        BlobRef {
            blob_id: self.blob_id,
            sha256: self.sha256,
            mime_type: self.mime_type,
            size_bytes: self.size_bytes.max(0) as u64,
            name: self.name,
            width: self.width.and_then(|v| u32::try_from(v).ok()),
            height: self.height.and_then(|v| u32::try_from(v).ok()),
        }
    }
}

fn is_safe_blob_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
}

#[utoipa::path(
    post,
    path = "/cloud/blobs",
    params(
        ("name" = Option<String>, Query, description = "Original file name"),
        ("width" = Option<u32>, Query, description = "Optional image width"),
        ("height" = Option<u32>, Query, description = "Optional image height")
    ),
    responses((status = 200, body = BlobRef))
)]
pub async fn upload(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    headers: HeaderMap,
    ApiQuery(query): ApiQuery<UploadBlobQuery>,
    body: Body,
) -> ApiResult<Json<BlobRef>> {
    if state.is_draining() {
        return Err(ApiError::unavailable("Server is restarting, please retry"));
    }

    let raw_name = query
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("attachment.bin");
    let name = safe_file_name(raw_name);
    let mime_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or(s).trim())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            mime_guess::from_path(&name)
                .first_or_octet_stream()
                .essence_str()
                .to_string()
        });

    let max_bytes = config::MAX_ATTACHMENT_SOURCE_BYTES as usize;
    let mut buf = Vec::new();
    let mut hasher = Context::new(&SHA256);
    let mut stream = body.into_data_stream();

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| ApiError::bad_request(format!("Invalid body stream: {e}")))?;
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(ApiError::payload_too_large(format!(
                "Blob exceeds the {} MB limit",
                max_bytes / (1024 * 1024)
            )));
        }
        hasher.update(&chunk);
        buf.extend_from_slice(&chunk);
    }

    if buf.is_empty() {
        return Err(ApiError::bad_request("Empty blob payload"));
    }

    let size_bytes = buf.len() as u64;
    let sha256 = hex::encode(hasher.finish().as_ref());

    // Deduplicate identical per-user uploads cleanly while returning the caller's filename.
    if let Some(mut existing) = sqlx::query_as::<_, BlobRecord>(
        r#"
        SELECT blob_id, sha256, mime_type, size_bytes, name, width, height, r2_key
        FROM orch_cloud_blobs
        WHERE user_id = $1 AND sha256 = $2
        ORDER BY created_at DESC
        LIMIT 1
        "#,
    )
    .bind(&user.id)
    .bind(&sha256)
    .fetch_optional(&state.db.pool)
    .await
    .map_err(|e| ApiError::internal(format!("blob lookup failed: {e}")))?
    {
        existing.name = name;
        return Ok(Json(existing.into_ref()));
    }

    let blob_id = uuid::Uuid::new_v4().simple().to_string();
    let r2_key = format!("blobs/{}/{sha256}", user.id);
    state
        .storage
        .put_object_bytes(&r2_key, Bytes::from(buf), &mime_type)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;

    let width_i32 = query.width.and_then(|v| i32::try_from(v).ok());
    let height_i32 = query.height.and_then(|v| i32::try_from(v).ok());

    sqlx::query(
        r#"
        INSERT INTO orch_cloud_blobs (
            blob_id, user_id, sha256, mime_type, size_bytes, name, width, height, r2_key, created_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        "#,
    )
    .bind(&blob_id)
    .bind(&user.id)
    .bind(&sha256)
    .bind(&mime_type)
    .bind(size_bytes as i64)
    .bind(&name)
    .bind(width_i32)
    .bind(height_i32)
    .bind(&r2_key)
    .bind(now_ms())
    .execute(&state.db.pool)
    .await
    .map_err(|e| ApiError::internal(format!("blob metadata insert failed: {e}")))?;

    Ok(Json(BlobRef {
        blob_id,
        sha256,
        mime_type,
        size_bytes,
        name,
        width: query.width,
        height: query.height,
    }))
}

#[utoipa::path(
    get,
    path = "/cloud/blobs/{id}",
    params(("id" = String, Path, description = "Blob ID")),
    responses((status = 200, description = "Binary blob stream"))
)]
pub async fn download(
    State(state): State<ServerState>,
    Extension(user): Extension<VerifiedUser>,
    ApiPath(blob_id): ApiPath<String>,
) -> ApiResult<Response> {
    if !is_safe_blob_id(&blob_id) {
        return Err(ApiError::bad_request("Invalid blob ID"));
    }

    let record = sqlx::query_as::<_, BlobRecord>(
        r#"
        SELECT blob_id, sha256, mime_type, size_bytes, name, width, height, r2_key
        FROM orch_cloud_blobs
        WHERE blob_id = $1 AND user_id = $2
        "#,
    )
    .bind(&blob_id)
    .bind(&user.id)
    .fetch_optional(&state.db.pool)
    .await
    .map_err(|e| ApiError::internal(format!("blob metadata lookup failed: {e}")))?
    .ok_or_else(|| ApiError::not_found("Blob not found"))?;

    let (byte_stream, r2_ct) = state
        .storage
        .get_object_stream(&record.r2_key)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .ok_or_else(|| ApiError::not_found("Blob content not found"))?;

    let stream = ReaderStream::new(byte_stream.into_async_read());
    let mut response = Response::new(Body::from_stream(stream));
    let headers = response.headers_mut();
    let content_type = HeaderValue::from_str(&record.mime_type)
        .or_else(|_| {
            r2_ct
                .as_deref()
                .map(HeaderValue::from_str)
                .unwrap_or_else(|| Ok(HeaderValue::from_static("application/octet-stream")))
        })
        .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));
    headers.insert(header::CONTENT_TYPE, content_type);
    if let Ok(etag) = HeaderValue::from_str(&format!("\"{}\"", record.sha256)) {
        headers.insert(header::ETAG, etag);
    }
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=31536000, immutable"),
    );
    Ok(response)
}

pub async fn load_user_blobs(
    state: &ServerState,
    user_id: &str,
    refs: &[BlobRef],
) -> ApiResult<Vec<(BlobRef, Bytes)>> {
    if refs.is_empty() {
        return Ok(Vec::new());
    }
    let total_declared: u64 = refs.iter().map(|r| r.size_bytes).sum();
    if total_declared > config::CLOUD_MAX_ATTACHMENT_TOTAL_BYTES as u64 {
        return Err(ApiError::payload_too_large(format!(
            "Attachments exceed the {} MB limit",
            config::CLOUD_MAX_ATTACHMENT_TOTAL_BYTES / (1024 * 1024)
        )));
    }

    let mut verified_records = Vec::with_capacity(refs.len());
    let mut total_actual = 0u64;
    for r in refs {
        if !is_safe_blob_id(&r.blob_id) {
            return Err(ApiError::bad_request("Invalid attachment blobId"));
        }
        let rec = sqlx::query_as::<_, BlobRecord>(
            r#"
            SELECT blob_id, sha256, mime_type, size_bytes, name, width, height, r2_key
            FROM orch_cloud_blobs
            WHERE blob_id = $1 AND user_id = $2
            "#,
        )
        .bind(&r.blob_id)
        .bind(user_id)
        .fetch_optional(&state.db.pool)
        .await
        .map_err(|e| ApiError::internal(format!("blob verification failed: {e}")))?
        .ok_or_else(|| ApiError::not_found(format!("Attachment blob {} not found", r.blob_id)))?;

        total_actual = total_actual.saturating_add(rec.size_bytes.max(0) as u64);
        if total_actual > config::CLOUD_MAX_ATTACHMENT_TOTAL_BYTES as u64 {
            return Err(ApiError::payload_too_large(format!(
                "Attachments exceed the {} MB limit",
                config::CLOUD_MAX_ATTACHMENT_TOTAL_BYTES / (1024 * 1024)
            )));
        }
        let mut blob_ref = rec.clone().into_ref();
        if !r.name.trim().is_empty() {
            blob_ref.name = safe_file_name(&r.name);
        }
        verified_records.push((blob_ref, rec.r2_key));
    }

    let storage = state.storage.clone();
    stream::iter(verified_records)
        .map(|(blob_ref, r2_key)| {
            let storage = storage.clone();
            async move {
                let bytes = storage
                    .get_object_bytes(&r2_key)
                    .await
                    .map_err(|e| ApiError::internal(e.to_string()))?
                    .ok_or_else(|| {
                        ApiError::not_found(format!(
                            "Attachment blob {} content missing",
                            blob_ref.blob_id
                        ))
                    })?;
                Ok::<_, ApiError>((blob_ref, bytes))
            }
        })
        .buffered(8)
        .try_collect()
        .await
}
