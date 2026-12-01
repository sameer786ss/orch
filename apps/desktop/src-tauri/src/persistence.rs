use std::path::Path;

use async_trait::async_trait;
use orch_protocol::events::SessionPageResponse;
use orchharness::backend::SessionStore;
use orchharness::error::{AppError, AppResult};
pub use orchharness::persistence::{
    ChatEvent, CommitAck, CompactionCommit, SessionRecord, SessionRecordPage, SessionSnapshot,
    SessionSummary, StepCommit, TurnUsage,
};
use orchharness::util::now_ms;
use sqlx::sqlite::{
    SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteSynchronous,
};
use sqlx::{Executor, Row};

const SCHEMA: &str = "
 CREATE TABLE IF NOT EXISTS sessions (
     id                    TEXT PRIMARY KEY,
     title                 TEXT,
     workspace_path        TEXT,
     user_id               TEXT,
     created_at            INTEGER NOT NULL,
     updated_at            INTEGER NOT NULL,
     last_context_tokens   INTEGER NOT NULL DEFAULT 0,
     last_input_tokens     INTEGER NOT NULL DEFAULT 0,
     last_output_tokens    INTEGER NOT NULL DEFAULT 0,
     last_cached_tokens    INTEGER NOT NULL DEFAULT 0,
     last_reasoning_tokens INTEGER NOT NULL DEFAULT 0
 );
 CREATE INDEX IF NOT EXISTS idx_sessions_workspace_user
     ON sessions(workspace_path, user_id, updated_at DESC, id DESC);

 CREATE TABLE IF NOT EXISTS session_state (
     session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
     snapshot   TEXT NOT NULL,
     rev        INTEGER NOT NULL DEFAULT 0
 );

 CREATE TABLE IF NOT EXISTS session_entries (
     session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
     seq        INTEGER NOT NULL,
     record     TEXT NOT NULL,
     PRIMARY KEY (session_id, seq)
 );

 CREATE TABLE IF NOT EXISTS committed_steps (
     session_id      TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
     idempotency_key TEXT NOT NULL,
     rev             INTEGER NOT NULL,
     last_seq        INTEGER NOT NULL,
     created_at      INTEGER NOT NULL,
     PRIMARY KEY (session_id, idempotency_key)
 );

 DROP TABLE IF EXISTS reasoning_durations;
 DROP TABLE IF EXISTS work_runs;
";

const SCHEMA_VERSION: i64 = 3;
const POOL_SIZE: u32 = 6;

#[derive(Clone)]
pub struct SqliteMemory {
    pub(crate) pool: SqlitePool,
}

impl SqliteMemory {
    pub fn open(path: &Path) -> AppResult<Self> {
        tauri::async_runtime::block_on(Self::open_async(path))
    }

    pub async fn open_async(path: &Path) -> AppResult<Self> {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .busy_timeout(std::time::Duration::from_secs(10))
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .foreign_keys(true);

        let pool = SqlitePoolOptions::new()
            .max_connections(POOL_SIZE)
            .connect_with(options)
            .await
            .map_err(sql_err)?;

        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&pool)
            .await
            .map_err(sql_err)?;

        if version < SCHEMA_VERSION {
            pool.execute(SCHEMA).await.map_err(sql_err)?;
            let session_cols = sqlx::query("PRAGMA table_info(sessions)")
                .fetch_all(&pool)
                .await
                .map_err(sql_err)?
                .into_iter()
                .map(|row| row.get::<String, _>("name"))
                .collect::<std::collections::HashSet<_>>();
            for (column, ddl) in [
                ("last_input_tokens", "INTEGER NOT NULL DEFAULT 0"),
                ("last_output_tokens", "INTEGER NOT NULL DEFAULT 0"),
                ("last_cached_tokens", "INTEGER NOT NULL DEFAULT 0"),
                ("last_reasoning_tokens", "INTEGER NOT NULL DEFAULT 0"),
            ] {
                if !session_cols.contains(column) {
                    pool.execute(format!("ALTER TABLE sessions ADD COLUMN {column} {ddl}").as_str())
                        .await
                        .map_err(sql_err)?;
                }
            }
            let state_cols = sqlx::query("PRAGMA table_info(session_state)")
                .fetch_all(&pool)
                .await
                .map_err(sql_err)?
                .into_iter()
                .map(|row| row.get::<String, _>("name"))
                .collect::<std::collections::HashSet<_>>();
            if !state_cols.contains("rev") {
                pool.execute("ALTER TABLE session_state ADD COLUMN rev INTEGER NOT NULL DEFAULT 0")
                    .await
                    .map_err(sql_err)?;
            }
            pool.execute(format!("PRAGMA user_version = {SCHEMA_VERSION}").as_str())
                .await
                .map_err(sql_err)?;
        }

