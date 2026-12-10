pub const AUTH_CALLBACK_URI: &str = "orch://auth-callback";
pub const WEB_BASE_URL: &str = "https://orch.live";
pub const TOKEN_REFRESH_SKEW_SECS: i64 = 600;
pub const SIGN_IN_WINDOW_SECS: u64 = 600;
pub const DICTATION_TARGET_SAMPLE_RATE: u32 = 16_000;

pub fn gcp_functions_url() -> &'static str {
    env!("GCP_FUNCTIONS_URL")
}

pub fn sentry_dsn() -> &'static str {
    env!("SENTRY_DSN")
}
