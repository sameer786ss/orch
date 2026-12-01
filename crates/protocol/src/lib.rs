pub mod events;
pub mod models;
pub mod views;

#[cfg(feature = "uniffi")]
uniffi::setup_scaffolding!();
