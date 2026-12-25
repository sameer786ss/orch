#[cfg(not(target_arch = "wasm32"))]
uniffi::setup_scaffolding!();

pub mod approvals;
pub mod attachments;
pub mod files;
pub mod format;
pub mod models;
pub mod pkce;
pub mod timeline;

#[cfg(not(target_arch = "wasm32"))]
pub mod auth_http;
#[cfg(not(target_arch = "wasm32"))]
pub mod client;
#[cfg(target_arch = "wasm32")]
pub mod wasm;
