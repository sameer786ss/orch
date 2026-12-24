use std::collections::HashMap;

use orch_protocol::{
    BudgetStatusDto, CLOUD_DEFAULT_WORKSPACE, DEFAULT_WORKSPACE_LABEL, InteractionDto,
    LOCAL_DEFAULT_WORKSPACE, OrchError, OrchResult, RunInfoDto, RunStatus, ThreadStatusDto,
    TimelineBlockDto, ToolPolicyDto,
};
use rust_decimal::Decimal;
use serde_json::Value;
use sqlx::postgres::PgPoolOptions;
use sqlx::types::Json;
use sqlx::{FromRow, PgPool};

use crate::shared::{
    apply_interaction_resolution, close_stale_block, compute_budget_status, expire_interaction,
    map_sqlx_err, matches_command_policy, millis_to_iso, now_iso, now_millis, parse_policy_scope,
    parse_push_platform, parse_thinking_level, policy_scope_str, run_row_to_dto,
    thinking_level_str,
};
use crate::types::{
    AuthHandoffRecord, CreateThreadInput, CreateToolPolicyInput, InteractionResolution,
    PhoneClaimResult, StoredInteractionRecord, StoredLlmMessage, StoredPushEndpoint,
    StoredThreadRecord, StoredWorkspaceRecord, ThreadPatch, UpsertPushEndpointInput,
    UpsertWorkspaceInput,
};

static PG_MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations/pg");

#[derive(Debug, Clone)]
pub struct PgStorage {
    pool: PgPool,
}

#[derive(Debug, FromRow)]
struct WorkspaceRow {
    user_id: String,
    workspace_uri: String,
    label: String,
    repo_url: Option<String>,
    sandbox_id: Option<String>,
    last_used_at: String,
}

impl From<WorkspaceRow> for StoredWorkspaceRecord {
    fn from(r: WorkspaceRow) -> Self {
        Self {
            user_id: r.user_id,
            workspace_uri: r.workspace_uri,
            label: r.label,
            repo_url: r.repo_url,
            sandbox_id: r.sandbox_id,
            last_used_at: r.last_used_at,
        }
    }
}

#[derive(Debug, FromRow)]
struct ThreadRow {
    id: String,
    user_id: String,
    title: String,
    workspace_uri: String,
    workspace_label: String,
    model_id: String,
    thinking_level: String,
    last_prompt_tokens: i32,
    summary: Option<String>,
    summary_up_to_seq: i32,
    task_status_json: Option<Json<ThreadStatusDto>>,
    created_at: String,
    updated_at: String,
}

impl ThreadRow {
    fn into_record(self, active_run: Option<RunInfoDto>) -> StoredThreadRecord {
        StoredThreadRecord {
            id: self.id,
            user_id: self.user_id,
            title: self.title,
            workspace_uri: self.workspace_uri,
            workspace_label: self.workspace_label,
            model_id: self.model_id,
            thinking_level: parse_thinking_level(&self.thinking_level),
            active_run_id: active_run.as_ref().map(|r| r.id.clone()),
            active_run_status: active_run.as_ref().map(|r| r.status),
            task_status: self.task_status_json.map(|j| j.0),
            last_prompt_tokens: i64::from(self.last_prompt_tokens),
            summary: self.summary,
            summary_up_to_seq: i64::from(self.summary_up_to_seq),
            created_at: self.created_at,
            updated_at: self.updated_at,
        }
    }
}

#[derive(Debug, FromRow)]
struct RunRow {
    id: String,
    thread_id: String,
    status: String,
    started_at: String,
    finished_at: Option<String>,
    error_message: Option<String>,
}

impl From<RunRow> for RunInfoDto {
    fn from(r: RunRow) -> Self {
        run_row_to_dto(
            r.id,
            r.thread_id,
            &r.status,
            r.started_at,
            r.finished_at,
            r.error_message,
        )
    }
}

#[derive(Debug, FromRow)]
struct BlockRow {
    id: String,
    payload_json: Json<TimelineBlockDto>,
    finished_at: Option<String>,
}

#[derive(Debug, FromRow)]
struct LlmMessageRow {
    id: String,
    thread_id: String,
    seq: i32,
    role: String,
    message_json: Json<Value>,
    created_at: String,
}

#[derive(Debug, FromRow)]
struct InteractionRow {
    id: String,
    user_id: String,
    payload_json: Json<InteractionDto>,
}

#[derive(Debug, FromRow)]
struct ToolPolicyRow {
    id: String,
    scope: String,
    workspace_uri: Option<String>,
    tool_name: String,
    pattern: String,
    decision: String,
    created_at: String,
}

impl From<ToolPolicyRow> for ToolPolicyDto {
    fn from(r: ToolPolicyRow) -> Self {
        Self {
            id: r.id,
            scope: parse_policy_scope(&r.scope),
            workspace_uri: r.workspace_uri,
            tool_name: r.tool_name,
            pattern: r.pattern,
            decision: r.decision,
            created_at: r.created_at,
        }
    }
}

#[derive(Debug, FromRow)]
struct VerifiedUserRow {
    firebase_uid: String,
}

#[derive(Debug, FromRow)]
struct AuthHandoffRow {
    code: String,
    code_challenge: String,
    firebase_uid: String,
    expires_at: String,
}

