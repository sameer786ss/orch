pub mod constants;
pub mod errors;
pub mod openapi;
pub mod schemas;
pub mod tool_display;
pub mod types;
pub mod view;

pub use constants::*;
pub use errors::*;
pub use openapi::*;
pub use schemas::*;
pub use tool_display::*;
pub use types::*;
pub use view::*;

/// Time-ordered unique identifier with a type prefix, e.g. `thr_0190f5...`.
#[must_use]
pub fn new_id(prefix: &str) -> String {
    format!("{prefix}_{}", uuid::Uuid::now_v7().simple())
}