        Ok(Self { pool })
    }

    pub async fn touch_session(
        &self,
        session_id: &str,
        workspace_path: &str,
        user_id: &str,
    ) -> AppResult<()> {
        let now = now_ms();
        sqlx::query(
            "INSERT INTO sessions (id, workspace_path, user_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?4)
             ON CONFLICT(id) DO UPDATE SET
                 workspace_path = excluded.workspace_path,
                 updated_at = excluded.updated_at
             WHERE sessions.user_id = ?3",
        )
        .bind(session_id)
        .bind(workspace_path)
        .bind(user_id)
        .bind(now)
        .execute(&self.pool)
        .await
        .map_err(sql_err)?;

        Ok(())
    }

    pub async fn list_sessions_page(
        &self,
        workspace_path: &str,
        user_id: &str,
        limit: usize,
        cursor: Option<&str>,
    ) -> AppResult<SessionPageResponse> {
        let capped = limit.clamp(1, 100);
        let fetch_limit = (capped + 1) as i64;
        let parsed_cursor = cursor.and_then(parse_session_cursor);

        let mut rows = if let Some((cursor_ts, cursor_id)) = parsed_cursor {
            sqlx::query(
                "SELECT id, title, workspace_path, updated_at, last_context_tokens,
                        last_input_tokens, last_output_tokens, last_cached_tokens,
                        last_reasoning_tokens
                 FROM sessions
                 WHERE workspace_path = ?1 AND user_id = ?2
                   AND (updated_at < ?3 OR (updated_at = ?3 AND id < ?4))
                 ORDER BY updated_at DESC, id DESC
                 LIMIT ?5",
            )
            .bind(workspace_path)
            .bind(user_id)
            .bind(cursor_ts)
            .bind(cursor_id)
            .bind(fetch_limit)
            .fetch_all(&self.pool)
            .await
            .map_err(sql_err)?
        } else {
            sqlx::query(
                "SELECT id, title, workspace_path, updated_at, last_context_tokens,
                        last_input_tokens, last_output_tokens, last_cached_tokens,
                        last_reasoning_tokens
                 FROM sessions
                 WHERE workspace_path = ?1 AND user_id = ?2
                 ORDER BY updated_at DESC, id DESC
                 LIMIT ?3",
            )
            .bind(workspace_path)
            .bind(user_id)
            .bind(fetch_limit)
            .fetch_all(&self.pool)
            .await
            .map_err(sql_err)?
        };

        let has_more = rows.len() > capped;
        if has_more {
            rows.truncate(capped);
        }

        let sessions: Vec<SessionSummary> = rows
            .into_iter()
            .map(|row| SessionSummary {
                id: row.get(0),
                title: row.get(1),
                workspace_path: row.get(2),
                updated_at: row.get(3),
                context_tokens: row.get(4),
                input_tokens: row.get(5),
                output_tokens: row.get(6),
                cached_tokens: row.get(7),
                reasoning_tokens: row.get(8),
                running: false,
            })
            .collect();

        let next_cursor = if has_more {
            sessions
                .last()
                .map(|last| format!("{}:{}", last.updated_at, last.id))
        } else {
            None
        };

        Ok(SessionPageResponse {
            items: sessions,
            next_cursor,
        })
    }

    pub async fn delete_session(&self, session_id: &str) -> AppResult<()> {
        sqlx::query("DELETE FROM sessions WHERE id = ?1")
            .bind(session_id)
            .execute(&self.pool)
            .await
            .map_err(sql_err)?;

        Ok(())
    }

    pub async fn delete_sessions_for_workspace(
        &self,
        workspace_path: &str,
        user_id: &str,
    ) -> AppResult<()> {
        sqlx::query("DELETE FROM sessions WHERE workspace_path = ?1 AND user_id = ?2")
            .bind(workspace_path)
            .bind(user_id)
            .execute(&self.pool)
            .await
            .map_err(sql_err)?;

        Ok(())
    }

    pub async fn set_session_title(&self, conversation_id: &str, title: &str) -> AppResult<bool> {
        let res = sqlx::query(
            "UPDATE sessions SET title = ?2 WHERE id = ?1 AND (title IS NULL OR title = '')",
        )
        .bind(conversation_id)
        .bind(title)
        .execute(&self.pool)
        .await
        .map_err(sql_err)?;

        Ok(res.rows_affected() > 0)
    }

    pub async fn session_has_title(&self, conversation_id: &str) -> AppResult<bool> {
        let row = sqlx::query(
            "SELECT COUNT(*) FROM sessions WHERE id = ?1 AND title IS NOT NULL AND title != ''",
        )
        .bind(conversation_id)
        .fetch_one(&self.pool)
        .await
        .map_err(sql_err)?;

        let count: i64 = row.get(0);
        Ok(count > 0)
    }

    pub async fn session_owner(&self, conversation_id: &str) -> AppResult<Option<String>> {
        Ok(self.session_meta(conversation_id).await?.flatten())
    }

    pub async fn session_meta(&self, conversation_id: &str) -> AppResult<Option<Option<String>>> {
        let opt_row = sqlx::query("SELECT user_id FROM sessions WHERE id = ?1")
            .bind(conversation_id)
            .fetch_optional(&self.pool)
            .await
            .map_err(sql_err)?;

        Ok(opt_row.map(|row| row.get(0)))
    }
}

