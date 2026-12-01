#[cfg(target_os = "android")]
mod android;
pub mod error;
#[cfg(all(feature = "uniffi", not(target_arch = "wasm32")))]
pub mod ffi;
#[cfg(not(target_arch = "wasm32"))]
pub mod http;
pub mod reducer;
#[cfg(not(target_arch = "wasm32"))]
pub mod terminal;
#[cfg(feature = "wasm")]
pub mod wasm;

#[cfg(all(feature = "uniffi", not(target_arch = "wasm32")))]
uniffi::setup_scaffolding!();
