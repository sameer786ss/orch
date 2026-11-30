pub mod desktop;
pub mod events;
pub mod models;
pub mod reducer;

#[cfg(feature = "uniffi")]
uniffi::setup_scaffolding!();
