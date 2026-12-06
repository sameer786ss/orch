CREATE TABLE IF NOT EXISTS verified_users (
    user_id TEXT PRIMARY KEY,
    phone_hash TEXT NOT NULL UNIQUE,
    created_at BIGINT NOT NULL
);
