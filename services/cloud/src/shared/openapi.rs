use std::sync::OnceLock;

use axum::body::{Body, Bytes};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::Response;
use utoipa::OpenApi;

#[derive(OpenApi)]
#[openapi(
    info(title = "Orch Cloud API", version = "4.0.0"),
    paths(
        crate::shared::bootstrap::handle,
        crate::shared::budget::handle,
        crate::gateway::auth_handoff::create_handoff,
        crate::gateway::auth_handoff::abandon_unverified,
        crate::gateway::auth_handoff::exchange_handoff,
        crate::gateway::auth_handoff::refresh_token,
        crate::gateway::auth_handoff::get_me,
        crate::gateway::openai::list_models,
        crate::gateway::transcribe::issue_ticket,
        crate::gateway::composio::catalog,
        crate::gateway::composio::accounts,
        crate::gateway::composio::connect,
        crate::gateway::composio::disconnect,
    )
)]
pub struct ApiDoc;

pub fn build_openapi() -> utoipa::openapi::OpenApi {
    let mut doc = ApiDoc::openapi();
    let wire_doc = orch_core::wire::schema::WireSchemas::openapi();
    if let Some(comp) = wire_doc.components {
        let target = doc.components.get_or_insert_with(Default::default);
        target.schemas.extend(comp.schemas);
    }
    let core_doc = orch_core::server::openapi_doc();
    for (path, item) in core_doc.paths.paths {
        doc.paths.paths.insert(format!("/cloud{path}"), item);
    }
    if let Some(comp) = core_doc.components {
        let target = doc.components.get_or_insert_with(Default::default);
        target.schemas.extend(comp.schemas);
        target.responses.extend(comp.responses);
        target.security_schemes.extend(comp.security_schemes);
    }
    for (path, item) in &mut doc.paths.paths {
        let slug = path.trim_start_matches('/').replace(['/', '{', '}'], "_");
        for (method, op) in [
            ("get", &mut item.get),
            ("post", &mut item.post),
            ("put", &mut item.put),
            ("patch", &mut item.patch),
            ("delete", &mut item.delete),
        ] {
            if let Some(operation) = op.as_mut() {
                operation.operation_id = Some(format!("{method}_{slug}"));
            }
        }
    }
    doc
}

pub fn build_spec_json() -> Vec<u8> {
    serde_json::to_vec_pretty(&build_openapi()).expect("OpenAPI spec serialization must succeed")
}

static CACHED_SPEC: OnceLock<Bytes> = OnceLock::new();

pub async fn spec() -> Response {
    let bytes = CACHED_SPEC
        .get_or_init(|| Bytes::from(build_spec_json()))
        .clone();

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, HeaderValue::from_static("application/json"))
        .header(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=300"))
        .body(Body::from(bytes))
        .expect("valid OpenAPI response")
}
