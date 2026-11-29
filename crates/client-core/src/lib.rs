#[cfg(target_os = "android")]
mod android;
pub mod error;
#[cfg(feature = "uniffi")]
pub mod ffi;
pub mod http;
pub mod reducer;

#[cfg(feature = "uniffi")]
uniffi::setup_scaffolding!();
