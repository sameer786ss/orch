DROP TABLE IF EXISTS pending_deletions;

ALTER TABLE sessions
    DROP COLUMN IF EXISTS run_status,
    DROP COLUMN IF EXISTS run_id,
    DROP COLUMN IF EXISTS run_heartbeat,
    DROP COLUMN IF EXISTS cancel_requested;
