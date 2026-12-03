pub const DEFAULT_MAX_TURNS: usize = 100;
pub const DEFAULT_TOOL_CONCURRENCY: usize = 4;
pub const MAX_ATTACHMENT_SOURCE_BYTES: u64 = 20 * 1024 * 1024;
pub const CLOUD_MAX_ATTACHMENT_TOTAL_BYTES: usize = 20 * 1024 * 1024;
pub const CLOUD_WORKSPACE_PREFIX: &str = "cloud://";
pub const CLOUD_SCRATCH_WORKSPACE: &str = "cloud://scratch";
pub const MAX_TOOL_OUTPUT_CHARS: usize = 48_000;
pub const MAX_VIEW_TOOL_OUTPUT_CHARS: usize = 16_000;
pub const COMPACTION_TRIGGER_PERCENT: u64 = 80;
pub const COMPACTION_KEEP_RECENT_TOKENS: usize = 24_000;
pub const COMPACTION_SUMMARY_TOKENS: u64 = 10_000;
pub const STREAM_CHUNK_TIMEOUT_SECS: u64 = 360;
pub const TOOL_EXECUTION_TIMEOUT_SECS: u64 = 1_800;
pub const MAX_DIR_ENTRIES: usize = 5_000;
pub const SESSION_ID_MAX_LEN: usize = 64;
pub const STREAM_KEEPALIVE_SECS: u64 = 15;
pub const SUBSCRIBER_CHANNEL_CAPACITY: usize = 256;
pub const HEARTBEAT_SECS: u64 = 10;
pub const FINISHED_RUN_TTL_SECS: u64 = 120;

pub const SKIP_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    ".git",
    ".next",
    ".turbo",
    "coverage",
    "__pycache__",
    ".venv",
    "venv",
    ".cache",
    ".orch_uploads",
];

pub fn is_cloud_workspace(workspace: &str) -> bool {
    workspace.trim().starts_with(CLOUD_WORKSPACE_PREFIX)
}

pub fn compaction_trigger_tokens(context_window: u64) -> u64 {
    context_window.saturating_mul(COMPACTION_TRIGGER_PERCENT) / 100
}