fn parse_session_cursor(raw: &str) -> Option<(i64, String)> {
    let (ts_part, id_part) = raw.split_once(':')?;
    let ts = ts_part.parse::<i64>().ok()?;
    if id_part.is_empty() {
        return None;
    }
    Some((ts, id_part.to_string()))
}

#[async_trait]
impl SessionStore for SqliteMemory {
    async fn load_snapshot(&self, session_id: &str) -> AppResult<SessionSnapshot> {
        let row = sqlx::query("SELECT snapshot, rev FROM session_state WHERE session_id = ?1")
            .bind(session_id)
            .fetch_optional(&self.pool)
            .await
            .map_err(sql_err)?;

        let Some(row) = row else {
            return Ok(SessionSnapshot::default());
        };
        let raw: String = row.get(0);
        let rev: i64 = row.get(1);
        let mut snap: SessionSnapshot = serde_json::from_str(&raw)
            .map_err(|e| AppError::other(format!("invalid session snapshot: {e}")))?;
        snap.rev = snap.rev.max(rev.max(0) as u64);
        Ok(snap)
    }

    async fn commit_step(&self, session_id: &str, commit: StepCommit) -> AppResult<CommitAck> {
        let now = now_ms();
        let mut tx = self.pool.begin().await.map_err(sql_err)?;

        if let Some(ref key) = commit.idempotency_key {
            if let Some(existing) = sqlx::query(
                "SELECT rev, last_seq FROM committed_steps WHERE session_id = ?1 AND idempotency_key = ?2",
            )
            .bind(session_id)
            .bind(key)
            .fetch_optional(&mut *tx)
            .await
            .map_err(sql_err)?
            {
                let rev: i64 = existing.get(0);
                let last_seq: i64 = existing.get(1);
                tx.commit().await.map_err(sql_err)?;
                return Ok(CommitAck {
                    rev: rev.max(0) as u64,
                    last_seq,
                });
            }
        }

        let current_seq: i64 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(seq), 0) FROM session_entries WHERE session_id = ?1",
        )
        .bind(session_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(sql_err)?;

        let mut last_seq = current_seq;
        if !commit.events.is_empty() {
            let mut qb: sqlx::QueryBuilder<sqlx::Sqlite> = sqlx::QueryBuilder::new(
                "INSERT INTO session_entries (session_id, seq, record) ",
            );
            let mut rows = Vec::with_capacity(commit.events.len());
            for record in &commit.events {
                last_seq += 1;
                let raw = serde_json::to_string(record)
                    .map_err(|e| AppError::other(format!("serialize history record: {e}")))?;
                rows.push((last_seq, raw));
            }
            qb.push_values(rows, |mut b, (seq, raw)| {
                b.push_bind(session_id).push_bind(seq).push_bind(raw);
            });
            qb.build().execute(&mut *tx).await.map_err(sql_err)?;
        }

        let existing_rev: i64 = sqlx::query_scalar(
            "SELECT COALESCE((SELECT rev FROM session_state WHERE session_id = ?1), 0)",
        )
        .bind(session_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(sql_err)?;

        let mut next_rev = existing_rev.max(0) as u64;
        if let Some(mut snap) = commit.snapshot {
            next_rev = next_rev.saturating_add(1);
            snap.rev = next_rev;
            let json = serde_json::to_string(&snap)
                .map_err(|e| AppError::other(format!("serialize session snapshot: {e}")))?;
            sqlx::query(
                "INSERT INTO session_state (session_id, snapshot, rev)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(session_id) DO UPDATE SET
                     snapshot = excluded.snapshot,
                     rev = excluded.rev",
            )
            .bind(session_id)
            .bind(json)
            .bind(next_rev as i64)
            .execute(&mut *tx)
            .await
            .map_err(sql_err)?;
        }

        if let Some(usage) = commit.usage {
            sqlx::query(
                "UPDATE sessions SET
                     last_context_tokens = ?2,
                     last_input_tokens = last_input_tokens + ?3,
                     last_output_tokens = last_output_tokens + ?4,
                     last_cached_tokens = last_cached_tokens + ?5,
                     last_reasoning_tokens = last_reasoning_tokens + ?6,
                     updated_at = ?7
                 WHERE id = ?1",
            )
            .bind(session_id)
            .bind(to_db_token(usage.context_tokens))
            .bind(to_db_token(usage.input_tokens))
            .bind(to_db_token(usage.output_tokens))
            .bind(to_db_token(usage.cached_tokens))
            .bind(to_db_token(usage.reasoning_tokens))
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(sql_err)?;
        } else if let Some(ctx) = commit.context_tokens {
            sqlx::query(
                "UPDATE sessions SET last_context_tokens = ?2, updated_at = ?3 WHERE id = ?1",
            )
            .bind(session_id)
            .bind(to_db_token(ctx))
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(sql_err)?;
        } else {
            sqlx::query("UPDATE sessions SET updated_at = ?2 WHERE id = ?1")
                .bind(session_id)
                .bind(now)
                .execute(&mut *tx)
                .await
                .map_err(sql_err)?;
        }

        if let Some(ref key) = commit.idempotency_key {
            sqlx::query(
                "INSERT INTO committed_steps (session_id, idempotency_key, rev, last_seq, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(session_id, idempotency_key) DO NOTHING",
            )
            .bind(session_id)
            .bind(key)
            .bind(next_rev as i64)
            .bind(last_seq)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(sql_err)?;
        }

        tx.commit().await.map_err(sql_err)?;
        Ok(CommitAck {
            rev: next_rev,
            last_seq,
        })
    }

    async fn commit_compaction(
        &self,
        session_id: &str,
        mut commit: CompactionCommit,
    ) -> AppResult<CommitAck> {
        let now = now_ms();
        let mut tx = self.pool.begin().await.map_err(sql_err)?;

        let existing_rev: i64 = sqlx::query_scalar(
            "SELECT COALESCE((SELECT rev FROM session_state WHERE session_id = ?1), 0)",
        )
        .bind(session_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(sql_err)?;

        if existing_rev.max(0) as u64 != commit.expected_rev {
            return Err(AppError::conflict(format!(
                "compaction revision mismatch: expected {}, found {}",
                commit.expected_rev, existing_rev
            )));
        }

        let current_seq: i64 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(seq), 0) FROM session_entries WHERE session_id = ?1",
        )
        .bind(session_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(sql_err)?;

        let mut last_seq = current_seq;
        if !commit.events.is_empty() {
            let mut qb: sqlx::QueryBuilder<sqlx::Sqlite> = sqlx::QueryBuilder::new(
                "INSERT INTO session_entries (session_id, seq, record) ",
            );
            let mut rows = Vec::with_capacity(commit.events.len());
            for record in &commit.events {
                last_seq += 1;
                let raw = serde_json::to_string(record)
                    .map_err(|e| AppError::other(format!("serialize compaction record: {e}")))?;
                rows.push((last_seq, raw));
            }
            qb.push_values(rows, |mut b, (seq, raw)| {
                b.push_bind(session_id).push_bind(seq).push_bind(raw);
            });
            qb.build().execute(&mut *tx).await.map_err(sql_err)?;
        }

        let next_rev = commit.expected_rev.saturating_add(1);
        commit.snapshot.rev = next_rev;
        let json = serde_json::to_string(&commit.snapshot)
            .map_err(|e| AppError::other(format!("serialize compacted snapshot: {e}")))?;
        sqlx::query(
            "INSERT INTO session_state (session_id, snapshot, rev)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(session_id) DO UPDATE SET
                 snapshot = excluded.snapshot,
                 rev = excluded.rev",
        )
        .bind(session_id)
        .bind(json)
        .bind(next_rev as i64)
        .execute(&mut *tx)
        .await
        .map_err(sql_err)?;

        sqlx::query("UPDATE sessions SET last_context_tokens = ?2, updated_at = ?3 WHERE id = ?1")
            .bind(session_id)
            .bind(to_db_token(commit.context_tokens))
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(sql_err)?;

        tx.commit().await.map_err(sql_err)?;
        Ok(CommitAck {
            rev: next_rev,
            last_seq,
        })
    }

    async fn get_history(
        &self,
        session_id: &str,
        limit: usize,
        before_seq: Option<i64>,
    ) -> AppResult<SessionRecordPage> {
        let capped = limit.clamp(1, 200);
        let fetch_limit = (capped + 1) as i64;
        let mut rows = if let Some(before) = before_seq {
            sqlx::query(
                "SELECT seq, record FROM session_entries
                 WHERE session_id = ?1 AND seq < ?2
                 ORDER BY seq DESC LIMIT ?3",
            )
            .bind(session_id)
            .bind(before)
            .bind(fetch_limit)
            .fetch_all(&self.pool)
            .await
            .map_err(sql_err)?
        } else {
            sqlx::query(
                "SELECT seq, record FROM session_entries
                 WHERE session_id = ?1
                 ORDER BY seq DESC LIMIT ?2",
            )
            .bind(session_id)
            .bind(fetch_limit)
            .fetch_all(&self.pool)
            .await
            .map_err(sql_err)?
        };

        let has_more = rows.len() > capped;
        if has_more {
            rows.truncate(capped);
        }
        rows.reverse();

        let mut records = Vec::with_capacity(rows.len());
        for row in rows {
            let seq: i64 = row.get(0);
            let raw: String = row.get(1);
            let record: ChatEvent = serde_json::from_str(&raw)
                .map_err(|e| AppError::other(format!("invalid history record: {e}")))?;
            records.push(SessionRecord { seq, event: record });
        }
        let earliest_seq = records.first().map(|entry| entry.seq);

        Ok(SessionRecordPage {
            records,
            has_more,
            earliest_seq,
        })
    }
}

fn to_db_token(value: u64) -> i64 {
    value.min(i64::MAX as u64) as i64
}

pub(crate) fn sql_err(e: sqlx::Error) -> AppError {
    sentry::capture_error(&e);
    AppError::other(format!("sqlite error: {e}"))
}
