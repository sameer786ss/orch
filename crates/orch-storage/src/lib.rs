pub mod pg;
pub mod shared;
pub mod sqlite;
pub mod types;

use orch_protocol::{InteractionDto, OrchResult, RunInfoDto, RunStatus, TimelineBlockDto, ToolPolicyDto};
use serde_json::Value;

pub use pg::PgStorage;
pub use shared::{compute_budget_status, matches_command_policy, now_iso};
pub use sqlite::SqliteStorage;
pub use types::*;

/// Static enum dispatch across PostgreSQL (cloud) and SQLite WAL (desktop).
#[derive(Debug, Clone)]
pub enum StorageBackend {
    Postgres(PgStorage),
    Sqlite(SqliteStorage),
}

impl StorageBackend {
    pub async fn init(&self) -> OrchResult<()> {
        match self {
            Self::Postgres(pg) => pg.init().await,
            Self::Sqlite(sq) => sq.init().await,
        }
    }

    pub async fn close(&self) {
        match self {
            Self::Postgres(pg) => pg.close().await,
            Self::Sqlite(sq) => sq.close().await,
        }
    }

    pub async fn list_workspaces(&self, user_id: &str) -> OrchResult<Vec<StoredWorkspaceRecord>> {
        match self {
            Self::Postgres(pg) => pg.list_workspaces(user_id).await,
            Self::Sqlite(sq) => sq.list_workspaces(user_id).await,
        }
    }

    pub async fn get_workspace(
        &self,
        user_id: &str,
        workspace_uri: &str,
    ) -> OrchResult<Option<StoredWorkspaceRecord>> {
        match self {
            Self::Postgres(pg) => pg.get_workspace(user_id, workspace_uri).await,
            Self::Sqlite(sq) => sq.get_workspace(user_id, workspace_uri).await,
        }
    }

    pub async fn upsert_workspace(
        &self,
        input: UpsertWorkspaceInput,
    ) -> OrchResult<StoredWorkspaceRecord> {
        match self {
            Self::Postgres(pg) => pg.upsert_workspace(input).await,
            Self::Sqlite(sq) => sq.upsert_workspace(input).await,
        }
    }

    pub async fn set_workspace_sandbox_id(
        &self,
        user_id: &str,
        workspace_uri: &str,
        sandbox_id: &str,
    ) -> OrchResult<bool> {
        match self {
            Self::Postgres(pg) => pg.set_workspace_sandbox_id(user_id, workspace_uri, sandbox_id).await,
            Self::Sqlite(sq) => sq.set_workspace_sandbox_id(user_id, workspace_uri, sandbox_id).await,
        }
    }

    pub async fn delete_workspace(&self, user_id: &str, workspace_uri: &str) -> OrchResult<bool> {
        match self {
            Self::Postgres(pg) => pg.delete_workspace(user_id, workspace_uri).await,
            Self::Sqlite(sq) => sq.delete_workspace(user_id, workspace_uri).await,
        }
    }

    pub async fn list_threads(&self, user_id: &str) -> OrchResult<Vec<StoredThreadRecord>> {
        match self {
            Self::Postgres(pg) => pg.list_threads(user_id).await,
            Self::Sqlite(sq) => sq.list_threads(user_id).await,
        }
    }

    pub async fn get_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> OrchResult<Option<StoredThreadRecord>> {
        match self {
            Self::Postgres(pg) => pg.get_thread(user_id, thread_id).await,
            Self::Sqlite(sq) => sq.get_thread(user_id, thread_id).await,
        }
    }

    pub async fn create_thread(&self, input: CreateThreadInput) -> OrchResult<StoredThreadRecord> {
        match self {
            Self::Postgres(pg) => pg.create_thread(input).await,
            Self::Sqlite(sq) => sq.create_thread(input).await,
        }
    }

    pub async fn update_thread(
        &self,
        user_id: &str,
        thread_id: &str,
        patch: ThreadPatch,
    ) -> OrchResult<Option<StoredThreadRecord>> {
        match self {
            Self::Postgres(pg) => pg.update_thread(user_id, thread_id, patch).await,
            Self::Sqlite(sq) => sq.update_thread(user_id, thread_id, patch).await,
        }
    }

    pub async fn delete_thread(&self, user_id: &str, thread_id: &str) -> OrchResult<bool> {
        match self {
            Self::Postgres(pg) => pg.delete_thread(user_id, thread_id).await,
            Self::Sqlite(sq) => sq.delete_thread(user_id, thread_id).await,
        }
    }

    pub async fn create_run(
        &self,
        id: &str,
        thread_id: &str,
        user_id: &str,
    ) -> OrchResult<RunInfoDto> {
        match self {
            Self::Postgres(pg) => pg.create_run(id, thread_id, user_id).await,
            Self::Sqlite(sq) => sq.create_run(id, thread_id, user_id).await,
        }
    }

    pub async fn get_run(&self, user_id: &str, run_id: &str) -> OrchResult<Option<RunInfoDto>> {
        match self {
            Self::Postgres(pg) => pg.get_run(user_id, run_id).await,
            Self::Sqlite(sq) => sq.get_run(user_id, run_id).await,
        }
    }

    pub async fn get_active_run_for_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> OrchResult<Option<RunInfoDto>> {
        match self {
            Self::Postgres(pg) => pg.get_active_run_for_thread(user_id, thread_id).await,
            Self::Sqlite(sq) => sq.get_active_run_for_thread(user_id, thread_id).await,
        }
    }

