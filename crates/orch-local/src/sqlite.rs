use std::path::Path;
use std::time::Duration;

use async_trait::async_trait;
use orch_core::error::{AppError, AppResult};
use orch_core::projection::{last_seq_of, project_page};
use orch_core::traits::SessionStore;
use orch_core::util::now_ms;
use orch_core::wire::events::{SessionPageResponse, SessionRecordPage, SessionSummary, TurnUsage};
use orch_core::wire::models::CloudProjectDto;
use rig::conversation::Conversation;
use rig_memory::{load_async, save_async};
use rig_sqlite::SqliteSessionStore;
use rusqlite::{params, OptionalExtension, Row};
use tokio_rusqlite::Connection;

const SCHEMA_SQL: &str = include_str!("../migrations/0001_initial.sql");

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
    conn: Connection,
    rig_store: SqliteSessionStore,
}

fn db_err(e: impl std::fmt::Display) -> AppError {
    AppError::other(format!("SQLite error: {e}"))
}

fn row_to_project(row: &Row<'_>) -> rusqlite::Result<LocalProjectRecord> {
    let workspace: String = row.get(2)?;
    Ok(LocalProjectRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        repo_dir: workspace.clone(),
        workspace,
        updated_at: row.get(3)?,
    })
}

fn row_to_summary(row: &Row<'_>) -> rusqlite::Result<SessionSummary> {
    let ws: String = row.get(1)?;
    Ok(SessionSummary {
        id: row.get(0)?,
        workspace_path: (!ws.is_empty()).then_some(ws),
        title: row.get(2)?,
        updated_at: row.get(3)?,
        context_tokens: row.get(4)?,
        input_tokens: row.get(5)?,
        output_tokens: row.get(6)?,
        cached_tokens: row.get(7)?,
        reasoning_tokens: row.get(8)?,
        running: false,
    })
}

fn parse_cursor(cursor: &str) -> Option<(i64, String)> {
    let (ts, id) = cursor.split_once(':')?;
    let ts = ts.parse::<i64>().ok()?;
    (!id.is_empty()).then(|| (ts, id.to_string()))
}

