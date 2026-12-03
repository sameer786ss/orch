CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    workspace_uri TEXT NOT NULL,
    repo_url TEXT NOT NULL DEFAULT '',
    repo_dir TEXT NOT NULL DEFAULT '',
    is_private BOOLEAN NOT NULL DEFAULT FALSE,
    sandbox_id TEXT NOT NULL DEFAULT '',
    domain TEXT NOT NULL DEFAULT '',
    envd_access_token TEXT NOT NULL DEFAULT '',
    repo_ready BOOLEAN NOT NULL DEFAULT FALSE,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    UNIQUE (user_id, workspace_uri)
);

CREATE INDEX IF NOT EXISTS idx_projects_user_updated
    ON projects (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    workspace_uri TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    updated_at BIGINT NOT NULL,
    context_tokens BIGINT NOT NULL DEFAULT 0,
    input_tokens BIGINT NOT NULL DEFAULT 0,
    output_tokens BIGINT NOT NULL DEFAULT 0,
    cached_tokens BIGINT NOT NULL DEFAULT 0,
    reasoning_tokens BIGINT NOT NULL DEFAULT 0,
    run_status TEXT NOT NULL DEFAULT 'idle',
    run_id TEXT NOT NULL DEFAULT '',
    run_heartbeat BIGINT NOT NULL DEFAULT 0,
    cancel_requested BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_updated
    ON sessions (user_id, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_sessions_user_ws_updated
    ON sessions (user_id, workspace_uri, updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS idempotency_keys (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    run_id TEXT NOT NULL DEFAULT '',
    last_seq BIGINT NOT NULL,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (session_id, key)
);

CREATE TABLE IF NOT EXISTS blobs (
    blob_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes BIGINT NOT NULL,
    name TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    r2_key TEXT NOT NULL,
    created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_blobs_user_sha256
    ON blobs (user_id, sha256);

CREATE TABLE IF NOT EXISTS pending_deletions (
    id BIGSERIAL PRIMARY KEY,
    prefix TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_retry_at BIGINT NOT NULL,
    created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pending_deletions_retry
    ON pending_deletions (next_retry_at);

CREATE TABLE IF NOT EXISTS budget (
    user_id TEXT PRIMARY KEY,
    cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    limit_usd DOUBLE PRECISION NOT NULL DEFAULT 20.0,
    period TEXT NOT NULL
);
