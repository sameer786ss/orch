use crate::runtime::{E2bConfig, R2Config};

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
    pub nvidia: NvidiaConfig,
    pub composio: ComposioConfig,
    pub utility: UtilityConfig,
}

pub struct UtilityConfig {
    pub api_keys: Vec<String>,
}

pub struct VertexConfig {
    pub project_id: String,
}

pub struct NvidiaConfig {
    pub api_key: String,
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

fn api_keys_var(key: &str) -> Vec<String> {
    let raw = var(key);
    let keys: Vec<String> = raw
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    assert!(!keys.is_empty(), "{key} must contain at least one API key");
    keys
}

impl Config {
    pub fn from_env() -> Self {
        let project_id = var("VERTEX_PROJECT_ID");
        Self {
            port: var("PORT").parse().expect("PORT must be a valid port number"),
            project_id: project_id.clone(),
            firebase_api_key: var("FIREBASE_API_KEY"),
            database_url: var("DATABASE_URL"),
            tavily_api_key: var("TAVILY_API_KEY"),
            assemblyai_api_key: var("ASSEMBLYAI_API_KEY"),
            e2b: E2bConfig {
                api_key: var("E2B_API_KEY"),
                template_id: var("E2B_TEMPLATE_ID"),
            },
            r2: R2Config {
                endpoint: var("R2_ENDPOINT").trim_end_matches('/').to_string(),
                access_key_id: var("R2_ACCESS_KEY_ID"),
                secret_access_key: var("R2_SECRET_ACCESS_KEY"),
                bucket: var("R2_BUCKET"),
            },
            vertex: VertexConfig { project_id },
            nvidia: NvidiaConfig {
                api_key: var("NVIDIA_API_KEY"),
            },
            composio: ComposioConfig {
                api_key: var("COMPOSIO_API_KEY"),
                callback_url: var("COMPOSIO_CALLBACK_URL"),
            },
            utility: UtilityConfig {
                api_keys: api_keys_var("GEMINI_API_KEYS"),
            },
        }
    }
}

pub const GCP_METADATA_TOKEN_URL: &str =
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
pub const FIREBASE_SECURETOKEN_URL: &str = "https://securetoken.googleapis.com/v1/token";
pub const FIREBASE_ACCOUNTS_LOOKUP_URL: &str =
    "https://identitytoolkit.googleapis.com/v1/accounts:lookup";
pub const FIREBASE_ACCOUNTS_DELETE_URL: &str =
    "https://identitytoolkit.googleapis.com/v1/accounts:delete";
pub const TAVILY_MCP_URL: &str = "https://mcp.tavily.com/mcp";
pub const COMPOSIO_API_BASE: &str = "https://backend.composio.dev/api/v3.1";
pub const NVIDIA_OPENAI_BASE: &str = "https://integrate.api.nvidia.com/v1";
pub const GEMINI_API_BASE: &str = "https://generativelanguage.googleapis.com";

pub use orch_core::config::UTILITY_MODEL;

pub const DEFAULT_BUDGET_LIMIT_USD: f64 = 20.0;
pub const BUDGET_CACHE_TTL_SECS: u64 = 300;
pub const BUDGET_CACHE_CAPACITY: u64 = 2000;
pub const VERIFIED_USER_CACHE_TTL_SECS: u64 = 86_400;
pub const VERIFIED_USER_CACHE_CAPACITY: u64 = 4096;

pub const HTTP_CONNECT_TIMEOUT_SECS: u64 = 15;
pub const HTTP_REQUEST_TIMEOUT_SECS: u64 = 120;
pub const UPSTREAM_OPEN_TIMEOUT_SECS: u64 = 60;
pub const SHUTDOWN_GRACE_SECS: u64 = 25;

pub const DEFAULT_BODY_LIMIT_BYTES: usize = 1024 * 1024;
pub const LARGE_BODY_LIMIT_BYTES: usize = 64 * 1024 * 1024;

pub const STREAM_IDLE_TIMEOUT_SECS: u64 = 1800;
pub const MAX_STREAM_BUFFER_BYTES: usize = 32 * 1024 * 1024;
