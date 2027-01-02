CREATE TABLE thread_file_baselines (
    thread_id TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    base_content TEXT NOT NULL,
    latest_content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (thread_id, path)
);
