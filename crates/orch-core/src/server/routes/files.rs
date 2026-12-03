use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::{header, HeaderValue};
use axum::response::Response;
use axum::{Extension, Json};
use crate::wire::models::{CloudDirListing, CloudFileContent, CloudFileListResponse};
use serde::Deserialize;

use crate::server::backend::{BinaryStream, OrchBackend, OrchUser};
use crate::server::error::OrchdResult;

#[derive(Deserialize, utoipa::IntoParams)]
#[serde(rename_all = "camelCase")]
pub struct ListFilesQuery {
    workspace: String,
    limit: Option<usize>,
    query: Option<String>,
}

#[derive(Deserialize, utoipa::IntoParams)]
#[serde(rename_all = "camelCase")]
pub struct TreeFilesQuery {
    workspace: String,
    path: Option<String>,
}

#[derive(Deserialize, utoipa::IntoParams)]
#[serde(rename_all = "camelCase")]
pub struct ReadFileQuery {
    workspace: String,
    path: String,
}

pub fn binary_to_response(stream: BinaryStream) -> Response {
    let mut response = Response::new(stream.body);
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&stream.content_type)
            .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream")),
    );
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    if let Some(len) = stream.content_length.filter(|&l| l > 0) {
        if let Ok(v) = HeaderValue::from_str(&len.to_string()) {
            headers.insert(header::CONTENT_LENGTH, v);
        }
    }
    if let Some(etag) = stream.etag {
        if let Ok(v) = HeaderValue::from_str(&etag) {
            headers.insert(header::ETAG, v);
        }
    }
    let cc = stream
        .cache_control
        .as_deref()
        .and_then(|s| HeaderValue::from_str(s).ok())
        .unwrap_or_else(|| HeaderValue::from_static("private, max-age=30"));
    headers.insert(header::CACHE_CONTROL, cc);
    response
}

#[utoipa::path(
    get,
    path = "/files/list",
    params(ListFilesQuery),
    responses((status = 200, body = CloudFileListResponse))
)]
pub async fn list(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Query(query): Query<ListFilesQuery>,
) -> OrchdResult<Json<CloudFileListResponse>> {
    let limit = query.limit.unwrap_or(100);
    Ok(Json(
        backend
            .list_files(&user, &query.workspace, query.query.as_deref(), limit)
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/files/tree",
    params(TreeFilesQuery),
    responses((status = 200, body = CloudDirListing))
)]
pub async fn tree(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Query(query): Query<TreeFilesQuery>,
) -> OrchdResult<Json<CloudDirListing>> {
    Ok(Json(
        backend
            .list_tree(&user, &query.workspace, query.path.as_deref())
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/files/text",
    params(ReadFileQuery),
    responses((status = 200, body = CloudFileContent))
)]
pub async fn text(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Query(query): Query<ReadFileQuery>,
) -> OrchdResult<Json<CloudFileContent>> {
    Ok(Json(
        backend
            .read_text(&user, &query.workspace, &query.path)
            .await?,
    ))
}

#[utoipa::path(
    get,
    path = "/files/binary",
    params(ReadFileQuery),
    responses((status = 200, description = "Binary file bytes", content_type = "application/octet-stream"))
)]
pub async fn binary(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Query(query): Query<ReadFileQuery>,
) -> OrchdResult<Response> {
    let stream = backend
        .read_binary(&user, &query.workspace, &query.path)
        .await?;
    Ok(binary_to_response(stream))
}
