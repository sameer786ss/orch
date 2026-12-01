use std::sync::LazyLock;

pub const AUTH_CALLBACK_URI: &str = "orch://auth-callback";
pub const WEB_BASE_URL: &str = "https://orch.live";
pub const TOKEN_REFRESH_CHECK_INTERVAL_SECS: u64 = 60;
pub const TOKEN_REFRESH_SKEW_SECS: i64 = 600;
pub const SIGN_IN_WINDOW_SECS: u64 = 600;
pub const AUTH_REQUEST_TIMEOUT_SECS: u64 = 15;
pub const DICTATION_TARGET_SAMPLE_RATE: u32 = 16_000;

fn resolve_env(var: &'static str, compiled: Option<&'static str>, trim_slash: bool) -> String {
    let normalize = |s: &str| {
        let t = s.trim();
        let t = if trim_slash { t.trim_end_matches('/') } else { t };
        t.to_string()
    };
    std::env::var(var)
        .ok()
        .map(|s| normalize(&s))
        .filter(|s| !s.is_empty())
        .or_else(|| compiled.map(normalize).filter(|s| !s.is_empty()))
        .unwrap_or_default()
}

pub fn gcp_functions_url() -> &'static str {
    static URL: LazyLock<String> =
        LazyLock::new(|| resolve_env("GCP_FUNCTIONS_URL", option_env!("GCP_FUNCTIONS_URL"), true));
    URL.as_str()
}

pub fn firebase_api_key() -> &'static str {
    static KEY: LazyLock<String> =
        LazyLock::new(|| resolve_env("FIREBASE_API_KEY", option_env!("FIREBASE_API_KEY"), false));
    KEY.as_str()
}

pub fn sentry_dsn() -> &'static str {
    static DSN: LazyLock<String> =
        LazyLock::new(|| resolve_env("SENTRY_DSN", option_env!("SENTRY_DSN"), false));
    DSN.as_str()
}
