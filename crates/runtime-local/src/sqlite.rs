use std::path::Path;
use std::str::FromStr;

use async_trait::async_trait;
use lz4_flex::block::{compress_prepend_size, decompress_size_prepended};
use orch_engine::error::{AppError, AppResult};
use orch_engine::persistence::{
    ChatEvent, CommitAck, CompactionCommit, Conversation, SessionRecord, SessionRecordPage,
    SessionSnapshot, SessionSummary, StepCommit,
};
use orch_engine::traits::SessionStore;
use orch_engine::util::now_ms;
use orch_protocol::events::SessionPageResponse;
use orch_protocol::models::CloudProjectDto;
use sea_query::{Alias, Condition, Expr, Order, Query, SqliteQueryBuilder};
use sea_query_sqlx::SqlxBinder;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqlx::{Row, SqlitePool};

#[derive(Debug, Clone)]
pub struct LocalProjectRecord {
    pub id: String,
    pub name: String,
    pub workspace: String,
    pub repo_dir: String,
    pub updated_at: i64,
}

impl From<LocalProjectRecord> for CloudProjectDto {
    fn from(r: LocalProjectRecord) -> Self {
        Self {
            id: r.id,
            name: r.name,
            workspace: r.workspace,
            repo_dir: r.repo_dir,
            repo_url: String::new(),
            updated_at: r.updated_at,
        }
    }
}

pub type LocalSessionPage = SessionPageResponse;

#[derive(Clone)]
pub struct SqliteMemory {
    pool: SqlitePool,
}

fn encode_conversation(conv: &Conversation) -> AppResult<Vec<u8>> {
    let json = serde_json::to_vec(conv)
        .map_err(|e| AppError::other(format!("Failed to serialize conversation: {e}")))?;
    Ok(compress_prepend_size(&json))
}

fn decode_conversation(blob: Option<Vec<u8>>) -> Conversation {
    let Some(bytes) = blob.filter(|b| !b.is_empty()) else {
        return Conversation::default();
    };
    decompress_size_prepended(&bytes)
        .ok()
        .and_then(|raw| serde_json::from_slice(&raw).ok())
        .unwrap_or_default()
}