    pub async fn update_run_status(
        &self,
        run_id: &str,
        status: RunStatus,
        finished_at: Option<Option<String>>,
        error_message: Option<Option<String>>,
    ) -> OrchResult<Option<RunInfoDto>> {
        match self {
            Self::Postgres(pg) => {
                pg.update_run_status(run_id, status, finished_at, error_message)
                    .await
            }
            Self::Sqlite(sq) => {
                sq.update_run_status(run_id, status, finished_at, error_message)
                    .await
            }
        }
    }

    pub async fn reconcile_stale_runs_and_interactions(
        &self,
        error_message: &str,
    ) -> OrchResult<()> {
        match self {
            Self::Postgres(pg) => pg.reconcile_stale_runs_and_interactions(error_message).await,
            Self::Sqlite(sq) => sq.reconcile_stale_runs_and_interactions(error_message).await,
        }
    }

    pub async fn list_blocks(&self, thread_id: &str) -> OrchResult<Vec<TimelineBlockDto>> {
        match self {
            Self::Postgres(pg) => pg.list_blocks(thread_id).await,
            Self::Sqlite(sq) => sq.list_blocks(thread_id).await,
        }
    }

    pub async fn insert_block(&self, block: TimelineBlockDto) -> OrchResult<TimelineBlockDto> {
        match self {
            Self::Postgres(pg) => pg.insert_block(block).await,
            Self::Sqlite(sq) => sq.insert_block(block).await,
        }
    }

    pub async fn update_block(&self, block: &TimelineBlockDto) -> OrchResult<()> {
        match self {
            Self::Postgres(pg) => pg.update_block(block).await,
            Self::Sqlite(sq) => sq.update_block(block).await,
        }
    }

    pub async fn list_llm_messages(
        &self,
        thread_id: &str,
        after_seq: i64,
    ) -> OrchResult<Vec<StoredLlmMessage>> {
        match self {
            Self::Postgres(pg) => pg.list_llm_messages(thread_id, after_seq).await,
            Self::Sqlite(sq) => sq.list_llm_messages(thread_id, after_seq).await,
        }
    }

    pub async fn append_llm_message(
        &self,
        id: String,
        thread_id: String,
        role: String,
        message_json: Value,
        created_at: String,
    ) -> OrchResult<StoredLlmMessage> {
        match self {
            Self::Postgres(pg) => {
                pg.append_llm_message(id, thread_id, role, message_json, created_at)
                    .await
            }
            Self::Sqlite(sq) => {
                sq.append_llm_message(id, thread_id, role, message_json, created_at)
                    .await
            }
        }
    }

    pub async fn create_interaction(
        &self,
        user_id: &str,
        interaction: InteractionDto,
    ) -> OrchResult<InteractionDto> {
        match self {
            Self::Postgres(pg) => pg.create_interaction(user_id, interaction).await,
            Self::Sqlite(sq) => sq.create_interaction(user_id, interaction).await,
        }
    }

    pub async fn get_interaction(
        &self,
        interaction_id: &str,
    ) -> OrchResult<Option<StoredInteractionRecord>> {
        match self {
            Self::Postgres(pg) => pg.get_interaction(interaction_id).await,
            Self::Sqlite(sq) => sq.get_interaction(interaction_id).await,
        }
    }

    pub async fn list_pending_interactions(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> OrchResult<Vec<InteractionDto>> {
        match self {
            Self::Postgres(pg) => pg.list_pending_interactions(user_id, thread_id).await,
            Self::Sqlite(sq) => sq.list_pending_interactions(user_id, thread_id).await,
        }
    }

    pub async fn resolve_interaction(
        &self,
        interaction_id: &str,
        resolution: &InteractionResolution,
    ) -> OrchResult<Option<StoredInteractionRecord>> {
        match self {
            Self::Postgres(pg) => pg.resolve_interaction(interaction_id, resolution).await,
            Self::Sqlite(sq) => sq.resolve_interaction(interaction_id, resolution).await,
        }
    }

    pub async fn expire_pending_interactions_for_run(
        &self,
        run_id: &str,
    ) -> OrchResult<Vec<StoredInteractionRecord>> {
        match self {
            Self::Postgres(pg) => pg.expire_pending_interactions_for_run(run_id).await,
            Self::Sqlite(sq) => sq.expire_pending_interactions_for_run(run_id).await,
        }
    }

    pub async fn list_tool_policies(&self, user_id: &str) -> OrchResult<Vec<ToolPolicyDto>> {
        match self {
            Self::Postgres(pg) => pg.list_tool_policies(user_id).await,
            Self::Sqlite(sq) => sq.list_tool_policies(user_id).await,
        }
    }

    pub async fn create_tool_policy(
        &self,
        input: CreateToolPolicyInput,
    ) -> OrchResult<ToolPolicyDto> {
        match self {
            Self::Postgres(pg) => pg.create_tool_policy(input).await,
            Self::Sqlite(sq) => sq.create_tool_policy(input).await,
        }
    }

    pub async fn delete_tool_policy(&self, user_id: &str, id: &str) -> OrchResult<bool> {
        match self {
            Self::Postgres(pg) => pg.delete_tool_policy(user_id, id).await,
            Self::Sqlite(sq) => sq.delete_tool_policy(user_id, id).await,
        }
    }

    pub async fn has_matching_command_policy(
        &self,
        user_id: &str,
        workspace_uri: &str,
        command: &str,
    ) -> OrchResult<bool> {
        match self {
            Self::Postgres(pg) => {
                pg.has_matching_command_policy(user_id, workspace_uri, command)
                    .await
            }
            Self::Sqlite(sq) => {
                sq.has_matching_command_policy(user_id, workspace_uri, command)
                    .await
            }
        }
    }
}
