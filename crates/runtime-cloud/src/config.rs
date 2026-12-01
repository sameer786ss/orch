#[derive(Debug, Clone)]
pub struct R2Config {
    pub endpoint: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    pub bucket: String,
}

#[derive(Debug, Clone)]
pub struct E2bConfig {
    pub api_key: String,
    pub template_id: String,
    pub domain: String,
}

pub const E2B_API_BASE: &str = "https://api.e2b.app";
pub const E2B_ENVD_PORT: u16 = 49983;
pub const E2B_IDLE_PAUSE_SECS: u64 = 40;
pub const E2B_REQUEST_TIMEOUT_SECS: u64 = 60;
pub const E2B_SANDBOX_TIMEOUT_SECS: u64 = 3600;

pub const DB_MAX_CONNECTIONS: u32 = 16;
pub const DB_ACQUIRE_TIMEOUT_SECS: u64 = 15;
pub const DELETION_SWEEP_INTERVAL_SECS: u64 = 30;

pub const RUN_LEASE_SECS: i64 = 90;
pub const SESSION_PAGE_SIZE: usize = 300;
pub const MAX_SESSIONS_LIMIT: usize = 200;
pub const FILE_INDEX_CACHE_TTL_SECS: u64 = 30;
pub const MAX_SANDBOX_LEASES_PER_USER: usize = 4;
pub const MAX_SANDBOX_LEASES_TOTAL: usize = 16;

pub const WORKSPACE_ROOT: &str = "/home/user/workspace";
pub const UPLOAD_DIR: &str = "/home/user/uploads";
pub const MAX_TEXT_PREVIEW_BYTES: usize = 512 * 1024;
pub const MAX_BINARY_PREVIEW_BYTES: u64 = 16 * 1024 * 1024;
pub const FILE_LIST_MAX_LIMIT: usize = 2000;