impl SqliteMemory {
    pub async fn open(db_path: &Path) -> AppResult<Self> {
        if let Some(parent) = db_path.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| AppError::other(format!("Failed to create sqlite dir: {e}")))?;
        }
        let url = format!("sqlite://{}", db_path.to_string_lossy());
        let opts = SqliteConnectOptions::from_str(&url)
            .map_err(sql_err)?
            .create_if_missing(true)
            .foreign_keys(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .busy_timeout(std::time::Duration::from_secs(10));
        let pool = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(opts)
            .await
            .map_err(sql_err)?;
        sqlx::migrate!("./migrations")
            .run(&pool)
            .await
            .map_err(|e| AppError::other(format!("SQLite migration failed: {e}")))?;
        Ok(Self { pool })
    }

    pub async fn list_projects(&self) -> AppResult<Vec<LocalProjectRecord>> {
        let rows = sqlx::query(
            "SELECT id, name, workspace_uri, repo_dir, updated_at FROM projects ORDER BY updated_at DESC",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(sql_err)?;
        Ok(rows.into_iter().map(row_to_project).collect())
    }

    pub async fn get_project(&self, id: &str) -> AppResult<Option<LocalProjectRecord>> {
        let row = sqlx::query(
            "SELECT id, name, workspace_uri, repo_dir, updated_at FROM projects WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .map_err(sql_err)?;
        Ok(row.map(row_to_project))
    }

    pub async fn get_project_by_workspace(&self, workspace: &str) -> AppResult<Option<LocalProjectRecord>> {
        let row = sqlx::query(
            "SELECT id, name, workspace_uri, repo_dir, updated_at FROM projects WHERE workspace_uri = ?",
        )
        .bind(workspace)
        .fetch_optional(&self.pool)
        .await
        .map_err(sql_err)?;
        Ok(row.map(row_to_project))
    }

    pub async fn upsert_project(&self, name: &str, workspace: &str) -> AppResult<LocalProjectRecord> {
        let now = now_ms();
        if let Some(existing) = self.get_project_by_workspace(workspace).await? {
            sqlx::query("UPDATE projects SET name = ?, updated_at = ? WHERE id = ?")
                .bind(name)
                .bind(now)
                .bind(&existing.id)
                .execute(&self.pool)
                .await
                .map_err(sql_err)?;
            return Ok(LocalProjectRecord {
                id: existing.id,
                name: name.to_string(),
                workspace: existing.workspace,
                repo_dir: existing.repo_dir,
                updated_at: now,
            });
        }
        let id = uuid::Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO projects (id, name, workspace_uri, repo_dir, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(name)
        .bind(workspace)
        .bind(workspace)
        .bind(now)
        .bind(now)
        .execute(&self.pool)
        .await
        .map_err(sql_err)?;
        Ok(LocalProjectRecord {
            id,
            name: name.to_string(),
            workspace: workspace.to_string(),
            repo_dir: workspace.to_string(),
            updated_at: now,
        })
    }

    pub async fn delete_project(&self, id: &str) -> AppResult<bool> {
        let res = sqlx::query("DELETE FROM projects WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(sql_err)?;
        Ok(res.rows_affected() > 0)
    }

    pub async fn ensure_session(&self, session_id: &str, workspace: &str) -> AppResult<SessionSummary> {
        let now = now_ms();
        sqlx::query(
            "INSERT OR IGNORE INTO sessions (id, workspace_uri, title, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)",
        )
        .bind(session_id)
        .bind(workspace)
        .bind(now)
        .bind(now)
        .execute(&self.pool)
        .await
        .map_err(sql_err)?;
        self.get_session(session_id)
            .await?
            .ok_or_else(|| AppError::other("Session disappeared after insert"))
    }

    pub async fn get_session(&self, session_id: &str) -> AppResult<Option<SessionSummary>> {
        let row = sqlx::query(
            "SELECT id, workspace_uri, title, updated_at, context_tokens, input_tokens, output_tokens, cached_tokens, reasoning_tokens \
             FROM sessions WHERE id = ?",
        )
        .bind(session_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(sql_err)?;
        Ok(row.map(row_to_summary))
    }

    pub async fn list_sessions_page(
        &self,
        workspace: Option<&str>,
        limit: usize,
        cursor: Option<&str>,
    ) -> AppResult<SessionPageResponse> {
        use sea_query::ExprTrait;
        let take = limit.clamp(1, 200) as u64;
        let parsed_cursor = cursor.and_then(parse_cursor);

        let mut query = Query::select()
            .columns([
                Alias::new("id"),
                Alias::new("workspace_uri"),
                Alias::new("title"),
                Alias::new("updated_at"),
                Alias::new("context_tokens"),
                Alias::new("input_tokens"),
                Alias::new("output_tokens"),
                Alias::new("cached_tokens"),
                Alias::new("reasoning_tokens"),
            ])
            .from(Alias::new("sessions"))
            .order_by(Alias::new("updated_at"), Order::Desc)
            .order_by(Alias::new("id"), Order::Desc)
            .limit(take + 1)
            .to_owned();

        if let Some(ws) = workspace {
            query.and_where(Expr::col(Alias::new("workspace_uri")).eq(ws));
        }
        if let Some((ts, id)) = parsed_cursor {
            query.cond_where(
                Condition::any()
                    .add(Expr::col(Alias::new("updated_at")).lt(ts))
                    .add(
                        Condition::all()
                            .add(Expr::col(Alias::new("updated_at")).eq(ts))
                            .add(Expr::col(Alias::new("id")).lt(id)),
                    ),
            );
        }

        let (sql, values) = query.build_sqlx(SqliteQueryBuilder);
        let rows = sqlx::query_with(&sql, values)
            .fetch_all(&self.pool)
            .await
            .map_err(sql_err)?;

        let mut items: Vec<SessionSummary> = rows.into_iter().map(row_to_summary).collect();
        let has_more = items.len() > take as usize;
        if has_more {
            items.truncate(take as usize);
        }
        let next_cursor = has_more
            .then(|| items.last().map(|s| format!("{}:{}", s.updated_at, s.id)))
            .flatten();
        Ok(SessionPageResponse { items, next_cursor })
    }

    pub async fn delete_session(&self, session_id: &str) -> AppResult<bool> {
        let res = sqlx::query("DELETE FROM sessions WHERE id = ?")
            .bind(session_id)
            .execute(&self.pool)
            .await
            .map_err(sql_err)?;
        Ok(res.rows_affected() > 0)
    }

    pub async fn delete_sessions_for_workspace(&self, workspace: &str) -> AppResult<Vec<String>> {
        let rows = sqlx::query("SELECT id FROM sessions WHERE workspace_uri = ?")
            .bind(workspace)
            .fetch_all(&self.pool)
            .await
            .map_err(sql_err)?;
        let ids: Vec<String> = rows.into_iter().map(|r| r.get("id")).collect();
        sqlx::query("DELETE FROM sessions WHERE workspace_uri = ?")
            .bind(workspace)
            .execute(&self.pool)
            .await
            .map_err(sql_err)?;
        Ok(ids)
    }
}

#[async_trait]
impl SessionStore for SqliteMemory {
    async fn load_snapshot(&self, session_id: &str) -> AppResult<SessionSnapshot> {
        let row = sqlx::query("SELECT snapshot_lz4, context_tokens, rev FROM sessions WHERE id = ?")
            .bind(session_id)
            .fetch_optional(&self.pool)
            .await
            .map_err(sql_err)?;
        let Some(row) = row else {
            return Ok(SessionSnapshot::default());
        };
        let blob: Option<Vec<u8>> = row.get("snapshot_lz4");
        let conversation = decode_conversation(blob);
        Ok(SessionSnapshot {
            conversation,
            context_tokens: row.get::<i64, _>("context_tokens").max(0) as u64,
            rev: row.get::<i64, _>("rev").max(0) as u64,
        })
    }

    async fn commit_step(&self, session_id: &str, commit: StepCommit) -> AppResult<CommitAck> {
        let mut tx = self.pool.begin().await.map_err(sql_err)?;
        let now = now_ms();

        sqlx::query(
            "INSERT OR IGNORE INTO sessions (id, workspace_uri, title, created_at, updated_at) VALUES (?, '', NULL, ?, ?)",
        )
        .bind(session_id)
        .bind(now)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(sql_err)?;

        if let Some(ref key) = commit.idempotency_key {
            let existing = sqlx::query(
                "SELECT last_seq FROM idempotency_keys WHERE session_id = ? AND key = ?",
            )
            .bind(session_id)
            .bind(key)
            .fetch_optional(&mut *tx)
            .await
            .map_err(sql_err)?;
            if let Some(r) = existing {
                let rev: i64 = sqlx::query_scalar("SELECT rev FROM sessions WHERE id = ?")
                    .bind(session_id)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(sql_err)?;
                tx.commit().await.map_err(sql_err)?;
                return Ok(CommitAck {
                    rev: rev.max(0) as u64,
                    last_seq: r.get("last_seq"),
                    first_seq: None,
                });
            }
        }

        let mut last_seq: i64 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(seq), 0) FROM session_records WHERE session_id = ?",
        )
        .bind(session_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(sql_err)?;
        let first_seq = (!commit.events.is_empty()).then_some(last_seq + 1);

        for event in &commit.events {
            last_seq += 1;
            let event_json = serde_json::to_string(event)
                .map_err(|e| AppError::other(format!("Failed to serialize ChatEvent: {e}")))?;
            sqlx::query(
                "INSERT INTO session_records (session_id, seq, ts_ms, event_json) VALUES (?, ?, ?, ?)",
            )
            .bind(session_id)
            .bind(last_seq)
            .bind(now)
            .bind(event_json)
            .execute(&mut *tx)
            .await
            .map_err(sql_err)?;
        }

        let row = sqlx::query("SELECT snapshot_lz4, context_tokens, rev FROM sessions WHERE id = ?")
            .bind(session_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(sql_err)?;
        let cur_rev: i64 = row.get("rev");
        let cur_tokens: i64 = row.get("context_tokens");
        let next_rev = cur_rev + 1;

        let new_snapshot_lz4 = if let Some(snap) = commit.snapshot {
            Some(encode_conversation(&snap.conversation)?)
        } else if !commit.appended_messages.is_empty() {
            let blob: Option<Vec<u8>> = row.get("snapshot_lz4");
            let mut conv = decode_conversation(blob);
            for m in commit.appended_messages {
                conv.push(m);
            }
            Some(encode_conversation(&conv)?)
        } else {
            None
        };

        let u = commit.usage;
        let next_tokens = commit
            .context_tokens
            .or_else(|| u.map(|x| x.context_tokens))
            .map(|t| t as i64)
            .unwrap_or(cur_tokens);
        let in_delta = u.map(|x| x.input_tokens as i64).unwrap_or(0);
        let out_delta = u.map(|x| x.output_tokens as i64).unwrap_or(0);
        let cache_delta = u.map(|x| x.cached_tokens as i64).unwrap_or(0);
        let reason_delta = u.map(|x| x.reasoning_tokens as i64).unwrap_or(0);
        let next_seq = last_seq + 1;

        if let Some(snap_lz4) = new_snapshot_lz4 {
            sqlx::query(
                "UPDATE sessions SET snapshot_lz4 = ?, next_seq = ?, context_tokens = ?, input_tokens = input_tokens + ?, \
                 output_tokens = output_tokens + ?, cached_tokens = cached_tokens + ?, \
                 reasoning_tokens = reasoning_tokens + ?, rev = ?, updated_at = ? WHERE id = ?",
            )
            .bind(snap_lz4)
            .bind(next_seq)
            .bind(next_tokens)
            .bind(in_delta)
            .bind(out_delta)
            .bind(cache_delta)
            .bind(reason_delta)
            .bind(next_rev)
            .bind(now)
            .bind(session_id)
            .execute(&mut *tx)
            .await
            .map_err(sql_err)?;
        } else {
            sqlx::query(
                "UPDATE sessions SET next_seq = ?, context_tokens = ?, input_tokens = input_tokens + ?, \
                 output_tokens = output_tokens + ?, cached_tokens = cached_tokens + ?, \
                 reasoning_tokens = reasoning_tokens + ?, rev = ?, updated_at = ? WHERE id = ?",
            )
            .bind(next_seq)
            .bind(next_tokens)
            .bind(in_delta)
            .bind(out_delta)
            .bind(cache_delta)
            .bind(reason_delta)
            .bind(next_rev)
            .bind(now)
            .bind(session_id)
            .execute(&mut *tx)
            .await
            .map_err(sql_err)?;
        }

        if let Some(ref key) = commit.idempotency_key {
            sqlx::query(
                "INSERT OR REPLACE INTO idempotency_keys (session_id, key, run_id, last_seq, created_at) VALUES (?, ?, ?, ?, ?)",
            )
            .bind(session_id)
            .bind(key)
            .bind(commit.release_run_id.as_deref().unwrap_or(""))
            .bind(last_seq)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(sql_err)?;
        }

        tx.commit().await.map_err(sql_err)?;
        Ok(CommitAck {
            rev: next_rev.max(0) as u64,
            last_seq,
            first_seq,
        })
    }

    async fn commit_compaction(&self, session_id: &str, commit: CompactionCommit) -> AppResult<CommitAck> {
        let mut tx = self.pool.begin().await.map_err(sql_err)?;
        let now = now_ms();
        let cur_rev: i64 = sqlx::query_scalar("SELECT rev FROM sessions WHERE id = ?")
            .bind(session_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(sql_err)?
            .unwrap_or(0);
        if cur_rev.max(0) as u64 != commit.expected_rev {
            return Err(AppError::conflict("compaction rev mismatch"));
        }
        let mut last_seq: i64 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(seq), 0) FROM session_records WHERE session_id = ?",
        )
        .bind(session_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(sql_err)?;
        let first_seq = (!commit.events.is_empty()).then_some(last_seq + 1);
        for event in &commit.events {
            last_seq += 1;
            let event_json = serde_json::to_string(event)
                .map_err(|e| AppError::other(format!("Failed to serialize ChatEvent: {e}")))?;
            sqlx::query(
                "INSERT INTO session_records (session_id, seq, ts_ms, event_json) VALUES (?, ?, ?, ?)",
            )
            .bind(session_id)
            .bind(last_seq)
            .bind(now)
            .bind(event_json)
            .execute(&mut *tx)
            .await
            .map_err(sql_err)?;
        }
        let snap_lz4 = encode_conversation(&commit.snapshot.conversation)?;
        let next_rev = cur_rev + 1;
        let next_seq = last_seq + 1;
        sqlx::query(
            "UPDATE sessions SET snapshot_lz4 = ?, next_seq = ?, context_tokens = ?, rev = ?, updated_at = ? WHERE id = ?",
        )
        .bind(snap_lz4)
        .bind(next_seq)
        .bind(commit.context_tokens as i64)
        .bind(next_rev)
        .bind(now)
        .bind(session_id)
        .execute(&mut *tx)
        .await
        .map_err(sql_err)?;
        tx.commit().await.map_err(sql_err)?;
        Ok(CommitAck {
            rev: next_rev.max(0) as u64,
            last_seq,
            first_seq,
        })
    }

    async fn get_history(
        &self,
        session_id: &str,
        limit: usize,
        before_seq: Option<i64>,
    ) -> AppResult<SessionRecordPage> {
        let take = limit.clamp(1, 500) as i64;
        let rows = if let Some(before) = before_seq {
            sqlx::query(
                "SELECT seq, event_json FROM session_records WHERE session_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?",
            )
            .bind(session_id)
            .bind(before)
            .bind(take + 1)
            .fetch_all(&self.pool)
            .await
            .map_err(sql_err)?
        } else {
            sqlx::query(
                "SELECT seq, event_json FROM session_records WHERE session_id = ? ORDER BY seq DESC LIMIT ?",
            )
            .bind(session_id)
            .bind(take + 1)
            .fetch_all(&self.pool)
            .await
            .map_err(sql_err)?
        };
        let has_more = rows.len() > take as usize;
        let mut records = Vec::with_capacity(rows.len().min(take as usize));
        for r in rows.into_iter().take(take as usize) {
            let raw: String = r.get("event_json");
            if let Ok(event) = serde_json::from_str::<ChatEvent>(&raw) {
                records.push(SessionRecord { seq: r.get("seq"), event });
            }
        }
        records.reverse();
        let earliest_seq = records.first().map(|r| r.seq);
        Ok(SessionRecordPage {
            records,
            has_more,
            earliest_seq,
        })
    }

    async fn get_entries_after_batch(
        &self,
        session_id: &str,
        after_seq: i64,
        limit: usize,
    ) -> AppResult<Vec<SessionRecord>> {
        let rows = sqlx::query(
            "SELECT seq, event_json FROM session_records WHERE session_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
        )
        .bind(session_id)
        .bind(after_seq)
        .bind(limit.clamp(1, 500) as i64)
        .fetch_all(&self.pool)
        .await
        .map_err(sql_err)?;
        let mut records = Vec::with_capacity(rows.len());
        for r in rows {
            let raw: String = r.get("event_json");
            if let Ok(event) = serde_json::from_str::<ChatEvent>(&raw) {
                records.push(SessionRecord { seq: r.get("seq"), event });
            }
        }
        Ok(records)
    }

    async fn latest_seq(&self, session_id: &str) -> AppResult<i64> {
        sqlx::query_scalar("SELECT COALESCE(MAX(seq), 0) FROM session_records WHERE session_id = ?")
            .bind(session_id)
            .fetch_one(&self.pool)
            .await
            .map_err(sql_err)
    }

    async fn set_session_title(&self, session_id: &str, title: &str) -> AppResult<()> {
        sqlx::query("UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?")
            .bind(title)
            .bind(now_ms())
            .bind(session_id)
            .execute(&self.pool)
            .await
            .map_err(sql_err)?;
        Ok(())
    }
}

fn row_to_project(r: sqlx::sqlite::SqliteRow) -> LocalProjectRecord {
    LocalProjectRecord {
        id: r.get("id"),
        name: r.get("name"),
        workspace: r.get("workspace_uri"),
        repo_dir: r.get("repo_dir"),
        updated_at: r.get("updated_at"),
    }
}

fn row_to_summary(r: sqlx::sqlite::SqliteRow) -> SessionSummary {
    let ws: String = r.get("workspace_uri");
    SessionSummary {
        id: r.get("id"),
        title: r.get("title"),
        workspace_path: (!ws.is_empty()).then_some(ws),
        updated_at: r.get("updated_at"),
        context_tokens: r.get("context_tokens"),
        input_tokens: r.get("input_tokens"),
        output_tokens: r.get("output_tokens"),
        cached_tokens: r.get("cached_tokens"),
        reasoning_tokens: r.get("reasoning_tokens"),
        running: false,
    }
}

fn parse_cursor(raw: &str) -> Option<(i64, String)> {
    let (ts, id) = raw.split_once(':')?;
    Some((ts.parse::<i64>().ok()?, id.to_string()))
}

fn sql_err(e: sqlx::Error) -> AppError {
    tracing::error!(error = %e, "sqlite persistence error");
    AppError::other(format!("SQLite error: {e}"))
}
