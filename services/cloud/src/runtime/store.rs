use async_trait::async_trait;
use orch_core::error::{AppError, AppResult};
use orch_core::projection::{last_seq_of, project_page};
use orch_core::traits::{LeaseAcquire, LeaseBeat, SessionStore};
use orch_core::util::now_ms;
use orch_core::wire::events::{SessionPageResponse, SessionRecordPage, SessionSummary, TurnUsage};
use orch_core::wire::models::CloudProjectDto;
use rig::conversation::Conversation;
use rig_memory::{load_async, save_async};

use crate::runtime::config;
use crate::runtime::db::Database;

fn non_empty(value: String) -> Option<String> {
    (!value.is_empty()).then_some(value)
}

fn encode_session_cursor(updated_at: i64, id: &str) -> String {
    format!("{updated_at}:{id}")
}

fn decode_session_cursor(cursor: &str) -> Option<(i64, &str)> {
    let (ts, id) = cursor.split_once(':')?;
    let parsed_ts = ts.parse::<i64>().ok()?;
    (!id.is_empty()).then_some((parsed_ts, id))
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct CloudWorkspaceRecord {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub workspace_uri: String,
    pub repo_url: String,
    pub repo_dir: String,
    pub is_private: bool,
    pub sandbox_id: String,
    pub domain: String,
    pub envd_access_token: String,
    pub repo_ready: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

impl From<CloudWorkspaceRecord> for CloudProjectDto {
    fn from(r: CloudWorkspaceRecord) -> Self {
        Self {
            id: r.id,
            name: r.name,
            workspace: r.workspace_uri,
            repo_dir: r.repo_dir,
            repo_url: r.repo_url,
            updated_at: r.updated_at,
        }
    }
}

macro_rules! project_cols {
    () => {
        "id, user_id, name, workspace_uri, repo_url, repo_dir, is_private, sandbox_id, domain, envd_access_token, repo_ready, created_at, updated_at"
    };
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct CloudSessionRecord {
    pub id: String,
    pub title: String,
    pub workspace_uri: String,
    pub user_id: String,
    pub updated_at: i64,
    pub context_tokens: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cached_tokens: i64,
    pub reasoning_tokens: i64,
    pub run_status: String,
    pub run_heartbeat: i64,
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct EnsuredSessionRow {
    #[sqlx(flatten)]
    record: CloudSessionRecord,
    created: bool,
}

macro_rules! session_cols {
    () => {
        "id, title, workspace_uri, user_id, updated_at, context_tokens, input_tokens, output_tokens, cached_tokens, reasoning_tokens, run_status, run_heartbeat"
    };
}

impl CloudSessionRecord {
    pub fn is_running(&self, now: i64) -> bool {
        self.run_status == "running"
            && now.saturating_sub(self.run_heartbeat) < config::RUN_LEASE_SECS * 1000
    }

    pub fn into_summary(self) -> SessionSummary {
        let running = self.is_running(now_ms());
        SessionSummary {
            id: self.id,
            title: non_empty(self.title),
            workspace_path: non_empty(self.workspace_uri),
            updated_at: self.updated_at,
            context_tokens: self.context_tokens,
            input_tokens: self.input_tokens,
            output_tokens: self.output_tokens,
            cached_tokens: self.cached_tokens,
            reasoning_tokens: self.reasoning_tokens,
            running,
        }
    }
}

impl Database {
    pub async fn get_workspace(&self, id: &str) -> AppResult<Option<CloudWorkspaceRecord>> {
        sqlx::query_as::<_, CloudWorkspaceRecord>(concat!(
            "SELECT ",
            project_cols!(),
            " FROM projects WHERE id = $1"
        ))
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| AppError::other(format!("get workspace failed: {e}")))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn save_workspace(
        &self,
        id: &str,
        user_id: &str,
        name: &str,
        workspace_uri: &str,
        repo_url: &str,
        repo_dir: &str,
        is_private: bool,
    ) -> AppResult<CloudWorkspaceRecord> {
        sqlx::query_as::<_, CloudWorkspaceRecord>(concat!(
            r#"
            INSERT INTO projects (
                id, user_id, name, workspace_uri, repo_url, repo_dir,
                is_private, created_at, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
            ON CONFLICT (id) DO UPDATE SET
                name = EXCLUDED.name,
                workspace_uri = EXCLUDED.workspace_uri,
                repo_url = EXCLUDED.repo_url,
                repo_dir = EXCLUDED.repo_dir,
                is_private = EXCLUDED.is_private,
                updated_at = EXCLUDED.updated_at
            RETURNING "#,
            project_cols!()
        ))
        .bind(id)
        .bind(user_id)
        .bind(name)
        .bind(workspace_uri)
        .bind(repo_url)
        .bind(repo_dir)
        .bind(is_private)
        .bind(now_ms())
        .fetch_one(&self.pool)
        .await
        .map_err(|e| AppError::other(format!("save workspace failed: {e}")))
    }

    pub async fn upsert_workspace(&self, record: &CloudWorkspaceRecord) -> AppResult<()> {
        sqlx::query(
            r#"
            INSERT INTO projects (
                id, user_id, name, workspace_uri, repo_url, repo_dir,
                is_private, sandbox_id, domain, envd_access_token, repo_ready,
                created_at, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            ON CONFLICT (id) DO UPDATE SET
                user_id = EXCLUDED.user_id,
                name = EXCLUDED.name,
                workspace_uri = EXCLUDED.workspace_uri,
                repo_url = EXCLUDED.repo_url,
                repo_dir = EXCLUDED.repo_dir,
                is_private = EXCLUDED.is_private,
                sandbox_id = EXCLUDED.sandbox_id,
                domain = EXCLUDED.domain,
                envd_access_token = EXCLUDED.envd_access_token,
                repo_ready = EXCLUDED.repo_ready,
                created_at = EXCLUDED.created_at,
                updated_at = EXCLUDED.updated_at
            "#,
        )
        .bind(&record.id)
        .bind(&record.user_id)
        .bind(&record.name)
        .bind(&record.workspace_uri)
        .bind(&record.repo_url)
        .bind(&record.repo_dir)
        .bind(record.is_private)
        .bind(&record.sandbox_id)
        .bind(&record.domain)
        .bind(&record.envd_access_token)
        .bind(record.repo_ready)
        .bind(record.created_at)
        .bind(record.updated_at)
        .execute(&self.pool)
        .await
        .map_err(|e| AppError::other(format!("upsert workspace failed: {e}")))?;
        Ok(())
    }

    pub async fn list_workspaces(&self, user_id: &str) -> AppResult<Vec<CloudWorkspaceRecord>> {
        sqlx::query_as::<_, CloudWorkspaceRecord>(concat!(
            "SELECT ",
            project_cols!(),
            r#" FROM projects
            WHERE user_id = $1
            ORDER BY updated_at DESC
            LIMIT $2
            "#
        ))
        .bind(user_id)
        .bind(config::SESSION_PAGE_SIZE as i64)
        .fetch_all(&self.pool)
        .await
        .map_err(|e| AppError::other(format!("list workspaces failed: {e}")))
    }

    pub async fn list_all_session_ids_for_workspace(
        &self,
        user_id: &str,
        workspace_uri: &str,
    ) -> AppResult<Vec<String>> {
        let rows: Vec<(String,)> = sqlx::query_as(
            "SELECT id FROM sessions WHERE user_id = $1 AND workspace_uri = $2",
        )
        .bind(user_id)
        .bind(workspace_uri)
        .fetch_all(&self.pool)
        .await
        .map_err(|e| AppError::other(format!("list workspace sessions failed: {e}")))?;
        Ok(rows.into_iter().map(|(id,)| id).collect())
    }

    pub async fn get_session(&self, id: &str) -> AppResult<Option<CloudSessionRecord>> {
        sqlx::query_as::<_, CloudSessionRecord>(concat!(
            "SELECT ",
            session_cols!(),
            " FROM sessions WHERE id = $1"
        ))
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| AppError::other(format!("get session failed: {e}")))
    }

    pub async fn ensure_session(
        &self,
        id: &str,
        workspace_uri: &str,
        user_id: &str,
    ) -> AppResult<(CloudSessionRecord, bool)> {
        let now = now_ms();
        let row = sqlx::query_as::<_, EnsuredSessionRow>(concat!(
            r#"
            INSERT INTO sessions (
                id, workspace_uri, user_id, updated_at
            )
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (id) DO UPDATE SET
                updated_at = CASE
                    WHEN sessions.user_id = EXCLUDED.user_id
                     AND sessions.workspace_uri = EXCLUDED.workspace_uri
                    THEN EXCLUDED.updated_at
                    ELSE sessions.updated_at
                END
            RETURNING "#,
            session_cols!(),
            ", (xmax = 0) AS created"
        ))
        .bind(id)
        .bind(workspace_uri)
        .bind(user_id)
        .bind(now)
        .fetch_one(&self.pool)
        .await
        .map_err(|e| AppError::other(format!("ensure session failed: {e}")))?;

        if row.record.user_id != user_id {
            return Err(AppError::forbidden("session does not belong to user"));
        }
        if row.record.workspace_uri != workspace_uri {
            return Err(AppError::conflict("session belongs to a different workspace"));
        }
        Ok((row.record, row.created))
    }

    pub async fn set_session_title(&self, id: &str, title: &str) -> AppResult<()> {
        sqlx::query("UPDATE sessions SET title = $2 WHERE id = $1")
            .bind(id)
            .bind(title)
            .execute(&self.pool)
            .await
            .map_err(|e| AppError::other(format!("set session title failed: {e}")))?;
        Ok(())
    }

    pub async fn release_run(&self, id: &str, run_id: &str) -> AppResult<()> {
        sqlx::query(
            r#"
            UPDATE sessions
            SET run_status = 'idle',
                run_id = '',
                cancel_requested = FALSE,
                updated_at = $3
            WHERE id = $1 AND run_id = $2
            "#,
        )
        .bind(id)
        .bind(run_id)
        .bind(now_ms())
        .execute(&self.pool)
        .await
        .map_err(|e| AppError::other(format!("release run failed: {e}")))?;
        Ok(())
    }

    pub async fn request_cancel(&self, id: &str) -> AppResult<()> {
        sqlx::query("UPDATE sessions SET cancel_requested = TRUE WHERE id = $1")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(|e| AppError::other(format!("request cancel failed: {e}")))?;
        Ok(())
    }

    pub async fn heartbeat(&self, id: &str, run_id: &str) -> AppResult<LeaseBeat> {
        let row: Option<(bool,)> = sqlx::query_as(
            r#"
            UPDATE sessions
            SET run_heartbeat = $3
            WHERE id = $1 AND run_id = $2 AND run_status = 'running'
            RETURNING cancel_requested
            "#,
        )
        .bind(id)
        .bind(run_id)
        .bind(now_ms())
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| AppError::other(format!("heartbeat failed: {e}")))?;

        Ok(match row {
            None => LeaseBeat::Lost,
            Some((cancel_requested,)) => LeaseBeat::Alive { cancel_requested },
        })
    }

    pub async fn acquire_run(&self, id: &str, run_id: &str) -> AppResult<LeaseAcquire> {
        let now = now_ms();
        let lease_ms = config::RUN_LEASE_SECS * 1000;
        let result = sqlx::query(
            r#"
            UPDATE sessions
            SET run_status = 'running',
                run_id = $2,
                run_heartbeat = $3,
                cancel_requested = FALSE,
                updated_at = $3
            WHERE id = $1
              AND NOT (run_status = 'running' AND ($3 - run_heartbeat) < $4)
            "#,
        )
        .bind(id)
        .bind(run_id)
        .bind(now)
        .bind(lease_ms)
        .execute(&self.pool)
        .await
        .map_err(|e| AppError::other(format!("acquire run failed: {e}")))?;

        Ok(if result.rows_affected() == 1 {
            LeaseAcquire::Acquired
        } else {
            LeaseAcquire::Busy
        })
    }

    pub async fn list_sessions_page(
        &self,
        user_id: &str,
        workspace_uri: Option<&str>,
        limit: usize,
        cursor: Option<&str>,
    ) -> AppResult<SessionPageResponse> {
        let clamped_limit = limit.clamp(1, config::MAX_SESSIONS_LIMIT);
        let fetch_limit = (clamped_limit + 1) as i64;
        let parsed_cursor = cursor.and_then(decode_session_cursor);

        let mut rows: Vec<CloudSessionRecord> = match (workspace_uri, parsed_cursor) {
            (Some(ws), Some((c_ts, c_id))) => {
                sqlx::query_as::<_, CloudSessionRecord>(concat!(
                    "SELECT ",
                    session_cols!(),
                    " FROM sessions WHERE user_id = $1 AND workspace_uri = $2 \
                     AND (updated_at < $3 OR (updated_at = $3 AND id < $4)) \
                     ORDER BY updated_at DESC, id DESC LIMIT $5"
                ))
                .bind(user_id)
                .bind(ws)
                .bind(c_ts)
                .bind(c_id)
                .bind(fetch_limit)
                .fetch_all(&self.pool)
                .await
            }
            (Some(ws), None) => {
                sqlx::query_as::<_, CloudSessionRecord>(concat!(
                    "SELECT ",
                    session_cols!(),
                    " FROM sessions WHERE user_id = $1 AND workspace_uri = $2 \
                     ORDER BY updated_at DESC, id DESC LIMIT $3"
                ))
                .bind(user_id)
                .bind(ws)
                .bind(fetch_limit)
                .fetch_all(&self.pool)
                .await
            }
            (None, Some((c_ts, c_id))) => {
                sqlx::query_as::<_, CloudSessionRecord>(concat!(
                    "SELECT ",
                    session_cols!(),
                    " FROM sessions WHERE user_id = $1 \
                     AND (updated_at < $2 OR (updated_at = $2 AND id < $3)) \
                     ORDER BY updated_at DESC, id DESC LIMIT $4"
                ))
                .bind(user_id)
                .bind(c_ts)
                .bind(c_id)
                .bind(fetch_limit)
                .fetch_all(&self.pool)
                .await
            }
            (None, None) => {
                sqlx::query_as::<_, CloudSessionRecord>(concat!(
                    "SELECT ",
                    session_cols!(),
                    " FROM sessions WHERE user_id = $1 \
                     ORDER BY updated_at DESC, id DESC LIMIT $2"
                ))
                .bind(user_id)
                .bind(fetch_limit)
                .fetch_all(&self.pool)
                .await
            }
        }
        .map_err(|e| AppError::other(format!("list sessions failed: {e}")))?;

        let has_more = rows.len() > clamped_limit;
        rows.truncate(clamped_limit);
        let next_cursor = has_more
            .then(|| rows.last().map(|r| encode_session_cursor(r.updated_at, &r.id)))
            .flatten();

        Ok(SessionPageResponse {
            items: rows.into_iter().map(CloudSessionRecord::into_summary).collect(),
            next_cursor,
        })
    }

    pub async fn delete_session_atomic(&self, id: &str) -> AppResult<()> {
        let mut tx = self
            .pool
            .begin()
            .await
            .map_err(|e| AppError::other(format!("begin delete session tx failed: {e}")))?;
        sqlx::query("DELETE FROM rig_memory_log_chunks WHERE name = $1")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|e| AppError::other(format!("delete session log chunks failed: {e}")))?;
        sqlx::query("DELETE FROM rig_memory_logs WHERE name = $1")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|e| AppError::other(format!("delete session log failed: {e}")))?;
        sqlx::query("DELETE FROM sessions WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|e| AppError::other(format!("delete session failed: {e}")))?;
        tx.commit()
            .await
            .map_err(|e| AppError::other(format!("commit delete session tx failed: {e}")))?;
        Ok(())
    }

    pub async fn delete_workspace_atomic(
        &self,
        id: &str,
        user_id: &str,
        workspace_uri: &str,
    ) -> AppResult<Vec<String>> {
        let mut tx = self
            .pool
            .begin()
            .await
            .map_err(|e| AppError::other(format!("begin delete workspace tx failed: {e}")))?;

        let deleted_sessions: Vec<(String,)> = sqlx::query_as(
            "DELETE FROM sessions WHERE user_id = $1 AND workspace_uri = $2 RETURNING id",
        )
        .bind(user_id)
        .bind(workspace_uri)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| AppError::other(format!("delete workspace sessions failed: {e}")))?;

        let sids: Vec<String> = deleted_sessions.into_iter().map(|(sid,)| sid).collect();
        if !sids.is_empty() {
            sqlx::query("DELETE FROM rig_memory_log_chunks WHERE name = ANY($1)")
                .bind(&sids)
                .execute(&mut *tx)
                .await
                .map_err(|e| AppError::other(format!("delete workspace log chunks failed: {e}")))?;
            sqlx::query("DELETE FROM rig_memory_logs WHERE name = ANY($1)")
                .bind(&sids)
                .execute(&mut *tx)
                .await
                .map_err(|e| AppError::other(format!("delete workspace logs failed: {e}")))?;
        }

        sqlx::query("DELETE FROM projects WHERE id = $1 AND user_id = $2")
            .bind(id)
            .bind(user_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| AppError::other(format!("delete workspace failed: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::other(format!("commit delete workspace tx failed: {e}")))?;
        Ok(sids)
    }
}

#[derive(Clone)]
pub struct CloudSessionStore {
    db: Database,
}

impl CloudSessionStore {
    pub fn new(db: Database) -> Self {
        Self { db }
    }
}

#[async_trait]
impl SessionStore for CloudSessionStore {
    async fn load_conversation(&self, session_id: &str) -> AppResult<Conversation> {
        load_async(&self.db.rig_store, session_id)
            .await
            .map_err(|e| AppError::other(format!("load conversation failed: {e}")))
    }

    async fn save_conversation(&self, session_id: &str, conv: &mut Conversation) -> AppResult<i64> {
        let exists: Option<(i32,)> = sqlx::query_as("SELECT 1 FROM sessions WHERE id = $1")
            .bind(session_id)
            .fetch_optional(&self.db.pool)
            .await
            .map_err(|e| AppError::other(format!("verify session failed: {e}")))?;
        if exists.is_none() {
            return Err(AppError::not_found("Session was deleted"));
        }
        save_async(&self.db.rig_store, session_id, conv)
            .await
            .map_err(|e| AppError::other(format!("save conversation failed: {e}")))?;
        sqlx::query("UPDATE sessions SET updated_at = $2 WHERE id = $1")
            .bind(session_id)
            .bind(now_ms())
            .execute(&self.db.pool)
            .await
            .map_err(|e| AppError::other(format!("touch session failed: {e}")))?;
        Ok(last_seq_of(conv))
    }

    async fn get_history(
        &self,
        session_id: &str,
        limit: usize,
        before_seq: Option<i64>,
    ) -> AppResult<SessionRecordPage> {
        let conv = self.load_conversation(session_id).await?;
        Ok(project_page(&conv, limit, before_seq))
    }

    async fn record_usage(&self, session_id: &str, usage: TurnUsage) -> AppResult<()> {
        sqlx::query(
            r#"
            UPDATE sessions
            SET context_tokens = $2,
                input_tokens = input_tokens + $3,
                output_tokens = output_tokens + $4,
                cached_tokens = cached_tokens + $5,
                reasoning_tokens = reasoning_tokens + $6,
                updated_at = $7
            WHERE id = $1
            "#,
        )
        .bind(session_id)
        .bind(i64::try_from(usage.context_tokens).unwrap_or(i64::MAX))
        .bind(i64::try_from(usage.input_tokens).unwrap_or(i64::MAX))
        .bind(i64::try_from(usage.output_tokens).unwrap_or(i64::MAX))
        .bind(i64::try_from(usage.cached_tokens).unwrap_or(i64::MAX))
        .bind(i64::try_from(usage.reasoning_tokens).unwrap_or(i64::MAX))
        .bind(now_ms())
        .execute(&self.db.pool)
        .await
        .map_err(|e| AppError::other(format!("record usage failed: {e}")))?;
        Ok(())
    }

    async fn check_idempotency(&self, session_id: &str, key: &str) -> AppResult<Option<(String, i64)>> {
        let row: Option<(String, i64)> = sqlx::query_as(
            "SELECT run_id, last_seq FROM idempotency_keys WHERE session_id = $1 AND key = $2",
        )
        .bind(session_id)
        .bind(key)
        .fetch_optional(&self.db.pool)
        .await
        .map_err(|e| AppError::other(format!("check idempotency failed: {e}")))?;
        Ok(row)
    }

    async fn record_idempotency(&self, session_id: &str, key: &str, run_id: &str, seq: i64) -> AppResult<()> {
        sqlx::query(
            "INSERT INTO idempotency_keys (session_id, key, run_id, last_seq, created_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (session_id, key) DO NOTHING",
        )
        .bind(session_id)
        .bind(key)
        .bind(run_id)
        .bind(seq)
        .bind(now_ms())
        .execute(&self.db.pool)
        .await
        .map_err(|e| AppError::other(format!("record idempotency failed: {e}")))?;
        Ok(())
    }

    async fn acquire_run(&self, session_id: &str, run_id: &str) -> AppResult<LeaseAcquire> {
        self.db.acquire_run(session_id, run_id).await
    }

    async fn heartbeat(&self, session_id: &str, run_id: &str) -> AppResult<LeaseBeat> {
        self.db.heartbeat(session_id, run_id).await
    }

    async fn release_run(&self, session_id: &str, run_id: &str) -> AppResult<()> {
        self.db.release_run(session_id, run_id).await
    }

    async fn request_cancel(&self, session_id: &str) -> AppResult<()> {
        self.db.request_cancel(session_id).await
    }

    async fn set_session_title(&self, session_id: &str, title: &str) -> AppResult<()> {
        self.db.set_session_title(session_id, title).await
    }
}
