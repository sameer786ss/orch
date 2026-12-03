use orch_runtime_cloud::{E2bConfig, R2Config};

pub struct Config {
    pub port: u16,
    pub project_id: String,
    pub firebase_api_key: String,
    pub database_url: String,
    pub tavily_api_key: String,
    pub assemblyai_api_key: String,
    pub e2b: E2bConfig,
    pub r2: R2Config,
    pub vertex: VertexConfig,
    pub composio: ComposioConfig,
    pub utility: UtilityConfig,
}

pub struct UtilityConfig {
    pub api_keys: Vec<String>,
    pub base_url: String,
}

pub struct VertexConfig {
    pub project_id: String,
    pub access_token: Option<String>,
}

pub struct ComposioConfig {
    pub api_key: String,
    pub callback_url: String,
}

fn var(key: &str) -> String {
    match std::env::var(key) {
        Ok(value) if !value.trim().is_empty() => value.trim().to_string(),
        _ => panic!("{key} must be set"),
    }
}

fn optional_var(key: &str, default: &str) -> String {
    match std::env::var(key) {
        Ok(value) if !value.trim().is_empty() => value.trim().to_string(),
        _ => default.to_string(),
    }
}

fn api_keys_var(plural: &str, singular: &str) -> Vec<String> {
    let raw = std::env::var(plural)
        .ok()
        .filter(|v| !v.trim().is_empty())
        .or_else(|| std::env::var(singular).ok().filter(|v| !v.trim().is_empty()))
        .unwrap_or_else(|| panic!("{plural} or {singular} must be set"));
    let trimmed = raw.trim();
    let keys: Vec<String> = if trimmed.starts_with('[') {
        serde_json::from_str(trimmed)
            .unwrap_or_else(|error| panic!("{plural}/{singular} must be valid JSON: {error}"))
    } else {
        trimmed
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect()
    };
    assert!(
        !keys.is_empty(),
        "{plural} or {singular} must contain at least one API key"
    );
    keys
}

impl Config {
    pub fn from_env() -> Self {
        Self {
            port: var("PORT").parse().expect("PORT must be a valid port number"),
            project_id: var("VERTEX_PROJECT_ID"),
            firebase_api_key: var("FIREBASE_API_KEY"),
            database_url: var("DATABASE_URL"),
            tavily_api_key: var("TAVILY_API_KEY"),
            assemblyai_api_key: var("ASSEMBLYAI_API_KEY"),
            e2b: E2bConfig {
                api_key: var("E2B_API_KEY"),
                template_id: var("E2B_TEMPLATE_ID"),
                domain: optional_var("E2B_DOMAIN", "e2b.app"),
            },
            r2: R2Config {
                endpoint: var("R2_ENDPOINT").trim_end_matches('/').to_string(),
                access_key_id: var("R2_ACCESS_KEY_ID"),
                secret_access_key: var("R2_SECRET_ACCESS_KEY"),
                bucket: var("R2_BUCKET"),
            },
            vertex: VertexConfig {
                project_id: var("VERTEX_PROJECT_ID"),
                access_token: std::env::var("VERTEX_ACCESS_TOKEN")
                    .ok()
                    .map(|v| v.trim().to_string())
                    .filter(|v| !v.is_empty()),
            },
            composio: ComposioConfig {
                api_key: var("COMPOSIO_API_KEY"),
                callback_url: var("COMPOSIO_CALLBACK_URL"),
            },
            utility: UtilityConfig {
                api_keys: api_keys_var("GEMINI_API_KEYS", "GEMINI_API_KEY"),
                base_url: optional_var(
                    "GEMINI_OPENAI_BASE_URL",
                    "https://generativelanguage.googleapis.com/v1beta/openai",
                )
                .trim_end_matches('/')
                .to_string(),
            },
        }
    }
}

pub const GOOGLE_CERTS_URL: &str =
    "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
pub const GCP_METADATA_TOKEN_URL: &str =
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
pub const FIREBASE_SECURETOKEN_URL: &str = "https://securetoken.googleapis.com/v1/token";
pub const FIREBASE_ACCOUNTS_LOOKUP_URL: &str =
    "https://identitytoolkit.googleapis.com/v1/accounts:lookup";
pub const TAVILY_SEARCH_URL: &str = "https://api.tavily.com/search";
pub const COMPOSIO_API_BASE: &str = "https://backend.composio.dev/api/v3.1";

pub const UTILITY_MODEL: &str = "gemini-3.5-flash-lite";
pub const UTILITY_INPUT_PER_MTOK_USD: f64 = 0.25;
pub const UTILITY_OUTPUT_PER_MTOK_USD: f64 = 1.50;
pub const TAVILY_SEARCH_COST_USD: f64 = 0.005;
pub const TRANSCRIBE_MIN_COST_USD: f64 = 0.0001;

pub const DEFAULT_BUDGET_LIMIT_USD: f64 = 20.0;
pub const BUDGET_CACHE_TTL_SECS: u64 = 30;

pub const AUTH_CACHE_TTL_SECS: u64 = 300;
pub const AUTH_CACHE_CAPACITY: u64 = 2000;

pub const HTTP_CONNECT_TIMEOUT_SECS: u64 = 15;
pub const HTTP_REQUEST_TIMEOUT_SECS: u64 = 120;
pub const UPSTREAM_OPEN_TIMEOUT_SECS: u64 = 60;
pub const SHUTDOWN_GRACE_SECS: u64 = 25;

pub const DEFAULT_BODY_LIMIT_BYTES: usize = 1024 * 1024;
pub const LARGE_BODY_LIMIT_BYTES: usize = 64 * 1024 * 1024;

pub const TITLE_PROMPT: &str = "Generate a concise, 3 to 6 word title summarizing this user prompt. Do not use quotes or punctuation.\n\nUser prompt: ";
pub const TITLE_PROMPT_MAX_CHARS: usize = 2000;
pub const TITLE_MAX_OUTPUT_TOKENS: u64 = 64;
pub const SUMMARIZE_DEFAULT_MAX_TOKENS: u64 = 8000;

pub const STREAM_IDLE_TIMEOUT_SECS: u64 = 1800;
pub const MAX_STREAM_BUFFER_BYTES: usize = 32 * 1024 * 1024;
