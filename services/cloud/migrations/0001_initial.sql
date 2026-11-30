CREATE TABLE IF NOT EXISTS orch_cloud_workspaces (
    doc_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    workspace_uri TEXT NOT NULL,
    repo_url TEXT NOT NULL,
    repo_dir TEXT NOT NULL,
    is_private BOOLEAN NOT NULL DEFAULT FALSE,
    sandbox_id TEXT NOT NULL DEFAULT '',
    domain TEXT NOT NULL DEFAULT '',
    envd_access_token TEXT NOT NULL DEFAULT '',
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orch_cloud_workspaces_user_updated
    ON orch_cloud_workspaces (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS orch_github_accounts (
    user_id TEXT PRIMARY KEY,
    github_id TEXT NOT NULL,
    login TEXT NOT NULL,
    name TEXT NOT NULL,
    avatar_url TEXT NOT NULL,
    email TEXT NOT NULL,
    token_ciphertext TEXT NOT NULL,
    updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS orch_oauth_states (
    state TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    expires_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS orch_cloud_sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    workspace_path TEXT NOT NULL,
    user_id TEXT NOT NULL,
    repo_url TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT '',
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    next_seq BIGINT NOT NULL DEFAULT 1,
    checkpoint_rev BIGINT NOT NULL DEFAULT 0,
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

CREATE INDEX IF NOT EXISTS idx_orch_cloud_sessions_user_updated
    ON orch_cloud_sessions (user_id, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_orch_cloud_sessions_user_ws_updated
    ON orch_cloud_sessions (user_id, workspace_path, updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS orch_cloud_session_entries (
    session_id TEXT NOT NULL REFERENCES orch_cloud_sessions(id) ON DELETE CASCADE,
    seq BIGINT NOT NULL,
    record TEXT NOT NULL,
    PRIMARY KEY (session_id, seq)
);

CREATE TABLE IF NOT EXISTS orch_cloud_step_commits (
    session_id TEXT NOT NULL REFERENCES orch_cloud_sessions(id) ON DELETE CASCADE,
    idempotency_key TEXT NOT NULL,
    rev BIGINT NOT NULL,
    last_seq BIGINT NOT NULL,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (session_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS orch_cloud_blobs (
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

CREATE INDEX IF NOT EXISTS idx_orch_cloud_blobs_user_sha256
    ON orch_cloud_blobs (user_id, sha256);

CREATE TABLE IF NOT EXISTS orch_pending_deletions (
    id BIGSERIAL PRIMARY KEY,
    prefix TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_retry_at BIGINT NOT NULL,
    created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orch_pending_deletions_retry
    ON orch_pending_deletions (next_retry_at);

CREATE TABLE IF NOT EXISTS budget (
    user_id TEXT PRIMARY KEY,
    cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    limit_usd DOUBLE PRECISION NOT NULL DEFAULT 20.0,
    period TEXT NOT NULL
);
