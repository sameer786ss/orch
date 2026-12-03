use std::sync::Arc;

use axum::body::{Body, Bytes};
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap};
use axum::response::Response;
use axum::{Extension, Json};
use futures::StreamExt;
use crate::config as hconfig;
use crate::wire::events::BlobRef;
use serde::Deserialize;

use crate::server::backend::{OrchBackend, OrchUser};
use crate::server::error::{OrchdError, OrchdResult};
use crate::server::routes::files::binary_to_response;

#[derive(Deserialize, utoipa::IntoParams)]
pub struct UploadBlobQuery {
    name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
}

#[utoipa::path(
    post,
    path = "/blobs",
    params(UploadBlobQuery),
    request_body(content = Vec<u8>, content_type = "application/octet-stream"),
    responses((status = 200, body = BlobRef))
)]
pub async fn upload(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    headers: HeaderMap,
    Query(query): Query<UploadBlobQuery>,
    body: Body,
) -> OrchdResult<Json<BlobRef>> {
    if backend.is_draining() {
        return Err(OrchdError::unavailable("Server is restarting, please retry"));
    }
    let mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let max_bytes = hconfig::MAX_ATTACHMENT_SOURCE_BYTES as usize;
    let mut buf = Vec::new();
    let mut stream = body.into_data_stream();
    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| OrchdError::bad_request(format!("Invalid body stream: {e}")))?;
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(OrchdError::payload_too_large(format!(
                "Blob exceeds the {} MB limit",
                max_bytes / (1024 * 1024)
            )));
        }
        buf.extend_from_slice(&chunk);
    }
    let bref = backend
        .upload_blob(
            &user,
            query.name.as_deref(),
            mime.as_deref(),
            query.width,
            query.height,
            Bytes::from(buf),
        )
        .await?;
    Ok(Json(bref))
}

#[utoipa::path(
    get,
    path = "/blobs/{id}",
    params(("id" = String, Path, description = "Blob ID")),
    responses((status = 200, description = "Binary blob content", content_type = "application/octet-stream"))
)]
pub async fn download(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Path(blob_id): Path<String>,
) -> OrchdResult<Response> {
    let stream = backend.download_blob(&user, &blob_id).await?;
    Ok(binary_to_response(stream))
}