impl SqliteMemory {
    pub async fn open(db_path: &Path) -> AppResult<Self> {
        if let Some(parent) = db_path.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| AppError::other(format!("Failed to create sqlite dir: {e}")))?;
        }
        let conn = Connection::open(db_path).await.map_err(db_err)?;
        conn.call(|c| {
            c.busy_timeout(Duration::from_secs(10))?;
            c.execute_batch(
                "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;",
            )?;
            c.execute_batch(SCHEMA_SQL)?;
            Ok(())
        })
        .await
        .map_err(db_err)?;
        let rig_store = SqliteSessionStore::open(conn.clone()).await.map_err(db_err)?;
        Ok(Self { conn, rig_store })
    }

    pub async fn list_projects(&self) -> AppResult<Vec<LocalProjectRecord>> {
        self.conn
            .call(|c| {
                let mut stmt = c.prepare(
                    "SELECT id, name, workspace_uri, updated_at FROM projects ORDER BY updated_at DESC",
                )?;
                let rows = stmt.query_map([], row_to_project)?;
                rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
            })
            .await
            .map_err(db_err)
    }

    pub async fn get_project(&self, id: &str) -> AppResult<Option<LocalProjectRecord>> {
        let id = id.to_string();
        self.conn
            .call(move |c| {
                c.query_row(
                    "SELECT id, name, workspace_uri, updated_at FROM projects WHERE id = ?1",
                    [&id],
                    row_to_project,
                )
                .optional()
                .map_err(Into::into)
            })
            .await
            .map_err(db_err)
    }

    pub async fn get_project_by_workspace(&self, workspace: &str) -> AppResult<Option<LocalProjectRecord>> {
        let ws = workspace.to_string();
        self.conn
            .call(move |c| {
                c.query_row(
                    "SELECT id, name, workspace_uri, updated_at FROM projects WHERE workspace_uri = ?1",
                    [&ws],
                    row_to_project,
                )
                .optional()
                .map_err(Into::into)
            })
            .await
            .map_err(db_err)
    }

    pub async fn upsert_project(&self, name: &str, workspace: &str) -> AppResult<LocalProjectRecord> {
        let now = now_ms();
        let name = name.to_string();
        let workspace = workspace.to_string();
        let new_id = uuid::Uuid::new_v4().to_string();
        self.conn
            .call(move |c| {
                if let Some(existing) = c
                    .query_row(
                        "SELECT id, name, workspace_uri, updated_at FROM projects WHERE workspace_uri = ?1",
                        [&workspace],
                        row_to_project,
                    )
                    .optional()?
                {
                    c.execute(
                        "UPDATE projects SET name = ?1, updated_at = ?2 WHERE id = ?3",
                        params![name, now, existing.id],
                    )?;
                    return Ok(LocalProjectRecord {
                        id: existing.id,
                        name,
                        workspace: existing.workspace,
                        repo_dir: existing.repo_dir,
                        updated_at: now,
                    });
                }
                c.execute(
                    "INSERT INTO projects (id, name, workspace_uri, updated_at) VALUES (?1, ?2, ?3, ?4)",
                    params![new_id, name, workspace, now],
                )?;
                Ok(LocalProjectRecord {
                    id: new_id,
                    name,
                    workspace: workspace.clone(),
                    repo_dir: workspace,
                    updated_at: now,
                })
            })
            .await
            .map_err(db_err)
    }

    pub async fn delete_project(&self, id: &str) -> AppResult<bool> {
        let id = id.to_string();
        self.conn
            .call(move |c| {
                let n = c.execute("DELETE FROM projects WHERE id = ?1", [&id])?;
                Ok(n > 0)
            })
            .await
            .map_err(db_err)
    }

    pub async fn ensure_session(&self, session_id: &str, workspace: &str) -> AppResult<SessionSummary> {
        let now = now_ms();
        let sid = session_id.to_string();
        let ws = workspace.to_string();
        let existing_ws: Option<String> = self
            .conn
            .call({
                let sid = sid.clone();
                let ws = ws.clone();
                move |c| {
                    let existing: Option<String> = c
                        .query_row("SELECT workspace_uri FROM sessions WHERE id = ?1", [&sid], |r| r.get(0))
                        .optional()?;
                    if existing.is_none() {
                        c.execute(
                            "INSERT INTO sessions (id, workspace_uri, title, updated_at) VALUES (?1, ?2, NULL, ?3)",
                            params![sid, ws, now],
                        )?;
                    }
                    Ok(existing)
                }
            })
            .await
            .map_err(db_err)?;

        if let Some(prev_ws) = existing_ws
            && !prev_ws.is_empty()
            && prev_ws != workspace
        {
            return Err(AppError::conflict(
                "Session belongs to a different workspace.",
            ));
        }

        self.get_session(session_id)
            .await?
            .ok_or_else(|| AppError::other("Session disappeared after insert"))
    }

    pub async fn get_session(&self, session_id: &str) -> AppResult<Option<SessionSummary>> {
        let sid = session_id.to_string();
        self.conn
            .call(move |c| {
                c.query_row(
                    "SELECT id, workspace_uri, title, updated_at, context_tokens, input_tokens, output_tokens, cached_tokens, reasoning_tokens FROM sessions WHERE id = ?1",
                    [&sid],
                    row_to_summary,
                )
                .optional()
                .map_err(Into::into)
            })
            .await
            .map_err(db_err)
    }

    pub async fn list_sessions_page(
        &self,
        workspace: Option<&str>,
        limit: usize,
        cursor: Option<&str>,
    ) -> AppResult<SessionPageResponse> {
        let take = limit.clamp(1, 200);
        let ws = workspace.map(str::to_string);
        let parsed = cursor.and_then(parse_cursor);
        let mut items = self
            .conn
            .call(move |c| {
                let mut rows = Vec::new();
                let take_i64 = (take + 1) as i64;
                match (ws.as_deref(), parsed) {
                    (Some(w), Some((ts, id))) => {
                        let mut stmt = c.prepare(
                            "SELECT id, workspace_uri, title, updated_at, context_tokens, input_tokens, output_tokens, cached_tokens, reasoning_tokens \
                             FROM sessions WHERE workspace_uri = ?1 AND (updated_at < ?2 OR (updated_at = ?2 AND id < ?3)) \
                             ORDER BY updated_at DESC, id DESC LIMIT ?4",
                        )?;
                        for r in stmt.query_map(params![w, ts, id, take_i64], row_to_summary)? {
                            rows.push(r?);
                        }
                    }
                    (Some(w), None) => {
                        let mut stmt = c.prepare(
                            "SELECT id, workspace_uri, title, updated_at, context_tokens, input_tokens, output_tokens, cached_tokens, reasoning_tokens \
                             FROM sessions WHERE workspace_uri = ?1 ORDER BY updated_at DESC, id DESC LIMIT ?2",
                        )?;
                        for r in stmt.query_map(params![w, take_i64], row_to_summary)? {
                            rows.push(r?);
                        }
                    }
                    (None, Some((ts, id))) => {
                        let mut stmt = c.prepare(
                            "SELECT id, workspace_uri, title, updated_at, context_tokens, input_tokens, output_tokens, cached_tokens, reasoning_tokens \
                             FROM sessions WHERE updated_at < ?1 OR (updated_at = ?1 AND id < ?2) \
                             ORDER BY updated_at DESC, id DESC LIMIT ?3",
                        )?;
                        for r in stmt.query_map(params![ts, id, take_i64], row_to_summary)? {
                            rows.push(r?);
                        }
                    }
                    (None, None) => {
                        let mut stmt = c.prepare(
                            "SELECT id, workspace_uri, title, updated_at, context_tokens, input_tokens, output_tokens, cached_tokens, reasoning_tokens \
                             FROM sessions ORDER BY updated_at DESC, id DESC LIMIT ?1",
                        )?;
                        for r in stmt.query_map(params![take_i64], row_to_summary)? {
                            rows.push(r?);
                        }
                    }
                }
                Ok(rows)
            })
            .await
            .map_err(db_err)?;

        let has_more = items.len() > take;
        if has_more {
            items.truncate(take);
        }
        let next_cursor = has_more
            .then(|| items.last().map(|s| format!("{}:{}", s.updated_at, s.id)))
            .flatten();
        Ok(SessionPageResponse { items, next_cursor })
    }

    pub async fn delete_session(&self, session_id: &str) -> AppResult<bool> {
        let sid = session_id.to_string();
        self.conn
            .call(move |c| {
                let tx = c.transaction()?;
                tx.execute("DELETE FROM rig_memory_log_chunks WHERE name = ?1", [&sid])?;
                tx.execute("DELETE FROM rig_memory_logs WHERE name = ?1", [&sid])?;
                let n = tx.execute("DELETE FROM sessions WHERE id = ?1", [&sid])?;
                tx.commit()?;
                Ok(n > 0)
            })
            .await
            .map_err(db_err)
    }

    pub async fn list_session_ids_for_workspace(&self, workspace: &str) -> AppResult<Vec<String>> {
        let ws = workspace.to_string();
        self.conn
            .call(move |c| {
                let mut stmt = c.prepare("SELECT id FROM sessions WHERE workspace_uri = ?1")?;
                let rows = stmt.query_map([&ws], |r| r.get(0))?;
                Ok(rows.collect::<Result<Vec<String>, _>>()?)
            })
            .await
            .map_err(db_err)
    }

    pub async fn delete_sessions_for_workspace(&self, workspace: &str) -> AppResult<Vec<String>> {
        let ws = workspace.to_string();
        self.conn
            .call(move |c| {
                let tx = c.transaction()?;
                let ids: Vec<String> = {
                    let mut stmt = tx.prepare("SELECT id FROM sessions WHERE workspace_uri = ?1")?;
                    let rows = stmt.query_map([&ws], |r| r.get(0))?;
                    rows.collect::<Result<Vec<_>, _>>()?
                };
                for sid in &ids {
                    tx.execute("DELETE FROM rig_memory_log_chunks WHERE name = ?1", [sid])?;
                    tx.execute("DELETE FROM rig_memory_logs WHERE name = ?1", [sid])?;
                }
                tx.execute("DELETE FROM sessions WHERE workspace_uri = ?1", [&ws])?;
                tx.commit()?;
                Ok(ids)
            })
            .await
            .map_err(db_err)
    }
}

