use std::convert::Infallible;

use axum::body::Body;
use axum::http::{header, HeaderValue};
use axum::response::Response;
use bytes::Bytes;
use futures::StreamExt;
use serde_json::Value;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;

pub fn data_only(data: &Value) -> String {
    format!("data: {data}\n\n")
}

fn build_sse_response(body: Body) -> Response {
    let mut response = Response::new(body);
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/event-stream; charset=utf-8"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-cache, no-transform"),
    );
    headers.insert("x-accel-buffering", HeaderValue::from_static("no"));
    response
}

pub fn sse_response(receiver: mpsc::Receiver<String>) -> Response {
    let stream = ReceiverStream::new(receiver).map(Ok::<_, Infallible>);
    build_sse_response(Body::from_stream(stream))
}

pub fn sse_response_bytes(receiver: mpsc::Receiver<Bytes>) -> Response {
    let stream = ReceiverStream::new(receiver).map(Ok::<_, Infallible>);
    build_sse_response(Body::from_stream(stream))
}
