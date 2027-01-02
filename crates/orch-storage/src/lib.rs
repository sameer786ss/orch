mod cloud;
mod types;

use std::path::Path;
use std::time::Duration;

use chrono::{SecondsFormat, Utc};
use orch_protocol::{
    CLOUD_DEFAULT_WORKSPACE, DEFAULT_WORKSPACE_LABEL, InteractionDto, InteractionStatus,
    LOCAL_DEFAULT_WORKSPACE, OrchError, OrchResult, RunInfoDto, RunStatus, ThinkingLevel,
    ThreadStatusDto, TimelineBlockDto, ToolPolicyDto, new_id,
};
use serde_json::Value;
use sqlx::FromRow;
use sqlx::postgres::{PgPool, PgPoolOptions};
use sqlx::sqlite::{
    SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteSynchronous,
};
use sqlx::types::Json;

pub use cloud::CloudStore;
pub use types::*;

static PG_MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations/pg");
static SQLITE_MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations/sqlite");

#[must_use]
pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

#[must_use]
pub fn now_millis() -> i64 {
    Utc::now().timestamp_millis()
}

#[must_use]
pub fn is_default_workspace(workspace_uri: &str) -> bool {
    workspace_uri == CLOUD_DEFAULT_WORKSPACE || workspace_uri == LOCAL_DEFAULT_WORKSPACE
}

pub(crate) fn db_err(err: sqlx::Error) -> OrchError {
    OrchError::internal(format!("Database error: {err}"))
}

fn is_unique_violation(err: &sqlx::Error) -> bool {
    err.as_database_error()
        .is_some_and(|e| e.is_unique_violation())
}

fn decode_err(err: String) -> OrchError {
    OrchError::internal(format!("Corrupt database row: {err}"))
}

#[derive(Debug, Clone)]
enum Db {
    Postgres(PgPool),
    Sqlite(SqlitePool),
}

/// Runs `$body` against whichever pool backs the store. `$sql` adapts a Postgres-style
/// query (`$1`, `$2`, …) to the backend: SQLite's `?NNN` placeholders bind by the same index.
macro_rules! with_db {
    ($db:expr, |$pool:ident, $sql:ident| $body:expr) => {
        match $db {
            Db::Postgres($pool) => {
                let $sql = |query: &'static str| query;
                $body
            }
            Db::Sqlite($pool) => {
                let $sql = |query: &'static str| sqlx::AssertSqlSafe(query.replace('$', "?"));
                $body
            }
        }
    };
}

macro_rules! thread_select {
    () => {
        "SELECT t.id, t.title, t.auto_title, t.workspace_uri, w.label AS workspace_label,
                t.model_id, t.thinking_level, t.last_prompt_tokens, t.last_cached_tokens,
                t.total_input_tokens, t.total_output_tokens, t.total_reasoning_tokens, t.total_cached_tokens,
                t.summary, t.summary_up_to_seq, t.task_status_json, t.created_at, t.updated_at,
                r.id AS active_run_id, r.status AS active_run_status
         FROM threads t
         JOIN workspaces w ON w.user_id = t.user_id AND w.workspace_uri = t.workspace_uri
         LEFT JOIN runs r ON r.thread_id = t.id AND r.status IN ('running', 'waiting_interaction')"
    };
}

macro_rules! run_columns {
    () => {
        "id, thread_id, status, started_at, finished_at, error_message"
    };
}

#[derive(FromRow)]
struct ThreadRow {
    id: String,
    title: String,
    auto_title: bool,
    workspace_uri: String,
    workspace_label: String,
    model_id: String,
    #[sqlx(try_from = "String")]
    thinking_level: ThinkingLevel,
    last_prompt_tokens: i64,
    last_cached_tokens: i64,
    total_input_tokens: i64,
    total_output_tokens: i64,
    total_reasoning_tokens: i64,
    total_cached_tokens: i64,
    summary: Option<String>,
    summary_up_to_seq: i64,
    task_status_json: Option<Json<ThreadStatusDto>>,
    created_at: String,
    updated_at: String,
    active_run_id: Option<String>,
    active_run_status: Option<String>,
}