#[derive(Debug, FromRow)]
struct PushEndpointRow {
    id: String,
    user_id: String,
    platform: String,
    fcm_token: Option<String>,
    web_subscription_json: Option<Json<Value>>,
    device_label: Option<String>,
    updated_at: String,
}

impl PgStorage {
    pub async fn connect(database_url: &str) -> OrchResult<Self> {
        let pool = PgPoolOptions::new()
            .max_connections(20)
            .acquire_timeout(std::time::Duration::from_secs(10))
            .idle_timeout(std::time::Duration::from_secs(20))
            .connect(database_url)
            .await
            .map_err(map_sqlx_err)?;
        Ok(Self { pool })
    }

    #[must_use]
    pub const fn from_pool(pool: PgPool) -> Self {
        Self { pool }
    }

    pub async fn init(&self) -> OrchResult<()> {
        PG_MIGRATOR
            .run(&self.pool)
            .await
            .map_err(|e| OrchError::internal(format!("Postgres migration error: {e}")))
    }

    pub async fn close(&self) {
        self.pool.close().await;
    }

    // Workspaces
    pub async fn list_workspaces(&self, user_id: &str) -> OrchResult<Vec<StoredWorkspaceRecord>> {
        let rows: Vec<WorkspaceRow> = sqlx::query_as(
            "SELECT user_id, workspace_uri, label, repo_url, sandbox_id, last_used_at
             FROM workspace_sandboxes
             WHERE user_id = $1
             ORDER BY last_used_at DESC",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(rows.into_iter().map(Into::into).collect())
    }

    pub async fn get_workspace(
        &self,
        user_id: &str,
        workspace_uri: &str,
    ) -> OrchResult<Option<StoredWorkspaceRecord>> {
        let row: Option<WorkspaceRow> = sqlx::query_as(
            "SELECT user_id, workspace_uri, label, repo_url, sandbox_id, last_used_at
             FROM workspace_sandboxes
             WHERE user_id = $1 AND workspace_uri = $2
             LIMIT 1",
        )
        .bind(user_id)
        .bind(workspace_uri)
        .fetch_optional(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(row.map(Into::into))
    }

    pub async fn upsert_workspace(
        &self,
        input: UpsertWorkspaceInput,
    ) -> OrchResult<StoredWorkspaceRecord> {
        let now = now_iso();
        let trimmed_label = input.label.trim().to_string();
        let insert_label = if trimmed_label.is_empty() {
            DEFAULT_WORKSPACE_LABEL.to_string()
        } else {
            trimmed_label.clone()
        };
        let label_update = if trimmed_label.is_empty() {
            None
        } else {
            Some(trimmed_label)
        };

        let row: WorkspaceRow = sqlx::query_as(
            "INSERT INTO workspace_sandboxes (user_id, workspace_uri, label, repo_url, sandbox_id, last_used_at)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (user_id, workspace_uri) DO UPDATE SET
                 label = COALESCE($7, workspace_sandboxes.label),
                 repo_url = CASE WHEN $8 THEN $4 ELSE workspace_sandboxes.repo_url END,
                 sandbox_id = CASE WHEN $9 THEN $5 ELSE workspace_sandboxes.sandbox_id END,
                 last_used_at = $6
             RETURNING user_id, workspace_uri, label, repo_url, sandbox_id, last_used_at",
        )
        .bind(&input.user_id)
        .bind(&input.workspace_uri)
        .bind(&insert_label)
        .bind(&input.repo_url)
        .bind(&input.sandbox_id)
        .bind(&now)
        .bind(&label_update)
        .bind(input.repo_url.is_some())
        .bind(input.sandbox_id.is_some())
        .fetch_one(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(row.into())
    }

    pub async fn set_workspace_sandbox_id(
        &self,
        user_id: &str,
        workspace_uri: &str,
        sandbox_id: &str,
    ) -> OrchResult<bool> {
        let now = now_iso();
        if workspace_uri == CLOUD_DEFAULT_WORKSPACE || workspace_uri == LOCAL_DEFAULT_WORKSPACE {
            sqlx::query(
                "INSERT INTO workspace_sandboxes (user_id, workspace_uri, label, repo_url, sandbox_id, last_used_at)
                 VALUES ($1, $2, $3, NULL, $4, $5)
                 ON CONFLICT (user_id, workspace_uri) DO UPDATE SET
                     sandbox_id = $4,
                     last_used_at = $5",
            )
            .bind(user_id)
            .bind(workspace_uri)
            .bind(DEFAULT_WORKSPACE_LABEL)
            .bind(sandbox_id)
            .bind(&now)
            .execute(&self.pool)
            .await
            .map_err(map_sqlx_err)?;
            return Ok(true);
        }

        let res = sqlx::query(
            "UPDATE workspace_sandboxes
             SET sandbox_id = $3, last_used_at = $4
             WHERE user_id = $1 AND workspace_uri = $2",
        )
        .bind(user_id)
        .bind(workspace_uri)
        .bind(sandbox_id)
        .bind(&now)
        .execute(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(res.rows_affected() > 0)
    }

    pub async fn delete_workspace(&self, user_id: &str, workspace_uri: &str) -> OrchResult<bool> {
        let mut tx = self.pool.begin().await.map_err(map_sqlx_err)?;
        let ws_res = sqlx::query(
            "DELETE FROM workspace_sandboxes WHERE user_id = $1 AND workspace_uri = $2",
        )
        .bind(user_id)
        .bind(workspace_uri)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        let thr_res =
            sqlx::query("DELETE FROM threads WHERE user_id = $1 AND workspace_uri = $2")
                .bind(user_id)
                .bind(workspace_uri)
                .execute(&mut *tx)
                .await
                .map_err(map_sqlx_err)?;

        if ws_res.rows_affected() == 0 && thr_res.rows_affected() == 0 {
            tx.commit().await.map_err(map_sqlx_err)?;
            return Ok(false);
        }

        sqlx::query(
            "DELETE FROM tool_policies
             WHERE user_id = $1 AND scope = 'workspace' AND workspace_uri = $2",
        )
        .bind(user_id)
        .bind(workspace_uri)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        tx.commit().await.map_err(map_sqlx_err)?;
        Ok(true)
    }

    // Threads
    pub async fn list_threads(&self, user_id: &str) -> OrchResult<Vec<StoredThreadRecord>> {
        let thread_rows: Vec<ThreadRow> = sqlx::query_as(
            "SELECT id, user_id, title, workspace_uri, workspace_label, model_id, thinking_level,
                    last_prompt_tokens, summary, summary_up_to_seq, task_status_json, created_at, updated_at
             FROM threads
             WHERE user_id = $1
             ORDER BY updated_at DESC",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await
        .map_err(map_sqlx_err)?;

        let active_runs: Vec<RunRow> = sqlx::query_as(
            "SELECT id, thread_id, status, started_at, finished_at, error_message
             FROM runs
             WHERE user_id = $1 AND status IN ('running', 'waiting_interaction')
             ORDER BY started_at ASC",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await
        .map_err(map_sqlx_err)?;

        let mut active_by_thread: HashMap<String, RunInfoDto> = HashMap::new();
        for r in active_runs {
            let dto: RunInfoDto = r.into();
            active_by_thread.insert(dto.thread_id.clone(), dto);
        }

        Ok(thread_rows
            .into_iter()
            .map(|row| {
                let active = active_by_thread.remove(&row.id);
                row.into_record(active)
            })
            .collect())
    }

    pub async fn get_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> OrchResult<Option<StoredThreadRecord>> {
        let row: Option<ThreadRow> = sqlx::query_as(
            "SELECT id, user_id, title, workspace_uri, workspace_label, model_id, thinking_level,
                    last_prompt_tokens, summary, summary_up_to_seq, task_status_json, created_at, updated_at
             FROM threads
             WHERE id = $1 AND user_id = $2
             LIMIT 1",
        )
        .bind(thread_id)
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(map_sqlx_err)?;

        let Some(thread) = row else {
            return Ok(None);
        };
        let active = self.get_active_run_for_thread(user_id, thread_id).await?;
        Ok(Some(thread.into_record(active)))
    }

    pub async fn create_thread(&self, input: CreateThreadInput) -> OrchResult<StoredThreadRecord> {
        let now = now_iso();
        let thinking = thinking_level_str(input.thinking_level);
        sqlx::query(
            "INSERT INTO threads (id, user_id, title, workspace_uri, workspace_label, model_id,
                                  thinking_level, last_prompt_tokens, summary, summary_up_to_seq,
                                  task_status_json, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 0, NULL, 0, NULL, $8, $8)",
        )
        .bind(&input.id)
        .bind(&input.user_id)
        .bind(&input.title)
        .bind(&input.workspace_uri)
        .bind(&input.workspace_label)
        .bind(&input.model_id)
        .bind(thinking)
        .bind(&now)
        .execute(&self.pool)
        .await
        .map_err(map_sqlx_err)?;

        Ok(StoredThreadRecord {
            id: input.id,
            user_id: input.user_id,
            title: input.title,
            workspace_uri: input.workspace_uri,
            workspace_label: input.workspace_label,
            model_id: input.model_id,
            thinking_level: input.thinking_level,
            active_run_id: None,
            active_run_status: None,
            task_status: None,
            last_prompt_tokens: 0,
            summary: None,
            summary_up_to_seq: 0,
            created_at: now.clone(),
            updated_at: now,
        })
    }

    pub async fn update_thread(
        &self,
        user_id: &str,
        thread_id: &str,
        patch: ThreadPatch,
    ) -> OrchResult<Option<StoredThreadRecord>> {
        let updated_at = patch.updated_at.unwrap_or_else(now_iso);
        let thinking_opt = patch.thinking_level.map(thinking_level_str);
        let last_tokens_opt = patch.last_prompt_tokens.map(|v| v as i32);
        let summary_set = patch.summary.is_some();
        let summary_val = patch.summary.flatten();
        let summary_seq_opt = patch.summary_up_to_seq.map(|v| v as i32);
        let task_status_set = patch.task_status.is_some();
        let task_status_val = patch.task_status.flatten().map(Json);

        let row: Option<ThreadRow> = sqlx::query_as(
            "UPDATE threads SET
                 title = COALESCE($3, title),
                 model_id = COALESCE($4, model_id),
                 thinking_level = COALESCE($5, thinking_level),
                 workspace_uri = COALESCE($6, workspace_uri),
                 workspace_label = COALESCE($7, workspace_label),
                 last_prompt_tokens = COALESCE($8, last_prompt_tokens),
                 summary = CASE WHEN $9 THEN $10 ELSE summary END,
                 summary_up_to_seq = COALESCE($11, summary_up_to_seq),
                 task_status_json = CASE WHEN $12 THEN $13 ELSE task_status_json END,
                 updated_at = $14
             WHERE id = $1 AND user_id = $2
             RETURNING id, user_id, title, workspace_uri, workspace_label, model_id, thinking_level,
                       last_prompt_tokens, summary, summary_up_to_seq, task_status_json, created_at, updated_at",
        )
        .bind(thread_id)
        .bind(user_id)
        .bind(&patch.title)
        .bind(&patch.model_id)
        .bind(thinking_opt)
        .bind(&patch.workspace_uri)
        .bind(&patch.workspace_label)
        .bind(last_tokens_opt)
        .bind(summary_set)
        .bind(&summary_val)
        .bind(summary_seq_opt)
        .bind(task_status_set)
        .bind(&task_status_val)
        .bind(&updated_at)
        .fetch_optional(&self.pool)
        .await
        .map_err(map_sqlx_err)?;

        let Some(thread) = row else {
            return Ok(None);
        };
        let active = self.get_active_run_for_thread(user_id, thread_id).await?;
        Ok(Some(thread.into_record(active)))
    }

    pub async fn delete_thread(&self, user_id: &str, thread_id: &str) -> OrchResult<bool> {
        let res = sqlx::query("DELETE FROM threads WHERE id = $1 AND user_id = $2")
            .bind(thread_id)
            .bind(user_id)
            .execute(&self.pool)
            .await
            .map_err(map_sqlx_err)?;
        Ok(res.rows_affected() > 0)
    }

    // Runs
    pub async fn create_run(
        &self,
        id: &str,
        thread_id: &str,
        user_id: &str,
    ) -> OrchResult<RunInfoDto> {
        let started_at = now_iso();
        sqlx::query(
            "INSERT INTO runs (id, thread_id, user_id, status, started_at, finished_at, error_message)
             VALUES ($1, $2, $3, 'running', $4, NULL, NULL)",
        )
        .bind(id)
        .bind(thread_id)
        .bind(user_id)
        .bind(&started_at)
        .execute(&self.pool)
        .await
        .map_err(map_sqlx_err)?;

        Ok(RunInfoDto {
            id: id.to_string(),
            thread_id: thread_id.to_string(),
            status: RunStatus::Running,
            started_at,
            finished_at: None,
            error_message: None,
        })
    }

    pub async fn get_run(&self, user_id: &str, run_id: &str) -> OrchResult<Option<RunInfoDto>> {
        let row: Option<RunRow> = sqlx::query_as(
            "SELECT id, thread_id, status, started_at, finished_at, error_message
             FROM runs
             WHERE id = $1 AND user_id = $2
             LIMIT 1",
        )
        .bind(run_id)
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(row.map(Into::into))
    }

    pub async fn get_active_run_for_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> OrchResult<Option<RunInfoDto>> {
        let row: Option<RunRow> = sqlx::query_as(
            "SELECT id, thread_id, status, started_at, finished_at, error_message
             FROM runs
             WHERE user_id = $1 AND thread_id = $2 AND status IN ('running', 'waiting_interaction')
             ORDER BY started_at DESC
             LIMIT 1",
        )
        .bind(user_id)
        .bind(thread_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(row.map(Into::into))
    }

    pub async fn update_run_status(
        &self,
        run_id: &str,
        status: RunStatus,
        finished_at: Option<Option<String>>,
        error_message: Option<Option<String>>,
    ) -> OrchResult<Option<RunInfoDto>> {
        let fin_set = finished_at.is_some();
        let fin_val = finished_at.flatten();
        let err_set = error_message.is_some();
        let err_val = error_message.flatten();

        let row: Option<RunRow> = sqlx::query_as(
            "UPDATE runs SET
                 status = $2,
                 finished_at = CASE WHEN $3 THEN $4 ELSE finished_at END,
                 error_message = CASE WHEN $5 THEN $6 ELSE error_message END
             WHERE id = $1
             RETURNING id, thread_id, status, started_at, finished_at, error_message",
        )
        .bind(run_id)
        .bind(status.as_str())
        .bind(fin_set)
        .bind(&fin_val)
        .bind(err_set)
        .bind(&err_val)
        .fetch_optional(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(row.map(Into::into))
    }

    pub async fn reconcile_stale_runs_and_interactions(
        &self,
        error_message: &str,
    ) -> OrchResult<()> {
        let now_ms = now_millis();
        let resolved_at = millis_to_iso(now_ms);
        let mut tx = self.pool.begin().await.map_err(map_sqlx_err)?;

        sqlx::query(
            "UPDATE runs SET status = 'failed', finished_at = $1, error_message = $2
             WHERE status IN ('running', 'waiting_interaction')",
        )
        .bind(&resolved_at)
        .bind(error_message)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        let open_blocks: Vec<BlockRow> = sqlx::query_as(
            "SELECT id, payload_json, finished_at
             FROM timeline_blocks
             WHERE kind IN ('compaction', 'worked', 'response') AND finished_at IS NULL",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        for row in open_blocks {
            if row.finished_at.is_some() {
                continue;
            }
            let closed = close_stale_block(row.payload_json.0, now_ms, error_message);
            let duration = closed.duration_ms().map(|d| d as i32);
            sqlx::query(
                "UPDATE timeline_blocks SET payload_json = $2, finished_at = $3, duration_ms = $4 WHERE id = $1",
            )
            .bind(&row.id)
            .bind(Json(closed))
            .bind(&resolved_at)
            .bind(duration)
            .execute(&mut *tx)
            .await
            .map_err(map_sqlx_err)?;
        }

        let pending_interactions: Vec<InteractionRow> = sqlx::query_as(
            "SELECT id, user_id, payload_json FROM interactions WHERE status = 'pending'",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        for row in pending_interactions {
            let expired = expire_interaction(row.payload_json.0, resolved_at.clone());
            sqlx::query(
                "UPDATE interactions SET status = 'expired', payload_json = $2, resolved_at = $3 WHERE id = $1",
            )
            .bind(&row.id)
            .bind(Json(expired))
            .bind(&resolved_at)
            .execute(&mut *tx)
            .await
            .map_err(map_sqlx_err)?;
        }

        tx.commit().await.map_err(map_sqlx_err)?;
        Ok(())
    }

    // Timeline blocks
    pub async fn list_blocks(&self, thread_id: &str) -> OrchResult<Vec<TimelineBlockDto>> {
        let rows: Vec<BlockRow> = sqlx::query_as(
            "SELECT id, payload_json, finished_at
             FROM timeline_blocks
             WHERE thread_id = $1
             ORDER BY seq ASC",
        )
        .bind(thread_id)
        .fetch_all(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(rows.into_iter().map(|r| r.payload_json.0).collect())
    }

    pub async fn insert_block(&self, mut block: TimelineBlockDto) -> OrchResult<TimelineBlockDto> {
        let mut tx = self.pool.begin().await.map_err(map_sqlx_err)?;
        sqlx::query("SELECT id FROM threads WHERE id = $1 FOR UPDATE")
            .bind(block.thread_id())
            .fetch_optional(&mut *tx)
            .await
            .map_err(map_sqlx_err)?;

        let max_seq: i32 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(seq), 0) FROM timeline_blocks WHERE thread_id = $1",
        )
        .bind(block.thread_id())
        .fetch_one(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        let next_seq = max_seq + 1;
        block.set_seq(i64::from(next_seq));
        let started_iso = millis_to_iso(block.started_at());
        let finished_iso = block.finished_at().map(millis_to_iso);
        let duration = block.duration_ms().map(|d| d as i32);

        sqlx::query(
            "INSERT INTO timeline_blocks (id, thread_id, run_id, seq, kind, payload_json, started_at, finished_at, duration_ms)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        )
        .bind(block.id())
        .bind(block.thread_id())
        .bind(block.run_id())
        .bind(next_seq)
        .bind(block.kind_str())
        .bind(Json(&block))
        .bind(&started_iso)
        .bind(&finished_iso)
        .bind(duration)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        tx.commit().await.map_err(map_sqlx_err)?;
        Ok(block)
    }

    pub async fn update_block(&self, block: &TimelineBlockDto) -> OrchResult<()> {
        let finished_iso = block.finished_at().map(millis_to_iso);
        let duration = block.duration_ms().map(|d| d as i32);
        sqlx::query(
            "UPDATE timeline_blocks
             SET payload_json = $2, finished_at = $3, duration_ms = $4
             WHERE id = $1",
        )
        .bind(block.id())
        .bind(Json(block))
        .bind(&finished_iso)
        .bind(duration)
        .execute(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(())
    }

    // LLM messages
    pub async fn list_llm_messages(
        &self,
        thread_id: &str,
        after_seq: i64,
    ) -> OrchResult<Vec<StoredLlmMessage>> {
        let rows: Vec<LlmMessageRow> = sqlx::query_as(
            "SELECT id, thread_id, seq, role, message_json, created_at
             FROM llm_messages
             WHERE thread_id = $1 AND seq > $2
             ORDER BY seq ASC",
        )
        .bind(thread_id)
        .bind(after_seq as i32)
        .fetch_all(&self.pool)
        .await
        .map_err(map_sqlx_err)?;

        Ok(rows
            .into_iter()
            .map(|r| StoredLlmMessage {
                id: r.id,
                thread_id: r.thread_id,
                seq: i64::from(r.seq),
                role: r.role,
                message_json: r.message_json.0,
                created_at: r.created_at,
            })
            .collect())
    }

    pub async fn append_llm_message(
        &self,
        id: String,
        thread_id: String,
        role: String,
        message_json: Value,
        created_at: String,
    ) -> OrchResult<StoredLlmMessage> {
        let mut tx = self.pool.begin().await.map_err(map_sqlx_err)?;
        sqlx::query("SELECT id FROM threads WHERE id = $1 FOR UPDATE")
            .bind(&thread_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(map_sqlx_err)?;

        let max_seq: i32 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(seq), 0) FROM llm_messages WHERE thread_id = $1",
        )
        .bind(&thread_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        let seq = max_seq + 1;
        sqlx::query(
            "INSERT INTO llm_messages (id, thread_id, seq, role, message_json, created_at)
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(&id)
        .bind(&thread_id)
        .bind(seq)
        .bind(&role)
        .bind(Json(&message_json))
        .bind(&created_at)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        tx.commit().await.map_err(map_sqlx_err)?;
        Ok(StoredLlmMessage {
            id,
            thread_id,
            seq: i64::from(seq),
            role,
            message_json,
            created_at,
        })
    }

    // Interactions
    pub async fn create_interaction(
        &self,
        user_id: &str,
        interaction: InteractionDto,
    ) -> OrchResult<InteractionDto> {
        sqlx::query(
            "INSERT INTO interactions (id, run_id, thread_id, user_id, kind, tool_call_id, payload_json, status, created_at, resolved_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        )
        .bind(interaction.id())
        .bind(interaction.run_id())
        .bind(interaction.thread_id())
        .bind(user_id)
        .bind(interaction.kind_str())
        .bind(interaction.tool_call_id())
        .bind(Json(&interaction))
        .bind("pending")
        .bind(interaction.created_at())
        .bind(interaction.resolved_at())
        .execute(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(interaction)
    }

    pub async fn get_interaction(
        &self,
        interaction_id: &str,
    ) -> OrchResult<Option<StoredInteractionRecord>> {
        let row: Option<InteractionRow> = sqlx::query_as(
            "SELECT id, user_id, payload_json FROM interactions WHERE id = $1 LIMIT 1",
        )
        .bind(interaction_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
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
        let rows: Vec<InteractionRow> = sqlx::query_as(
            "SELECT id, user_id, payload_json
             FROM interactions
             WHERE user_id = $1 AND thread_id = $2 AND status = 'pending'
             ORDER BY created_at ASC",
        )
        .bind(user_id)
        .bind(thread_id)
        .fetch_all(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(rows.into_iter().map(|r| r.payload_json.0).collect())
    }

    pub async fn resolve_interaction(
        &self,
        interaction_id: &str,
        resolution: &InteractionResolution,
    ) -> OrchResult<Option<StoredInteractionRecord>> {
        let mut tx = self.pool.begin().await.map_err(map_sqlx_err)?;
        let row: Option<InteractionRow> = sqlx::query_as(
            "SELECT id, user_id, payload_json
             FROM interactions
             WHERE id = $1 AND status = 'pending'
             FOR UPDATE
             LIMIT 1",
        )
        .bind(interaction_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        let Some(existing) = row else {
            tx.commit().await.map_err(map_sqlx_err)?;
            return Ok(None);
        };

        let resolved_at = now_iso();
        let updated = apply_interaction_resolution(
            existing.payload_json.0,
            resolution,
            resolved_at.clone(),
        );
        let res = sqlx::query(
            "UPDATE interactions
             SET status = 'resolved', payload_json = $2, resolved_at = $3
             WHERE id = $1 AND status = 'pending'",
        )
        .bind(interaction_id)
        .bind(Json(&updated))
        .bind(&resolved_at)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        tx.commit().await.map_err(map_sqlx_err)?;
        if res.rows_affected() == 0 {
            return Ok(None);
        }
        Ok(Some(StoredInteractionRecord {
            user_id: existing.user_id,
            interaction: updated,
        }))
    }

    pub async fn expire_pending_interactions_for_run(
        &self,
        run_id: &str,
    ) -> OrchResult<Vec<StoredInteractionRecord>> {
        let mut tx = self.pool.begin().await.map_err(map_sqlx_err)?;
        let rows: Vec<InteractionRow> = sqlx::query_as(
            "SELECT id, user_id, payload_json
             FROM interactions
             WHERE run_id = $1 AND status = 'pending'
             FOR UPDATE",
        )
        .bind(run_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        if rows.is_empty() {
            tx.commit().await.map_err(map_sqlx_err)?;
            return Ok(Vec::new());
        }

        let resolved_at = now_iso();
        let mut expired_list = Vec::with_capacity(rows.len());
        for row in rows {
            let expired = expire_interaction(row.payload_json.0, resolved_at.clone());
            let res = sqlx::query(
                "UPDATE interactions
                 SET status = 'expired', payload_json = $2, resolved_at = $3
                 WHERE id = $1 AND status = 'pending'",
            )
            .bind(&row.id)
            .bind(Json(&expired))
            .bind(&resolved_at)
            .execute(&mut *tx)
            .await
            .map_err(map_sqlx_err)?;
            if res.rows_affected() > 0 {
                expired_list.push(StoredInteractionRecord {
                    user_id: row.user_id,
                    interaction: expired,
                });
            }
        }
        tx.commit().await.map_err(map_sqlx_err)?;
        Ok(expired_list)
    }

    // Tool policies
    pub async fn list_tool_policies(&self, user_id: &str) -> OrchResult<Vec<ToolPolicyDto>> {
        let rows: Vec<ToolPolicyRow> = sqlx::query_as(
            "SELECT id, scope, workspace_uri, tool_name, pattern, decision, created_at
             FROM tool_policies
             WHERE user_id = $1
             ORDER BY created_at DESC",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(rows.into_iter().map(Into::into).collect())
    }

    pub async fn create_tool_policy(
        &self,
        input: CreateToolPolicyInput,
    ) -> OrchResult<ToolPolicyDto> {
        let scope_str = policy_scope_str(input.scope);
        let existing: Vec<ToolPolicyRow> = sqlx::query_as(
            "SELECT id, scope, workspace_uri, tool_name, pattern, decision, created_at
             FROM tool_policies
             WHERE user_id = $1 AND scope = $2 AND tool_name = 'run_command' AND pattern = $3",
        )
        .bind(&input.user_id)
        .bind(scope_str)
        .bind(&input.pattern)
        .fetch_all(&self.pool)
        .await
        .map_err(map_sqlx_err)?;

        if let Some(dup) = existing
            .into_iter()
            .find(|r| r.workspace_uri == input.workspace_uri)
        {
            return Ok(dup.into());
        }

        let created_at = now_iso();
        sqlx::query(
            "INSERT INTO tool_policies (id, user_id, scope, workspace_uri, tool_name, pattern, decision, created_at)
             VALUES ($1, $2, $3, $4, 'run_command', $5, 'allow', $6)",
        )
        .bind(&input.id)
        .bind(&input.user_id)
        .bind(scope_str)
        .bind(&input.workspace_uri)
        .bind(&input.pattern)
        .bind(&created_at)
        .execute(&self.pool)
        .await
        .map_err(map_sqlx_err)?;

        Ok(ToolPolicyDto {
            id: input.id,
            scope: input.scope,
            workspace_uri: input.workspace_uri,
            tool_name: "run_command".to_string(),
            pattern: input.pattern,
            decision: "allow".to_string(),
            created_at,
        })
    }

    pub async fn delete_tool_policy(&self, user_id: &str, id: &str) -> OrchResult<bool> {
        let res = sqlx::query("DELETE FROM tool_policies WHERE id = $1 AND user_id = $2")
            .bind(id)
            .bind(user_id)
            .execute(&self.pool)
            .await
            .map_err(map_sqlx_err)?;
        Ok(res.rows_affected() > 0)
    }

    pub async fn has_matching_command_policy(
        &self,
        user_id: &str,
        workspace_uri: &str,
        command: &str,
    ) -> OrchResult<bool> {
        let rows: Vec<ToolPolicyRow> = sqlx::query_as(
            "SELECT id, scope, workspace_uri, tool_name, pattern, decision, created_at
             FROM tool_policies
             WHERE user_id = $1 AND tool_name = 'run_command'",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        let policies: Vec<ToolPolicyDto> = rows.into_iter().map(Into::into).collect();
        Ok(matches_command_policy(&policies, workspace_uri, command))
    }

    // CloudGatewayStorage methods
    pub async fn claim_verified_user_phone(
        &self,
        phone_hash: &str,
        firebase_uid: &str,
    ) -> OrchResult<PhoneClaimResult> {
        let mut tx = self.pool.begin().await.map_err(map_sqlx_err)?;

        let by_phone: Option<VerifiedUserRow> = sqlx::query_as(
            "SELECT firebase_uid FROM verified_users WHERE phone_hash = $1 FOR UPDATE LIMIT 1",
        )
        .bind(phone_hash)
        .fetch_optional(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        if let Some(existing) = by_phone {
            tx.commit().await.map_err(map_sqlx_err)?;
            return Ok(if existing.firebase_uid == firebase_uid {
                PhoneClaimResult::Claimed
            } else {
                PhoneClaimResult::AlreadyClaimedBy(existing.firebase_uid)
            });
        }

        let by_uid: Option<VerifiedUserRow> = sqlx::query_as(
            "SELECT firebase_uid FROM verified_users WHERE firebase_uid = $1 FOR UPDATE LIMIT 1",
        )
        .bind(firebase_uid)
        .fetch_optional(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        if by_uid.is_some() {
            sqlx::query("UPDATE verified_users SET phone_hash = $1 WHERE firebase_uid = $2")
                .bind(phone_hash)
                .bind(firebase_uid)
                .execute(&mut *tx)
                .await
                .map_err(map_sqlx_err)?;
            tx.commit().await.map_err(map_sqlx_err)?;
            return Ok(PhoneClaimResult::Claimed);
        }

        let res = sqlx::query(
            "INSERT INTO verified_users (phone_hash, firebase_uid, created_at)
             VALUES ($1, $2, $3)
             ON CONFLICT DO NOTHING",
        )
        .bind(phone_hash)
        .bind(firebase_uid)
        .bind(now_iso())
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        if res.rows_affected() > 0 {
            tx.commit().await.map_err(map_sqlx_err)?;
            return Ok(PhoneClaimResult::Claimed);
        }

        let after_phone: Option<VerifiedUserRow> = sqlx::query_as(
            "SELECT firebase_uid FROM verified_users WHERE phone_hash = $1 LIMIT 1",
        )
        .bind(phone_hash)
        .fetch_optional(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        if let Some(existing) = after_phone {
            tx.commit().await.map_err(map_sqlx_err)?;
            return Ok(if existing.firebase_uid == firebase_uid {
                PhoneClaimResult::Claimed
            } else {
                PhoneClaimResult::AlreadyClaimedBy(existing.firebase_uid)
            });
        }

        let after_uid: Option<VerifiedUserRow> = sqlx::query_as(
            "SELECT firebase_uid FROM verified_users WHERE firebase_uid = $1 FOR UPDATE LIMIT 1",
        )
        .bind(firebase_uid)
        .fetch_optional(&mut *tx)
        .await
        .map_err(map_sqlx_err)?;

        if after_uid.is_some() {
            sqlx::query("UPDATE verified_users SET phone_hash = $1 WHERE firebase_uid = $2")
                .bind(phone_hash)
                .bind(firebase_uid)
                .execute(&mut *tx)
                .await
                .map_err(map_sqlx_err)?;
        }

        tx.commit().await.map_err(map_sqlx_err)?;
        Ok(PhoneClaimResult::Claimed)
    }

    pub async fn cleanup_expired_handoffs(&self, now_iso_str: &str) -> OrchResult<()> {
        sqlx::query("DELETE FROM auth_handoffs WHERE expires_at < $1")
            .bind(now_iso_str)
            .execute(&self.pool)
            .await
            .map_err(map_sqlx_err)?;
        Ok(())
    }

    pub async fn create_auth_handoff(
        &self,
        code: &str,
        code_challenge: &str,
        firebase_uid: &str,
        expires_at: &str,
        created_at: &str,
    ) -> OrchResult<()> {
        sqlx::query(
            "INSERT INTO auth_handoffs (code, code_challenge, firebase_uid, expires_at, created_at)
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(code)
        .bind(code_challenge)
        .bind(firebase_uid)
        .bind(expires_at)
        .bind(created_at)
        .execute(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(())
    }

    pub async fn consume_auth_handoff(&self, code: &str) -> OrchResult<Option<AuthHandoffRecord>> {
        let row: Option<AuthHandoffRow> = sqlx::query_as(
            "DELETE FROM auth_handoffs WHERE code = $1
             RETURNING code, code_challenge, firebase_uid, expires_at",
        )
        .bind(code)
        .fetch_optional(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(row.map(|r| AuthHandoffRecord {
            code: r.code,
            code_challenge: r.code_challenge,
            firebase_uid: r.firebase_uid,
            expires_at: r.expires_at,
        }))
    }

    pub async fn get_budget_status(
        &self,
        user_id: &str,
        month_start: &str,
        limit_usd: f64,
    ) -> OrchResult<BudgetStatusDto> {
        let spent: Option<Decimal> = sqlx::query_scalar(
            "SELECT spent_usd FROM budget_usage WHERE user_id = $1 AND month_start = $2 LIMIT 1",
        )
        .bind(user_id)
        .bind(month_start)
        .fetch_optional(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(compute_budget_status(
            month_start,
            spent.unwrap_or(Decimal::ZERO),
            limit_usd,
        ))
    }

    pub async fn add_budget_usage(
        &self,
        user_id: &str,
        month_start: &str,
        delta_usd: Decimal,
        input_tokens: i64,
        output_tokens: i64,
        limit_usd: f64,
    ) -> OrchResult<BudgetStatusDto> {
        let now = now_iso();
        let spent: Decimal = sqlx::query_scalar(
            "INSERT INTO budget_usage (user_id, month_start, spent_usd, input_tokens, output_tokens, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (user_id, month_start) DO UPDATE SET
                 spent_usd = budget_usage.spent_usd + $3,
                 input_tokens = budget_usage.input_tokens + $4,
                 output_tokens = budget_usage.output_tokens + $5,
                 updated_at = $6
             RETURNING spent_usd",
        )
        .bind(user_id)
        .bind(month_start)
        .bind(delta_usd)
        .bind(input_tokens)
        .bind(output_tokens)
        .bind(&now)
        .fetch_one(&self.pool)
        .await
        .map_err(map_sqlx_err)?;

        Ok(compute_budget_status(month_start, spent, limit_usd))
    }

    pub async fn upsert_push_endpoint(&self, input: UpsertPushEndpointInput) -> OrchResult<()> {
        let updated_at = now_iso();
        let web_sub = input.web_subscription_json.map(Json);
        sqlx::query(
            "INSERT INTO push_endpoints (id, user_id, platform, fcm_token, web_subscription_json, device_label, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (id) DO UPDATE SET
                 platform = $3,
                 fcm_token = $4,
                 web_subscription_json = $5,
                 device_label = $6,
                 updated_at = $7",
        )
        .bind(&input.id)
        .bind(&input.user_id)
        .bind(input.platform.as_str())
        .bind(&input.fcm_token)
        .bind(&web_sub)
        .bind(&input.device_label)
        .bind(&updated_at)
        .execute(&self.pool)
        .await
        .map_err(map_sqlx_err)?;
        Ok(())
    }

    pub async fn list_push_endpoints(&self, user_id: &str) -> OrchResult<Vec<StoredPushEndpoint>> {
        let rows: Vec<PushEndpointRow> = sqlx::query_as(
            "SELECT id, user_id, platform, fcm_token, web_subscription_json, device_label, updated_at
             FROM push_endpoints
             WHERE user_id = $1",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await
        .map_err(map_sqlx_err)?;

        Ok(rows
            .into_iter()
            .map(|r| StoredPushEndpoint {
                id: r.id,
                user_id: r.user_id,
                platform: parse_push_platform(&r.platform),
                fcm_token: r.fcm_token,
                web_subscription_json: r.web_subscription_json.map(|j| j.0),
                device_label: r.device_label,
                updated_at: r.updated_at,
            })
            .collect())
    }

    pub async fn delete_push_endpoint(&self, id: &str) -> OrchResult<()> {
        sqlx::query("DELETE FROM push_endpoints WHERE id = $1")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(map_sqlx_err)?;
        Ok(())
    }
}