#[async_trait]
impl SessionStore for SqliteMemory {
    async fn load_conversation(&self, session_id: &str) -> AppResult<Conversation> {
        load_async(&self.rig_store, session_id)
            .await
            .map_err(|e| AppError::other(format!("Failed to load session log: {e}")))
    }

    async fn save_conversation(&self, session_id: &str, conv: &mut Conversation) -> AppResult<i64> {
        let sid = session_id.to_string();
        let exists = self
            .conn
            .call(move |c| {
                let found: Option<i64> = c
                    .query_row("SELECT 1 FROM sessions WHERE id = ?1", [&sid], |r| r.get(0))
                    .optional()?;
                Ok(found.is_some())
            })
            .await
            .map_err(db_err)?;
        if !exists {
            return Err(AppError::not_found("Session was deleted"));
        }
        save_async(&self.rig_store, session_id, conv)
            .await
            .map_err(|e| AppError::other(format!("Failed to save session log: {e}")))?;
        let now = now_ms();
        let sid = session_id.to_string();
        self.conn
            .call(move |c| {
                c.execute("UPDATE sessions SET updated_at = ?1 WHERE id = ?2", params![now, sid])?;
                Ok(())
            })
            .await
            .map_err(db_err)?;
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
        let now = now_ms();
        let sid = session_id.to_string();
        self.conn
            .call(move |c| {
                c.execute(
                    "UPDATE sessions SET context_tokens = ?1, input_tokens = input_tokens + ?2, output_tokens = output_tokens + ?3, cached_tokens = cached_tokens + ?4, reasoning_tokens = reasoning_tokens + ?5, updated_at = ?6 WHERE id = ?7",
                    params![
                        usage.context_tokens as i64,
                        usage.input_tokens as i64,
                        usage.output_tokens as i64,
                        usage.cached_tokens as i64,
                        usage.reasoning_tokens as i64,
                        now,
                        sid,
                    ],
                )?;
                Ok(())
            })
            .await
            .map_err(db_err)
    }