impl ThreadRow {
    fn into_record(self) -> OrchResult<StoredThreadRecord> {
        Ok(StoredThreadRecord {
            id: self.id,
            title: self.title,
            auto_title: self.auto_title,
            workspace_uri: self.workspace_uri,
            workspace_label: self.workspace_label,
            model_id: self.model_id,
            thinking_level: self.thinking_level,
            active_run_id: self.active_run_id,
            active_run_status: self
                .active_run_status
                .map(RunStatus::try_from)
                .transpose()
                .map_err(decode_err)?,
            task_status: self.task_status_json.map(|j| j.0),
            last_prompt_tokens: self.last_prompt_tokens,
            last_cached_tokens: self.last_cached_tokens,
            total_input_tokens: self.total_input_tokens,
            total_output_tokens: self.total_output_tokens,
            total_reasoning_tokens: self.total_reasoning_tokens,
            total_cached_tokens: self.total_cached_tokens,
            summary: self.summary,
            summary_up_to_seq: self.summary_up_to_seq,
            created_at: self.created_at,
            updated_at: self.updated_at,
        })
    }
}

#[derive(FromRow)]
struct WorkspaceRow {
    workspace_uri: String,
    label: String,
    repo_url: Option<String>,
    sandbox_id: Option<String>,
    last_used_at: String,
}

impl From<WorkspaceRow> for StoredWorkspaceRecord {
    fn from(r: WorkspaceRow) -> Self {
        Self {
            workspace_uri: r.workspace_uri,
            label: r.label,
            repo_url: r.repo_url,
            sandbox_id: r.sandbox_id,
            last_used_at: r.last_used_at,
        }
    }
}

#[derive(FromRow)]
struct RunRow {
    id: String,
    thread_id: String,
    #[sqlx(try_from = "String")]
    status: RunStatus,
    started_at: String,
    finished_at: Option<String>,
    error_message: Option<String>,
}

impl From<RunRow> for RunInfoDto {
    fn from(r: RunRow) -> Self {
        Self {
            id: r.id,
            thread_id: r.thread_id,
            status: r.status,
            started_at: r.started_at,
            finished_at: r.finished_at,
            error_message: r.error_message,
        }
    }
}

#[derive(FromRow)]
struct BlockRow {
    payload_json: Json<TimelineBlockDto>,
}

#[derive(FromRow)]
struct LlmMessageRow {
    seq: i64,
    role: String,
    message_json: Json<Value>,
}

#[derive(FromRow)]
struct InteractionRow {
    user_id: String,
    payload_json: Json<InteractionDto>,
}

#[derive(FromRow)]
struct ToolPolicyRow {
    id: String,
    workspace_uri: String,
    pattern: String,
    created_at: String,
}

impl From<ToolPolicyRow> for ToolPolicyDto {
    fn from(r: ToolPolicyRow) -> Self {
        Self {
            id: r.id,
            workspace_uri: r.workspace_uri,
            pattern: r.pattern,
            created_at: r.created_at,
        }
    }
}

#[derive(FromRow)]
struct FileBaselineRow {
    path: String,
    base_content: String,
    latest_content: String,
}

impl From<FileBaselineRow> for StoredFileBaseline {
    fn from(r: FileBaselineRow) -> Self {
        Self {
            path: r.path,
            base_content: r.base_content,
            latest_content: r.latest_content,
        }
    }
}

/// Persistent store shared by the cloud (PostgreSQL) and the desktop (SQLite WAL).
#[derive(Debug, Clone)]
pub struct Storage {
    db: Db,
}

impl Storage {
    /// Connects to PostgreSQL, applies migrations, and returns the shared and cloud-only stores.
    pub async fn open_postgres(database_url: &str) -> OrchResult<(Self, CloudStore)> {
        let pool = PgPoolOptions::new()
            .max_connections(20)
            .acquire_timeout(Duration::from_secs(10))
            .connect(database_url)
            .await
            .map_err(db_err)?;
        PG_MIGRATOR
            .run(&pool)
            .await
            .map_err(|e| OrchError::internal(format!("Postgres migration failed: {e}")))?;
        Ok((
            Self {
                db: Db::Postgres(pool.clone()),
            },
            CloudStore::new(pool),
        ))
    }

