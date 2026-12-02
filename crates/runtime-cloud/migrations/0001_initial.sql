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
    repo_url TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    next_seq BIGINT NOT NULL DEFAULT 1,
    rev BIGINT NOT NULL DEFAULT 0,
    snapshot_lz4 BYTEA,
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

ALTER TABLE sessions ALTER COLUMN snapshot_lz4 SET STORAGE EXTERNAL;

CREATE INDEX IF NOT EXISTS idx_sessions_user_updated
    ON sessions (user_id, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_sessions_user_ws_updated
    ON sessions (user_id, workspace_uri, updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS session_records (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    seq BIGINT NOT NULL,
    ts_ms BIGINT NOT NULL DEFAULT 0,
    event_json TEXT NOT NULL,
    PRIMARY KEY (session_id, seq)
);

ALTER TABLE session_records ALTER COLUMN event_json SET STORAGE EXTENDED;
ALTER TABLE session_records ALTER COLUMN event_json SET COMPRESSION lz4;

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

CREATE OR REPLACE FUNCTION orch_commit_step(
    p_session_id TEXT,
    p_idempotency_key TEXT,
    p_payloads TEXT[],
    p_context_tokens BIGINT,
    p_input_delta BIGINT,
    p_output_delta BIGINT,
    p_cached_delta BIGINT,
    p_reasoning_delta BIGINT,
    p_snapshot_lz4 BYTEA,
    p_now_ms BIGINT,
    p_release_run_id TEXT
)
RETURNS TABLE(rev BIGINT, last_seq BIGINT, start_seq BIGINT, was_existing BOOLEAN)
LANGUAGE plpgsql
AS $$
DECLARE
    v_event_count BIGINT := COALESCE(array_length(p_payloads, 1), 0);
    v_existing_last_seq BIGINT;
    v_existing_rev BIGINT;
    v_start_seq BIGINT;
    v_last_seq BIGINT;
    v_rev BIGINT;
BEGIN
    IF p_idempotency_key IS NOT NULL THEN
        SELECT k.last_seq, s.rev
          INTO v_existing_last_seq, v_existing_rev
          FROM idempotency_keys k
          JOIN sessions s ON s.id = k.session_id
         WHERE k.session_id = p_session_id
           AND k.key = p_idempotency_key;

        IF FOUND THEN
            IF p_release_run_id IS NOT NULL THEN
                UPDATE sessions
                   SET run_status = 'idle',
                       run_id = '',
                       cancel_requested = FALSE,
                       updated_at = p_now_ms
                 WHERE id = p_session_id AND run_id = p_release_run_id;
            END IF;
            RETURN QUERY SELECT v_existing_rev, v_existing_last_seq, 0::BIGINT, TRUE;
            RETURN;
        END IF;
    END IF;

    UPDATE sessions
       SET next_seq = next_seq + v_event_count,
           context_tokens = COALESCE(p_context_tokens, context_tokens),
           input_tokens = input_tokens + p_input_delta,
           output_tokens = output_tokens + p_output_delta,
           cached_tokens = cached_tokens + p_cached_delta,
           reasoning_tokens = reasoning_tokens + p_reasoning_delta,
           rev = CASE
               WHEN p_snapshot_lz4 IS NOT NULL THEN sessions.rev + 1
               ELSE sessions.rev
           END,
           snapshot_lz4 = COALESCE(p_snapshot_lz4, snapshot_lz4),
           run_status = CASE
               WHEN p_release_run_id IS NOT NULL AND run_id = p_release_run_id THEN 'idle'
               ELSE run_status
           END,
           run_id = CASE
               WHEN p_release_run_id IS NOT NULL AND run_id = p_release_run_id THEN ''
               ELSE run_id
           END,
           cancel_requested = CASE
               WHEN p_release_run_id IS NOT NULL AND run_id = p_release_run_id THEN FALSE
               ELSE cancel_requested
           END,
           updated_at = p_now_ms
     WHERE id = p_session_id
    RETURNING next_seq - v_event_count, GREATEST(next_seq - 1, 0), sessions.rev
      INTO v_start_seq, v_last_seq, v_rev;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF v_event_count > 0 THEN
        INSERT INTO session_records (session_id, seq, ts_ms, event_json)
        SELECT p_session_id, v_start_seq + t.idx - 1, p_now_ms, t.elem
          FROM UNNEST(p_payloads) WITH ORDINALITY AS t(elem, idx)
        ON CONFLICT (session_id, seq) DO UPDATE SET event_json = EXCLUDED.event_json;
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO idempotency_keys (session_id, key, run_id, last_seq, created_at)
        VALUES (p_session_id, p_idempotency_key, COALESCE(p_release_run_id, ''), v_last_seq, p_now_ms)
        ON CONFLICT (session_id, key) DO NOTHING;
    END IF;

    RETURN QUERY SELECT v_rev, v_last_seq, v_start_seq, FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION orch_commit_compaction(
    p_session_id TEXT,
    p_expected_rev BIGINT,
    p_context_tokens BIGINT,
    p_snapshot_lz4 BYTEA,
    p_payloads TEXT[],
    p_now_ms BIGINT
)
RETURNS TABLE(start_seq BIGINT, next_seq BIGINT, new_rev BIGINT)
LANGUAGE plpgsql
AS $$
DECLARE
    v_event_count BIGINT := COALESCE(array_length(p_payloads, 1), 0);
    v_start_seq BIGINT;
    v_next_seq BIGINT;
    v_new_rev BIGINT;
BEGIN
    UPDATE sessions
       SET rev = rev + 1,
           snapshot_lz4 = p_snapshot_lz4,
           context_tokens = p_context_tokens,
           next_seq = sessions.next_seq + v_event_count,
           updated_at = p_now_ms
     WHERE id = p_session_id AND rev = p_expected_rev
    RETURNING sessions.next_seq - v_event_count, sessions.next_seq, sessions.rev
      INTO v_start_seq, v_next_seq, v_new_rev;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF v_event_count > 0 THEN
        INSERT INTO session_records (session_id, seq, ts_ms, event_json)
        SELECT p_session_id, v_start_seq + t.idx - 1, p_now_ms, t.elem
          FROM UNNEST(p_payloads) WITH ORDINALITY AS t(elem, idx)
        ON CONFLICT (session_id, seq) DO UPDATE SET event_json = EXCLUDED.event_json;
    END IF;

    RETURN QUERY SELECT v_start_seq, v_next_seq, v_new_rev;
END;
$$;
