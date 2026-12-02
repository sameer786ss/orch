use async_trait::async_trait;
use lz4_flex::block::{compress_prepend_size, decompress_size_prepended};
use orch_engine::error::{AppError, AppResult};
use orch_engine::persistence::{
    ChatEvent, CommitAck, CompactionCommit, SessionRecord, SessionRecordPage, SessionSnapshot,
    SessionSummary, StepCommit,
};
use orch_engine::traits::{LeaseAcquire, LeaseBeat, SessionStore};
use orch_engine::util::now_ms;
use orch_protocol::events::SessionPageResponse;
use orch_protocol::models::CloudProjectDto;
use sea_query::{Alias, Condition, Expr, Order, PostgresQueryBuilder, Query};
use sea_query_sqlx::SqlxBinder;
use sqlx::FromRow;

use crate::config;
use crate::db::Database;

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

fn encode_snapshot(snap: &SessionSnapshot) -> AppResult<Vec<u8>> {
    let json = serde_json::to_vec(snap)
        .map_err(|e| AppError::other(format!("serialize snapshot failed: {e}")))?;
    Ok(compress_prepend_size(&json))
}

fn decode_snapshot(bytes: &[u8]) -> AppResult<SessionSnapshot> {
    let raw = decompress_size_prepended(bytes)
        .map_err(|e| AppError::other(format!("decompress snapshot failed: {e}")))?;
    serde_json::from_slice(&raw)
        .map_err(|e| AppError::other(format!("decode snapshot json failed: {e}")))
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
    pub next_seq: i64,
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct EnsuredSessionRow {
    #[sqlx(flatten)]
    record: CloudSessionRecord,
    created: bool,
}

macro_rules! session_cols {
    () => {
        "id, title, workspace_uri, user_id, updated_at, context_tokens, input_tokens, output_tokens, cached_tokens, reasoning_tokens, run_status, run_heartbeat, next_seq"
    };
}

impl CloudSessionRecord {
    pub fn last_seq(&self) -> i64 {
        (self.next_seq - 1).max(0)
    }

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
        repo_url: &str,
        model: &str,
    ) -> AppResult<(CloudSessionRecord, bool)> {
        let now = now_ms();
        let row = sqlx::query_as::<_, EnsuredSessionRow>(concat!(
            r#"
            INSERT INTO sessions (
                id, workspace_uri, user_id, repo_url, model, created_at, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $6)
            ON CONFLICT (id) DO UPDATE SET
                updated_at = CASE
                    WHEN sessions.user_id = EXCLUDED.user_id
                     AND sessions.workspace_uri = EXCLUDED.workspace_uri
                    THEN EXCLUDED.updated_at
                    ELSE sessions.updated_at
                END,
                model = CASE
                    WHEN sessions.user_id = EXCLUDED.user_id
                     AND sessions.workspace_uri = EXCLUDED.workspace_uri
                    THEN EXCLUDED.model
                    ELSE sessions.model
                END
            RETURNING "#,
            session_cols!(),
            ", (xmax = 0) AS created"
        ))
        .bind(id)
        .bind(workspace_uri)
        .bind(user_id)
        .bind(repo_url)
        .bind(model)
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
        use sea_query::ExprTrait;
        let clamped_limit = limit.clamp(1, config::MAX_SESSIONS_LIMIT);
        let fetch_limit = (clamped_limit + 1) as u64;
        let parsed_cursor = cursor.and_then(decode_session_cursor);

        let mut query = Query::select()
            .columns([
                Alias::new("id"),
                Alias::new("title"),
                Alias::new("workspace_uri"),
                Alias::new("user_id"),
                Alias::new("updated_at"),
                Alias::new("context_tokens"),
                Alias::new("input_tokens"),
                Alias::new("output_tokens"),
                Alias::new("cached_tokens"),
                Alias::new("reasoning_tokens"),
                Alias::new("run_status"),
                Alias::new("run_heartbeat"),
                Alias::new("next_seq"),
            ])
            .from(Alias::new("sessions"))
            .and_where(Expr::col(Alias::new("user_id")).eq(user_id))
            .order_by(Alias::new("updated_at"), Order::Desc)
            .order_by(Alias::new("id"), Order::Desc)
            .limit(fetch_limit)
            .to_owned();

        if let Some(ws) = workspace_uri {
            query.and_where(Expr::col(Alias::new("workspace_uri")).eq(ws));
        }
        if let Some((c_ts, c_id)) = parsed_cursor {
            query.cond_where(
                Condition::any()
                    .add(Expr::col(Alias::new("updated_at")).lt(c_ts))
                    .add(
                        Condition::all()
                            .add(Expr::col(Alias::new("updated_at")).eq(c_ts))
                            .add(Expr::col(Alias::new("id")).lt(c_id)),
                    ),
            );
        }

        let (sql, values) = query.build_sqlx(PostgresQueryBuilder);
        let raw_rows = sqlx::query_with(&sql, values)
            .fetch_all(&self.pool)
            .await
            .map_err(|e| AppError::other(format!("list sessions failed: {e}")))?;
        let mut rows: Vec<CloudSessionRecord> = raw_rows
            .iter()
            .map(CloudSessionRecord::from_row)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::other(format!("decode sessions failed: {e}")))?;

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
        sqlx::query("DELETE FROM sessions WHERE id = $1")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(|e| AppError::other(format!("delete session failed: {e}")))?;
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

        sqlx::query("DELETE FROM projects WHERE id = $1 AND user_id = $2")
            .bind(id)
            .bind(user_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| AppError::other(format!("delete workspace failed: {e}")))?;

        tx.commit()
            .await
            .map_err(|e| AppError::other(format!("commit delete workspace tx failed: {e}")))?;
        Ok(deleted_sessions.into_iter().map(|(sid,)| sid).collect())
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
    async fn load_snapshot(&self, session_id: &str) -> AppResult<SessionSnapshot> {
        let row: Option<(Option<Vec<u8>>, i64, i64)> = sqlx::query_as(
            "SELECT snapshot_lz4, context_tokens, rev FROM sessions WHERE id = $1",
        )
        .bind(session_id)
        .fetch_optional(&self.db.pool)
        .await
        .map_err(|e| AppError::other(format!("load snapshot failed: {e}")))?;

        let Some((blob, ctx_tokens, rev)) = row else {
            return Ok(SessionSnapshot::default());
        };
        let mut snap = match blob {
            Some(bytes) if !bytes.is_empty() => decode_snapshot(&bytes)?,
            _ => SessionSnapshot::default(),
        };
        snap.context_tokens = ctx_tokens.max(0) as u64;
        snap.rev = rev.max(0) as u64;
        Ok(snap)
    }

    async fn commit_step(&self, session_id: &str, commit: StepCommit) -> AppResult<CommitAck> {
        let payloads: Vec<String> = commit
            .events
            .iter()
            .map(|record| {
                serde_json::to_string(record)
                    .map_err(|e| AppError::other(format!("serialize history record failed: {e}")))
            })
            .collect::<AppResult<Vec<_>>>()?;

        let next_ctx_tokens = commit
            .context_tokens
            .or_else(|| commit.usage.map(|u| u.context_tokens));

        let snapshot_lz4: Option<Vec<u8>> = if let Some(mut snap) = commit.snapshot {
            snap.rev = snap.rev.saturating_add(1);
            if let Some(ct) = next_ctx_tokens {
                snap.context_tokens = ct;
            }
            Some(encode_snapshot(&snap)?)
        } else if !commit.appended_messages.is_empty() {
            let mut snap = self.load_snapshot(session_id).await?;
            for msg in commit.appended_messages {
                snap.conversation.push(msg);
            }
            if let Some(ct) = next_ctx_tokens {
                snap.context_tokens = ct;
            }
            snap.rev = snap.rev.saturating_add(1);
            Some(encode_snapshot(&snap)?)
        } else {
            None
        };

        let usage = commit.usage;
        let context_tokens = next_ctx_tokens.map(|v| i64::try_from(v).unwrap_or(i64::MAX));
        let input_delta = usage.map(|u| i64::try_from(u.input_tokens).unwrap_or(i64::MAX)).unwrap_or(0);
        let output_delta = usage.map(|u| i64::try_from(u.output_tokens).unwrap_or(i64::MAX)).unwrap_or(0);
        let cached_delta = usage.map(|u| i64::try_from(u.cached_tokens).unwrap_or(i64::MAX)).unwrap_or(0);
        let reasoning_delta = usage.map(|u| i64::try_from(u.reasoning_tokens).unwrap_or(i64::MAX)).unwrap_or(0);

        let row: Option<(i64, i64, i64, bool)> = sqlx::query_as(
            "SELECT rev, last_seq, start_seq, was_existing FROM orch_commit_step($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
        )
        .bind(session_id)
        .bind(commit.idempotency_key.as_deref())
        .bind(&payloads)
        .bind(context_tokens)
        .bind(input_delta)
        .bind(output_delta)
        .bind(cached_delta)
        .bind(reasoning_delta)
        .bind(snapshot_lz4.as_deref())
        .bind(now_ms())
        .bind(commit.release_run_id.as_deref())
        .fetch_optional(&self.db.pool)
        .await
        .map_err(|e| AppError::other(format!("commit_step failed: {e}")))?;

        let Some((new_rev, last_seq, start_seq, was_existing)) = row else {
            return Err(AppError::other(format!(
                "commit_step failed: session {session_id} not found"
            )));
        };

        Ok(CommitAck {
            rev: new_rev.max(0) as u64,
            last_seq,
            first_seq: (!was_existing && !payloads.is_empty()).then_some(start_seq),
        })
    }

    async fn commit_compaction(
        &self,
        session_id: &str,
        commit: CompactionCommit,
    ) -> AppResult<CommitAck> {
        let mut snap = commit.snapshot;
        snap.rev = commit.expected_rev.saturating_add(1);
        snap.context_tokens = commit.context_tokens;
        let snapshot_lz4 = encode_snapshot(&snap)?;

        let payloads: Vec<String> = commit
            .events
            .iter()
            .map(|record| {
                serde_json::to_string(record)
                    .map_err(|e| AppError::other(format!("serialize compaction record failed: {e}")))
            })
            .collect::<AppResult<Vec<_>>>()?;

        let row: Option<(i64, i64, i64)> = sqlx::query_as(
            "SELECT start_seq, next_seq, new_rev FROM orch_commit_compaction($1, $2, $3, $4, $5, $6)",
        )
        .bind(session_id)
        .bind(commit.expected_rev as i64)
        .bind(i64::try_from(commit.context_tokens).unwrap_or(i64::MAX))
        .bind(&snapshot_lz4)
        .bind(&payloads)
        .bind(now_ms())
        .fetch_optional(&self.db.pool)
        .await
        .map_err(|e| AppError::other(format!("commit_compaction failed: {e}")))?;

        let Some((start_seq, new_next_seq, new_rev)) = row else {
            return Err(AppError::conflict(format!(
                "compaction revision conflict on session {session_id} (expected rev {})",
                commit.expected_rev
            )));
        };

        Ok(CommitAck {
            rev: new_rev.max(0) as u64,
            last_seq: new_next_seq.saturating_sub(1).max(0),
            first_seq: (!payloads.is_empty()).then_some(start_seq),
        })
    }

    async fn get_history(
        &self,
        session_id: &str,
        limit: usize,
        before_seq: Option<i64>,
    ) -> AppResult<SessionRecordPage> {
        let fetch_limit = (limit + 1) as i64;
        let mut rows: Vec<(i64, String)> = match before_seq {
            Some(before) => {
                sqlx::query_as(
                    r#"
                    SELECT seq, event_json
                    FROM session_records
                    WHERE session_id = $1 AND seq < $2
                    ORDER BY seq DESC
                    LIMIT $3
                    "#,
                )
                .bind(session_id)
                .bind(before)
                .bind(fetch_limit)
                .fetch_all(&self.db.pool)
                .await
            }
            None => {
                sqlx::query_as(
                    r#"
                    SELECT seq, event_json
                    FROM session_records
                    WHERE session_id = $1
                    ORDER BY seq DESC
                    LIMIT $2
                    "#,
                )
                .bind(session_id)
                .bind(fetch_limit)
                .fetch_all(&self.db.pool)
                .await
            }
        }
        .map_err(|e| AppError::other(format!("get history failed: {e}")))?;

        let has_more = rows.len() > limit;
        rows.truncate(limit);
        rows.reverse();

        let records = rows
            .into_iter()
            .map(|(seq, raw)| {
                serde_json::from_str::<ChatEvent>(&raw)
                    .map(|event| SessionRecord { seq, event })
                    .map_err(|e| {
                        AppError::other(format!("corrupt session entry {session_id}/{seq}: {e}"))
                    })
            })
            .collect::<AppResult<Vec<_>>>()?;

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
        let rows: Vec<(i64, String)> = sqlx::query_as(
            r#"
            SELECT seq, event_json
            FROM session_records
            WHERE session_id = $1 AND seq > $2
            ORDER BY seq ASC
            LIMIT $3
            "#,
        )
        .bind(session_id)
        .bind(after_seq)
        .bind(limit.max(1) as i64)
        .fetch_all(&self.db.pool)
        .await
        .map_err(|e| AppError::other(format!("get entries after failed: {e}")))?;

        rows.into_iter()
            .map(|(seq, raw)| {
                serde_json::from_str::<ChatEvent>(&raw)
                    .map(|event| SessionRecord { seq, event })
                    .map_err(|e| {
                        AppError::other(format!("corrupt session entry {session_id}/{seq}: {e}"))
                    })
            })
            .collect()
    }

    async fn latest_seq(&self, session_id: &str) -> AppResult<i64> {
        let row: Option<(i64,)> =
            sqlx::query_as("SELECT next_seq FROM sessions WHERE id = $1")
                .bind(session_id)
                .fetch_optional(&self.db.pool)
                .await
                .map_err(|e| AppError::other(format!("latest_seq failed: {e}")))?;
        Ok(row.map(|(n,)| (n - 1).max(0)).unwrap_or(0))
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
