CREATE TABLE IF NOT EXISTS workspace_sandboxes (
    user_id TEXT NOT NULL,
    workspace_uri TEXT NOT NULL,
    label TEXT NOT NULL,
    repo_url TEXT,
    sandbox_id TEXT,
    last_used_at TEXT NOT NULL,
    PRIMARY KEY (user_id, workspace_uri)
);

CREATE TABLE IF NOT EXISTS threads (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    workspace_uri TEXT NOT NULL,
    workspace_label TEXT NOT NULL,
    model_id TEXT NOT NULL,
    thinking_level TEXT NOT NULL,
    last_prompt_tokens INTEGER NOT NULL DEFAULT 0,
    summary TEXT,
    summary_up_to_seq INTEGER NOT NULL DEFAULT 0,
    task_status_json JSONB,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_threads_user_updated ON threads (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    error_message TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_thread_status ON runs (thread_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS uq_runs_thread_active
    ON runs (thread_id)
    WHERE status IN ('running', 'waiting_interaction');

CREATE TABLE IF NOT EXISTS timeline_blocks (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL,
    payload_json JSONB NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    duration_ms INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_blocks_thread_seq ON timeline_blocks (thread_id, seq);

CREATE TABLE IF NOT EXISTS llm_messages (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    role TEXT NOT NULL,
    message_json JSONB NOT NULL,
    created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_llm_thread_seq ON llm_messages (thread_id, seq);

CREATE TABLE IF NOT EXISTS interactions (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    tool_call_id TEXT NOT NULL,
    payload_json JSONB NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_interactions_thread_status ON interactions (thread_id, status);

CREATE TABLE IF NOT EXISTS tool_policies (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    workspace_uri TEXT,
    tool_name TEXT NOT NULL,
    pattern TEXT NOT NULL,
    decision TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_policies_user ON tool_policies (user_id);

CREATE TABLE IF NOT EXISTS verified_users (
    phone_hash TEXT PRIMARY KEY,
    firebase_uid TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_handoffs (
    code TEXT PRIMARY KEY,
    code_challenge TEXT NOT NULL,
    firebase_uid TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS budget_usage (
    user_id TEXT NOT NULL,
    month_start TEXT NOT NULL,
    spent_usd NUMERIC(14, 6) NOT NULL DEFAULT 0,
    input_tokens BIGINT NOT NULL DEFAULT 0,
    output_tokens BIGINT NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, month_start)
);

CREATE TABLE IF NOT EXISTS push_endpoints (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    fcm_token TEXT,
    web_subscription_json JSONB,
    device_label TEXT,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_endpoints (user_id);