    async fn check_idempotency(&self, session_id: &str, key: &str) -> AppResult<Option<(String, i64)>> {
        let sid = session_id.to_string();
        let key = key.to_string();
        self.conn
            .call(move |c| {
                c.query_row(
                    "SELECT run_id, last_seq FROM idempotency_keys WHERE session_id = ?1 AND key = ?2",
                    params![sid, key],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
                )
                .optional()
                .map_err(Into::into)
            })
            .await
            .map_err(db_err)
    }

    async fn record_idempotency(&self, session_id: &str, key: &str, run_id: &str, seq: i64) -> AppResult<()> {
        let now = now_ms();
        let sid = session_id.to_string();
        let key = key.to_string();
        let run_id = run_id.to_string();
        self.conn
            .call(move |c| {
                c.execute(
                    "INSERT OR IGNORE INTO idempotency_keys (session_id, key, run_id, last_seq, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![sid, key, run_id, seq, now],
                )?;
                Ok(())
            })
            .await
            .map_err(db_err)
    }

    async fn set_session_title(&self, session_id: &str, title: &str) -> AppResult<()> {
        let sid = session_id.to_string();
        let title = title.to_string();
        self.conn
            .call(move |c| {
                c.execute("UPDATE sessions SET title = ?1 WHERE id = ?2", params![title, sid])?;
                Ok(())
            })
            .await
            .map_err(db_err)
    }
}
