CREATE TABLE workspaces (
    user_id TEXT NOT NULL,
    workspace_uri TEXT NOT NULL,
    label TEXT NOT NULL,
    repo_url TEXT,
    sandbox_id TEXT,
    last_used_at TEXT NOT NULL,
    PRIMARY KEY (user_id, workspace_uri)
);

CREATE TABLE threads (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    auto_title BOOLEAN NOT NULL,
    workspace_uri TEXT NOT NULL,
    model_id TEXT NOT NULL,
    thinking_level TEXT NOT NULL,
    last_prompt_tokens BIGINT NOT NULL DEFAULT 0,
    summary TEXT,
    summary_up_to_seq BIGINT NOT NULL DEFAULT 0,
    task_status_json JSONB,
    next_block_seq BIGINT NOT NULL DEFAULT 0,
    next_message_seq BIGINT NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id, workspace_uri) REFERENCES workspaces (user_id, workspace_uri) ON DELETE CASCADE
);
CREATE INDEX idx_threads_user_updated ON threads (user_id, updated_at DESC);
CREATE INDEX idx_threads_workspace ON threads (user_id, workspace_uri);

CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    error_message TEXT
);
CREATE INDEX idx_runs_thread ON runs (thread_id);
CREATE UNIQUE INDEX uq_runs_thread_active ON runs (thread_id)
    WHERE status IN ('running', 'waiting_interaction');

CREATE TABLE timeline_blocks (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    run_id TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    seq BIGINT NOT NULL,
    kind TEXT NOT NULL,
    payload_json JSONB NOT NULL,
    started_at BIGINT NOT NULL,
    finished_at BIGINT
);
CREATE UNIQUE INDEX uq_blocks_thread_seq ON timeline_blocks (thread_id, seq);
CREATE INDEX idx_blocks_run ON timeline_blocks (run_id);

CREATE TABLE llm_messages (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    seq BIGINT NOT NULL,
    role TEXT NOT NULL,
    message_json JSONB NOT NULL,
    created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_llm_thread_seq ON llm_messages (thread_id, seq);

CREATE TABLE interactions (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    payload_json JSONB NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX idx_interactions_thread_status ON interactions (thread_id, status);
CREATE INDEX idx_interactions_run_pending ON interactions (run_id) WHERE status = 'pending';

CREATE TABLE tool_policies (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    workspace_uri TEXT NOT NULL,
    pattern TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (user_id, workspace_uri, pattern),
    FOREIGN KEY (user_id, workspace_uri) REFERENCES workspaces (user_id, workspace_uri) ON DELETE CASCADE
);

CREATE TABLE verified_users (
    phone_hash TEXT PRIMARY KEY,
    firebase_uid TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
);

CREATE TABLE auth_handoffs (
    code TEXT PRIMARY KEY,
    code_challenge TEXT NOT NULL,
    firebase_uid TEXT NOT NULL,
    expires_at BIGINT NOT NULL
);
CREATE INDEX idx_auth_handoffs_expiry ON auth_handoffs (expires_at);

CREATE TABLE budget_usage (
    user_id TEXT NOT NULL,
    month_start TEXT NOT NULL,
    spent_micro_usd BIGINT NOT NULL DEFAULT 0,
    input_tokens BIGINT NOT NULL DEFAULT 0,
    output_tokens BIGINT NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, month_start)
);

CREATE TABLE push_endpoints (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    fcm_token TEXT,
    web_subscription_json JSONB,
    device_label TEXT,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_push_user ON push_endpoints (user_id, updated_at DESC);
