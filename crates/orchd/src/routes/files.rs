use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderValue};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde::Deserialize;

use crate::backend::{BinaryStream, OrchBackend, OrchUser};
use crate::error::{OrchdError, OrchdResult};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilesQuery {
    workspace: String,
    path: Option<String>,
    limit: Option<usize>,
    query: Option<String>,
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

pub async fn handle(
    State(backend): State<Arc<dyn OrchBackend>>,
    Extension(user): Extension<OrchUser>,
    Path(kind): Path<String>,
    Query(query): Query<FilesQuery>,
) -> OrchdResult<Response> {
    let path = || {
        query
            .path
            .as_deref()
            .ok_or_else(|| OrchdError::bad_request("path is required"))
    };
    match kind.as_str() {
        "list" => {
            let limit = query.limit.unwrap_or(100);
            let res = backend
                .list_files(&user, &query.workspace, query.query.as_deref(), limit)
                .await?;
            Ok(Json(res).into_response())
        }
        "tree" => {
            let res = backend
                .list_tree(&user, &query.workspace, query.path.as_deref())
                .await?;
            Ok(Json(res).into_response())
        }
        "text" => {
            let res = backend.read_text(&user, &query.workspace, path()?).await?;
            Ok(Json(res).into_response())
        }
        "binary" => {
            let res = backend.read_binary(&user, &query.workspace, path()?).await?;
            Ok(binary_to_response(res))
        }
        _ => Err(OrchdError::not_found(format!("Not Found: /files/{kind}"))),
    }
}
