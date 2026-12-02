#[cfg(feature = "ws")]
pub mod auth;
#[cfg(feature = "ws")]
pub mod dictation;
pub mod error;
pub mod terminal_vt;

#[cfg(feature = "uniffi")]
uniffi::setup_scaffolding!();
