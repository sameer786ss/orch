pub mod auth;
#[cfg(feature = "ws")]
pub mod dictation;
pub mod error;
#[cfg(feature = "uniffi")]
pub mod ffi;
pub mod reducer;
#[cfg(feature = "ws")]
pub mod terminal;
pub mod terminal_vt;

#[cfg(feature = "uniffi")]
uniffi::setup_scaffolding!();