    /// Opens (or creates) the desktop SQLite database and applies migrations.
    pub async fn open_sqlite(db_path: &Path) -> OrchResult<Self> {
        let opts = SqliteConnectOptions::new()
            .filename(db_path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(5));
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opts)
            .await
            .map_err(db_err)?;
        SQLITE_MIGRATOR
            .run(&pool)
            .await
            .map_err(|e| OrchError::internal(format!("SQLite migration failed: {e}")))?;
        Ok(Self {
            db: Db::Sqlite(pool),
        })
    }

    pub async fn close(&self) {
        match &self.db {
            Db::Postgres(pool) => pool.close().await,
            Db::Sqlite(pool) => pool.close().await,
        }
    }

    // Workspaces

    pub async fn list_workspaces(&self, user_id: &str) -> OrchResult<Vec<StoredWorkspaceRecord>> {
        let rows: Vec<WorkspaceRow> = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(
                "SELECT workspace_uri, label, repo_url, sandbox_id, last_used_at
                 FROM workspaces WHERE user_id = $1 ORDER BY last_used_at DESC",
            ))
            .bind(user_id)
            .fetch_all(pool)
            .await
        })
        .map_err(db_err)?;
        Ok(rows.into_iter().map(Into::into).collect())
    }

    pub async fn get_workspace(
        &self,
        user_id: &str,
        workspace_uri: &str,
    ) -> OrchResult<Option<StoredWorkspaceRecord>> {
        let row: Option<WorkspaceRow> = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(
                "SELECT workspace_uri, label, repo_url, sandbox_id, last_used_at
                 FROM workspaces WHERE user_id = $1 AND workspace_uri = $2",
            ))
            .bind(user_id)
            .bind(workspace_uri)
            .fetch_optional(pool)
            .await
        })
        .map_err(db_err)?;
        Ok(row.map(Into::into))
    }

    pub async fn upsert_workspace(
        &self,
        input: &UpsertWorkspaceInput,
    ) -> OrchResult<StoredWorkspaceRecord> {
        let now = now_iso();
        let row: WorkspaceRow = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(
                "INSERT INTO workspaces (user_id, workspace_uri, label, repo_url, last_used_at)
                 VALUES ($1, $2, COALESCE($3, $4), $5, $6)
                 ON CONFLICT (user_id, workspace_uri) DO UPDATE SET
                     label = COALESCE($3, workspaces.label),
                     repo_url = COALESCE($5, workspaces.repo_url),
                     last_used_at = $6
                 RETURNING workspace_uri, label, repo_url, sandbox_id, last_used_at",
            ))
            .bind(&input.user_id)
            .bind(&input.workspace_uri)
            .bind(&input.label)
            .bind(DEFAULT_WORKSPACE_LABEL)
            .bind(&input.repo_url)
            .bind(&now)
            .fetch_one(pool)
            .await
        })
        .map_err(db_err)?;
        Ok(row.into())
    }

    /// Attaches a sandbox to an existing workspace. Returns `false` when the workspace is gone.
    pub async fn set_workspace_sandbox_id(
        &self,
        user_id: &str,
        workspace_uri: &str,
        sandbox_id: &str,
    ) -> OrchResult<bool> {
        let now = now_iso();
        let affected = with_db!(&self.db, |pool, sql| {
            sqlx::query(sql(
                "UPDATE workspaces SET sandbox_id = $3, last_used_at = $4
                 WHERE user_id = $1 AND workspace_uri = $2",
            ))
            .bind(user_id)
            .bind(workspace_uri)
            .bind(sandbox_id)
            .bind(&now)
            .execute(pool)
            .await
            .map(|r| r.rows_affected())
        })
        .map_err(db_err)?;
        Ok(affected > 0)
    }

    /// Deletes the workspace; threads, runs, history and policies cascade.
    pub async fn delete_workspace(&self, user_id: &str, workspace_uri: &str) -> OrchResult<bool> {
        let affected = with_db!(&self.db, |pool, sql| {
            sqlx::query(sql(
                "DELETE FROM workspaces WHERE user_id = $1 AND workspace_uri = $2",
            ))
            .bind(user_id)
            .bind(workspace_uri)
            .execute(pool)
            .await
            .map(|r| r.rows_affected())
        })
        .map_err(db_err)?;
        Ok(affected > 0)
    }

    // Threads

    pub async fn list_threads(&self, user_id: &str) -> OrchResult<Vec<StoredThreadRecord>> {
        let rows: Vec<ThreadRow> = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(concat!(
                thread_select!(),
                " WHERE t.user_id = $1 ORDER BY t.updated_at DESC"
            )))
            .bind(user_id)
            .fetch_all(pool)
            .await
        })
        .map_err(db_err)?;
        rows.into_iter().map(ThreadRow::into_record).collect()
    }

    pub async fn get_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> OrchResult<Option<StoredThreadRecord>> {
        let row: Option<ThreadRow> = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(concat!(
                thread_select!(),
                " WHERE t.id = $1 AND t.user_id = $2"
            )))
            .bind(thread_id)
            .bind(user_id)
            .fetch_optional(pool)
            .await
        })
        .map_err(db_err)?;
        row.map(ThreadRow::into_record).transpose()
    }

    pub async fn create_thread(&self, input: &CreateThreadInput) -> OrchResult<StoredThreadRecord> {
        let id = new_id("thr");
        let now = now_iso();
        with_db!(&self.db, |pool, sql| {
            sqlx::query(sql(
                "INSERT INTO threads (id, user_id, title, auto_title, workspace_uri, model_id,
                                      thinking_level, created_at, updated_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)",
            ))
            .bind(&id)
            .bind(&input.user_id)
            .bind(&input.title)
            .bind(input.auto_title)
            .bind(&input.workspace_uri)
            .bind(&input.model_id)
            .bind(input.thinking_level.as_str())
            .bind(&now)
            .execute(pool)
            .await
            .map(|_| ())
        })
        .map_err(db_err)?;
        self.get_thread(&input.user_id, &id)
            .await?
            .ok_or_else(|| OrchError::internal("Created thread is missing"))
    }

    pub async fn update_thread(
        &self,
        user_id: &str,
        thread_id: &str,
        patch: ThreadPatch,
    ) -> OrchResult<Option<StoredThreadRecord>> {
        let (summary_set, summary_text, summary_seq) = match patch.summary {
            Some((text, seq)) => (true, Some(text), Some(seq)),
            None => (false, None, None),
        };
        let task_status_set = patch.task_status.is_some();
        let task_status = patch.task_status.flatten().map(Json);
        let usage = patch.usage_delta.unwrap_or_default();
        let now = now_iso();
        let affected = with_db!(&self.db, |pool, sql| {
            sqlx::query(sql(
                "UPDATE threads SET
                     title = COALESCE($3, title),
                     auto_title = COALESCE($4, auto_title),
                     model_id = COALESCE($5, model_id),
                     thinking_level = COALESCE($6, thinking_level),
                     last_prompt_tokens = COALESCE($7, last_prompt_tokens),
                     last_cached_tokens = COALESCE($8, last_cached_tokens),
                     total_input_tokens = total_input_tokens + $16,
                     total_output_tokens = total_output_tokens + $17,
                     total_reasoning_tokens = total_reasoning_tokens + $18,
                     total_cached_tokens = total_cached_tokens + $19,
                     summary = CASE WHEN $9 THEN $10 ELSE summary END,
                     summary_up_to_seq = COALESCE($11, summary_up_to_seq),
                     task_status_json = CASE WHEN $12 THEN $13 ELSE task_status_json END,
                     updated_at = CASE WHEN $14 THEN $15 ELSE updated_at END
                 WHERE id = $1 AND user_id = $2",
            ))
            .bind(thread_id)
            .bind(user_id)
            .bind(&patch.title)
            .bind(patch.auto_title)
            .bind(&patch.model_id)
            .bind(patch.thinking_level.map(ThinkingLevel::as_str))
            .bind(patch.last_prompt_tokens)
            .bind(patch.last_cached_tokens)
            .bind(summary_set)
            .bind(&summary_text)
            .bind(summary_seq)
            .bind(task_status_set)
            .bind(&task_status)
            .bind(patch.touch)
            .bind(&now)
            .bind(usage.input_tokens.max(0))
            .bind(usage.output_tokens.max(0))
            .bind(usage.reasoning_tokens.max(0))
            .bind(usage.cached_tokens.max(0))
            .execute(pool)
            .await
            .map(|r| r.rows_affected())
        })
        .map_err(db_err)?;
        if affected == 0 {
            return Ok(None);
        }
        self.get_thread(user_id, thread_id).await
    }

    pub async fn delete_thread(&self, user_id: &str, thread_id: &str) -> OrchResult<bool> {
        let affected = with_db!(&self.db, |pool, sql| {
            sqlx::query(sql("DELETE FROM threads WHERE id = $1 AND user_id = $2"))
                .bind(thread_id)
                .bind(user_id)
                .execute(pool)
                .await
                .map(|r| r.rows_affected())
        })
        .map_err(db_err)?;
        Ok(affected > 0)
    }

    // Runs

    pub async fn create_run(&self, thread_id: &str, user_id: &str) -> OrchResult<RunInfoDto> {
        let id = new_id("run");
        let started_at = now_iso();
        let res = with_db!(&self.db, |pool, sql| {
            sqlx::query(sql(
                "INSERT INTO runs (id, thread_id, user_id, status, started_at)
                 VALUES ($1, $2, $3, 'running', $4)",
            ))
            .bind(&id)
            .bind(thread_id)
            .bind(user_id)
            .bind(&started_at)
            .execute(pool)
            .await
            .map(|_| ())
        });
        match res {
            Ok(()) => Ok(RunInfoDto {
                id,
                thread_id: thread_id.to_string(),
                status: RunStatus::Running,
                started_at,
                finished_at: None,
                error_message: None,
            }),
            Err(err) if is_unique_violation(&err) => Err(OrchError::conflict(
                "A run is already active on this thread; use steer instead.",
            )),
            Err(err) => Err(db_err(err)),
        }
    }

    pub async fn get_run(&self, user_id: &str, run_id: &str) -> OrchResult<Option<RunInfoDto>> {
        let row: Option<RunRow> = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(concat!(
                "SELECT ",
                run_columns!(),
                " FROM runs WHERE id = $1 AND user_id = $2"
            )))
            .bind(run_id)
            .bind(user_id)
            .fetch_optional(pool)
            .await
        })
        .map_err(db_err)?;
        Ok(row.map(Into::into))
    }

    pub async fn get_active_run(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> OrchResult<Option<RunInfoDto>> {
        let row: Option<RunRow> = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(concat!(
                "SELECT ",
                run_columns!(),
                " FROM runs WHERE user_id = $1 AND thread_id = $2
                   AND status IN ('running', 'waiting_interaction')"
            )))
            .bind(user_id)
            .bind(thread_id)
            .fetch_optional(pool)
            .await
        })
        .map_err(db_err)?;
        Ok(row.map(Into::into))
    }

    /// Switches an active run between `running` and `waiting_interaction`.
    pub async fn set_run_status(&self, run_id: &str, status: RunStatus) -> OrchResult<RunInfoDto> {
        let row: RunRow = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(concat!(
                "UPDATE runs SET status = $2 WHERE id = $1 RETURNING ",
                run_columns!()
            )))
            .bind(run_id)
            .bind(status.as_str())
            .fetch_one(pool)
            .await
        })
        .map_err(db_err)?;
        Ok(row.into())
    }

    pub async fn finish_run(
        &self,
        run_id: &str,
        status: RunStatus,
        error_message: Option<&str>,
    ) -> OrchResult<RunInfoDto> {
        let now = now_iso();
        let row: RunRow = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(concat!(
                "UPDATE runs SET status = $2, finished_at = $3, error_message = $4 WHERE id = $1 RETURNING ",
                run_columns!()
            )))
            .bind(run_id)
            .bind(status.as_str())
            .bind(&now)
            .bind(error_message)
            .fetch_one(pool)
            .await
        })
        .map_err(db_err)?;
        Ok(row.into())
    }

    /// Fails every active run, closes its open blocks and expires its pending interactions.
    /// The cloud runs a single instance, so every active run belongs to the previous process.
    pub async fn reconcile_interrupted_runs(&self, reason: &str) -> OrchResult<()> {
        let now = now_iso();
        let now_ms = now_millis();
        with_db!(&self.db, |pool, sql| {
            async {
                let mut tx = pool.begin().await?;
                let blocks: Vec<BlockRow> = sqlx::query_as(sql(
                    "SELECT b.payload_json FROM timeline_blocks b
                     JOIN runs r ON r.id = b.run_id
                     WHERE r.status IN ('running', 'waiting_interaction') AND b.finished_at IS NULL",
                ))
                .fetch_all(&mut *tx)
                .await?;
                for row in blocks {
                    let mut block = row.payload_json.0;
                    block.close_interrupted(now_ms, reason);
                    sqlx::query(sql(
                        "UPDATE timeline_blocks SET payload_json = $2, finished_at = $3 WHERE id = $1",
                    ))
                    .bind(&block.id)
                    .bind(Json(&block))
                    .bind(block.finished_at)
                    .execute(&mut *tx)
                    .await?;
                }

                let pending: Vec<InteractionRow> = sqlx::query_as(sql(
                    "SELECT user_id, payload_json FROM interactions WHERE status = 'pending'",
                ))
                .fetch_all(&mut *tx)
                .await?;
                for row in pending {
                    let mut interaction = row.payload_json.0;
                    interaction.status = InteractionStatus::Expired;
                    interaction.resolved_at = Some(now.clone());
                    sqlx::query(sql(
                        "UPDATE interactions SET status = 'expired', payload_json = $2 WHERE id = $1",
                    ))
                    .bind(&interaction.id)
                    .bind(Json(&interaction))
                    .execute(&mut *tx)
                    .await?;
                }

                sqlx::query(sql(
                    "UPDATE runs SET status = 'failed', finished_at = $1, error_message = $2
                     WHERE status IN ('running', 'waiting_interaction')",
                ))
                .bind(&now)
                .bind(reason)
                .execute(&mut *tx)
                .await?;
                tx.commit().await
            }
            .await
        })
        .map_err(db_err)
    }

    // Timeline blocks

    pub async fn list_blocks(&self, thread_id: &str) -> OrchResult<Vec<TimelineBlockDto>> {
        let rows: Vec<BlockRow> = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(
                "SELECT payload_json FROM timeline_blocks WHERE thread_id = $1 ORDER BY seq ASC",
            ))
            .bind(thread_id)
            .fetch_all(pool)
            .await
        })
        .map_err(db_err)?;
        Ok(rows.into_iter().map(|r| r.payload_json.0).collect())
    }

    /// Assigns the next per-thread sequence number and persists the block.
    pub async fn insert_block(&self, mut block: TimelineBlockDto) -> OrchResult<TimelineBlockDto> {
        with_db!(&self.db, |pool, sql| {
            async {
                let mut tx = pool.begin().await?;
                let seq: i64 = sqlx::query_scalar(sql(
                    "UPDATE threads SET next_block_seq = next_block_seq + 1
                     WHERE id = $1 RETURNING next_block_seq",
                ))
                .bind(&block.thread_id)
                .fetch_one(&mut *tx)
                .await?;
                block.seq = seq;
                sqlx::query(sql(
                    "INSERT INTO timeline_blocks (id, thread_id, run_id, seq, kind, payload_json, started_at, finished_at)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
                ))
                .bind(&block.id)
                .bind(&block.thread_id)
                .bind(&block.run_id)
                .bind(block.seq)
                .bind(block.body.kind_str())
                .bind(Json(&block))
                .bind(block.started_at)
                .bind(block.finished_at)
                .execute(&mut *tx)
                .await?;
                tx.commit().await
            }
            .await
        })
        .map_err(db_err)?;
        Ok(block)
    }

    pub async fn update_block(&self, block: &TimelineBlockDto) -> OrchResult<()> {
        with_db!(&self.db, |pool, sql| {
            sqlx::query(sql(
                "UPDATE timeline_blocks SET payload_json = $2, finished_at = $3 WHERE id = $1",
            ))
            .bind(&block.id)
            .bind(Json(block))
            .bind(block.finished_at)
            .execute(pool)
            .await
            .map(|_| ())
        })
        .map_err(db_err)
    }

    // LLM transcript

    pub async fn list_llm_messages(
        &self,
        thread_id: &str,
        after_seq: i64,
    ) -> OrchResult<Vec<StoredLlmMessage>> {
        let rows: Vec<LlmMessageRow> = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(
                "SELECT seq, role, message_json FROM llm_messages
                 WHERE thread_id = $1 AND seq > $2 ORDER BY seq ASC",
            ))
            .bind(thread_id)
            .bind(after_seq)
            .fetch_all(pool)
            .await
        })
        .map_err(db_err)?;
        Ok(rows
            .into_iter()
            .map(|r| StoredLlmMessage {
                seq: r.seq,
                role: r.role,
                message: r.message_json.0,
            })
            .collect())
    }

    /// Appends a message to the thread transcript and returns its sequence number.
    pub async fn append_llm_message(
        &self,
        thread_id: &str,
        role: &str,
        message: &Value,
    ) -> OrchResult<i64> {
        let id = new_id("msg");
        let now = now_iso();
        with_db!(&self.db, |pool, sql| {
            async {
                let mut tx = pool.begin().await?;
                let seq: i64 = sqlx::query_scalar(sql(
                    "UPDATE threads SET next_message_seq = next_message_seq + 1
                     WHERE id = $1 RETURNING next_message_seq",
                ))
                .bind(thread_id)
                .fetch_one(&mut *tx)
                .await?;
                sqlx::query(sql(
                    "INSERT INTO llm_messages (id, thread_id, seq, role, message_json, created_at)
                     VALUES ($1, $2, $3, $4, $5, $6)",
                ))
                .bind(&id)
                .bind(thread_id)
                .bind(seq)
                .bind(role)
                .bind(Json(message))
                .bind(&now)
                .execute(&mut *tx)
                .await?;
                tx.commit().await?;
                Ok::<i64, sqlx::Error>(seq)
            }
            .await
        })
        .map_err(db_err)
    }

    // Interactions

    pub async fn create_interaction(
        &self,
        user_id: &str,
        interaction: &InteractionDto,
    ) -> OrchResult<()> {
        with_db!(&self.db, |pool, sql| {
            sqlx::query(sql(
                "INSERT INTO interactions (id, run_id, thread_id, user_id, kind, status, payload_json, created_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
            ))
            .bind(&interaction.id)
            .bind(&interaction.run_id)
            .bind(&interaction.thread_id)
            .bind(user_id)
            .bind(interaction.kind.kind_str())
            .bind(interaction.status.as_str())
            .bind(Json(interaction))
            .bind(&interaction.created_at)
            .execute(pool)
            .await
            .map(|_| ())
        })
        .map_err(db_err)
    }

    pub async fn get_interaction(
        &self,
        interaction_id: &str,
    ) -> OrchResult<Option<StoredInteractionRecord>> {
        let row: Option<InteractionRow> = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(
                "SELECT user_id, payload_json FROM interactions WHERE id = $1",
            ))
            .bind(interaction_id)
            .fetch_optional(pool)
            .await
        })
        .map_err(db_err)?;
        Ok(row.map(|r| StoredInteractionRecord {
            user_id: r.user_id,
            interaction: r.payload_json.0,
        }))
    }

    pub async fn list_pending_interactions(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> OrchResult<Vec<InteractionDto>> {
        let rows: Vec<InteractionRow> = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(
                "SELECT user_id, payload_json FROM interactions
                 WHERE user_id = $1 AND thread_id = $2 AND status = 'pending'
                 ORDER BY created_at ASC",
            ))
            .bind(user_id)
            .bind(thread_id)
            .fetch_all(pool)
            .await
        })
        .map_err(db_err)?;
        Ok(rows.into_iter().map(|r| r.payload_json.0).collect())
    }

    /// Stores a resolved interaction if it is still pending. Returns `false` when it was already settled.
    pub async fn resolve_interaction(&self, resolved: &InteractionDto) -> OrchResult<bool> {
        let affected = with_db!(&self.db, |pool, sql| {
            sqlx::query(sql(
                "UPDATE interactions SET status = $2, payload_json = $3
                 WHERE id = $1 AND status = 'pending'",
            ))
            .bind(&resolved.id)
            .bind(resolved.status.as_str())
            .bind(Json(resolved))
            .execute(pool)
            .await
            .map(|r| r.rows_affected())
        })
        .map_err(db_err)?;
        Ok(affected > 0)
    }

    pub async fn expire_pending_interactions(
        &self,
        run_id: &str,
    ) -> OrchResult<Vec<StoredInteractionRecord>> {
        let now = now_iso();
        with_db!(&self.db, |pool, sql| {
            async {
                let mut tx = pool.begin().await?;
                let rows: Vec<InteractionRow> = sqlx::query_as(sql(
                    "SELECT user_id, payload_json FROM interactions
                     WHERE run_id = $1 AND status = 'pending'",
                ))
                .bind(run_id)
                .fetch_all(&mut *tx)
                .await?;
                let mut expired = Vec::with_capacity(rows.len());
                for row in rows {
                    let mut interaction = row.payload_json.0;
                    interaction.status = InteractionStatus::Expired;
                    interaction.resolved_at = Some(now.clone());
                    sqlx::query(sql(
                        "UPDATE interactions SET status = 'expired', payload_json = $2 WHERE id = $1",
                    ))
                    .bind(&interaction.id)
                    .bind(Json(&interaction))
                    .execute(&mut *tx)
                    .await?;
                    expired.push(StoredInteractionRecord {
                        user_id: row.user_id,
                        interaction,
                    });
                }
                tx.commit().await?;
                Ok::<_, sqlx::Error>(expired)
            }
            .await
        })
        .map_err(db_err)
    }

    // Tool policies

    pub async fn list_tool_policies(&self, user_id: &str) -> OrchResult<Vec<ToolPolicyDto>> {
        let rows: Vec<ToolPolicyRow> = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(
                "SELECT id, workspace_uri, pattern, created_at FROM tool_policies
                 WHERE user_id = $1 ORDER BY created_at DESC",
            ))
            .bind(user_id)
            .fetch_all(pool)
            .await
        })
        .map_err(db_err)?;
        Ok(rows.into_iter().map(Into::into).collect())
    }

    /// Saves an approval policy; re-saving an identical policy returns the existing row.
    pub async fn create_tool_policy(
        &self,
        user_id: &str,
        workspace_uri: &str,
        pattern: &str,
    ) -> OrchResult<ToolPolicyDto> {
        let id = new_id("pol");
        let now = now_iso();
        let row: ToolPolicyRow = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(
                "INSERT INTO tool_policies (id, user_id, workspace_uri, pattern, created_at)
                 VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (user_id, workspace_uri, pattern) DO UPDATE SET pattern = excluded.pattern
                 RETURNING id, workspace_uri, pattern, created_at",
            ))
            .bind(&id)
            .bind(user_id)
            .bind(workspace_uri)
            .bind(pattern)
            .bind(&now)
            .fetch_one(pool)
            .await
        })
        .map_err(db_err)?;
        Ok(row.into())
    }

    pub async fn delete_tool_policy(&self, user_id: &str, id: &str) -> OrchResult<bool> {
        let affected = with_db!(&self.db, |pool, sql| {
            sqlx::query(sql("DELETE FROM tool_policies WHERE id = $1 AND user_id = $2"))
                .bind(id)
                .bind(user_id)
                .execute(pool)
                .await
                .map(|r| r.rows_affected())
        })
        .map_err(db_err)?;
        Ok(affected > 0)
    }

    /// True when a saved policy allows `command` (already normalized) in the workspace.
    pub async fn is_command_allowed(
        &self,
        user_id: &str,
        workspace_uri: &str,
        command: &str,
    ) -> OrchResult<bool> {
        let count: i64 = with_db!(&self.db, |pool, sql| {
            sqlx::query_scalar(sql(
                "SELECT COUNT(*) FROM tool_policies
                 WHERE user_id = $1 AND workspace_uri = $2 AND (pattern = '*' OR pattern = $3)",
            ))
            .bind(user_id)
            .bind(workspace_uri)
            .bind(command)
            .fetch_one(pool)
            .await
        })
        .map_err(db_err)?;
        Ok(count > 0)
    }

    // Thread file baselines

    pub async fn record_file_baseline(
        &self,
        thread_id: &str,
        path: &str,
        base_content: &str,
        latest_content: &str,
    ) -> OrchResult<()> {
        let now = now_iso();
        with_db!(&self.db, |pool, sql| {
            sqlx::query(sql(
                "INSERT INTO thread_file_baselines (thread_id, path, base_content, latest_content, created_at, updated_at)
                 VALUES ($1, $2, $3, $4, $5, $5)
                 ON CONFLICT (thread_id, path) DO UPDATE SET
                     latest_content = excluded.latest_content,
                     updated_at = excluded.updated_at",
            ))
            .bind(thread_id)
            .bind(path)
            .bind(base_content)
            .bind(latest_content)
            .bind(&now)
            .execute(pool)
            .await
            .map(|_| ())
        })
        .map_err(db_err)?;
        Ok(())
    }

    pub async fn get_file_baseline(
        &self,
        thread_id: &str,
        path: &str,
    ) -> OrchResult<Option<StoredFileBaseline>> {
        let row: Option<FileBaselineRow> = with_db!(&self.db, |pool, sql| {
            sqlx::query_as(sql(
                "SELECT path, base_content, latest_content FROM thread_file_baselines
                 WHERE thread_id = $1 AND path = $2",
            ))
            .bind(thread_id)
            .bind(path)
            .fetch_optional(pool)
            .await
        })
        .map_err(db_err)?;
        Ok(row.map(Into::into))
    }
}
