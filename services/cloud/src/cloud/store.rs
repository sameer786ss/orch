use async_trait::async_trait;
use orch_protocol::events::{SessionPageResponse, SessionRecord, SessionRecordPage, SessionSummary};
use orchharness::backend::SessionStore;
use orchharness::error::{AppError, AppResult};
use orchharness::persistence::{ChatEvent, CommitAck, CompactionCommit, SessionSnapshot, StepCommit};

use crate::shared::config;
use crate::shared::db::{Database, SessionStorage};
use crate::shared::util::{non_empty, now_ms, sha256_hex};

pub fn workspace_doc_id(user_id: &str, workspace_uri: &str) -> String {
    sha256_hex(format!("{user_id}\0{workspace_uri}").as_bytes())
}

fn checkpoint_key(rev: u64) -> String {
    format!("checkpoints/{rev}.json")
}

fn encode_session_cursor(updated_at: i64, id: &str) -> String {
    format!("{updated_at}:{id}")
}

fn decode_session_cursor(cursor: &str) -> Option<(i64, &str)> {
    let (ts, id) = cursor.split_once(':')?;
    let parsed_ts = ts.parse::<i64>().ok()?;
    if id.is_empty() {
        return None;
    }
    Some((parsed_ts, id))
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct CloudWorkspaceRecord {
    pub doc_id: String,
    pub user_id: String,
    pub name: String,
    pub workspace_uri: String,
    pub repo_url: String,
    pub repo_dir: String,
    pub is_private: bool,
    pub sandbox_id: String,
    pub domain: String,
    pub envd_access_token: String,
    pub created_at: i64,
    pub updated_at: i64,
}

macro_rules! workspace_cols {
    () => {
        "doc_id, user_id, name, workspace_uri, repo_url, repo_dir, is_private, sandbox_id, domain, envd_access_token, created_at, updated_at"
    };
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct GithubAccountRecord {
    pub user_id: String,
    pub github_id: String,
    pub login: String,
    pub name: String,
    pub avatar_url: String,
    pub email: String,
    pub token_ciphertext: String,
    pub updated_at: i64,
}

macro_rules! github_account_cols {
    () => {
        "user_id, github_id, login, name, avatar_url, email, token_ciphertext, updated_at"
    };
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct OAuthStateRecord {
    pub state: String,
    pub user_id: String,
    pub platform: String,
    pub expires_at: i64,
}

macro_rules! oauth_state_cols {
    () => {
        "state, user_id, platform, expires_at"
    };
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct CloudSessionRecord {
    pub id: String,
    pub title: String,
    pub workspace_path: String,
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

macro_rules! session_cols {
    () => {
        "id, title, workspace_path, user_id, updated_at, context_tokens, input_tokens, output_tokens, cached_tokens, reasoning_tokens, run_status, run_heartbeat, next_seq"
    };
}

impl CloudSessionRecord {
    pub fn last_seq(&self) -> i64 {
        (self.next_seq - 1).max(0)
    }

    pub fn is_running(&self, now_ms: i64) -> bool {
        self.run_status == "running"
            && now_ms.saturating_sub(self.run_heartbeat) < config::RUN_LEASE_SECS * 1000
    }

    fn into_summary(self) -> SessionSummary {
        let running = self.is_running(now_ms());
        SessionSummary {
            id: self.id,
            title: non_empty(self.title),
            workspace_path: non_empty(self.workspace_path),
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

pub enum Beat {
    Lost,
    Alive { cancel_requested: bool },
}

pub enum Acquire {
    Acquired,
    Busy,
}

impl Database {
    pub async fn get_workspace(
        &self,
        doc_id: &str,
    ) -> Result<Option<CloudWorkspaceRecord>, String> {
        sqlx::query_as::<_, CloudWorkspaceRecord>(concat!(
            "SELECT ",
            workspace_cols!(),
            " FROM orch_cloud_workspaces WHERE doc_id = $1"
        ))
        .bind(doc_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| format!("get workspace failed: {e}"))
    }

    pub async fn save_workspace(
        &self,
        doc_id: &str,
        user_id: &str,
        name: &str,
        workspace_uri: &str,
        repo_url: &str,
        repo_dir: &str,
        is_private: bool,
    ) -> Result<CloudWorkspaceRecord, String> {
        sqlx::query_as::<_, CloudWorkspaceRecord>(concat!(
            r#"
            INSERT INTO orch_cloud_workspaces (
                doc_id, user_id, name, workspace_uri, repo_url, repo_dir,
                is_private, created_at, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
            ON CONFLICT (doc_id) DO UPDATE SET
                name = EXCLUDED.name,
                workspace_uri = EXCLUDED.workspace_uri,
                repo_url = EXCLUDED.repo_url,
                repo_dir = EXCLUDED.repo_dir,
                is_private = EXCLUDED.is_private,
                updated_at = EXCLUDED.updated_at
            RETURNING "#,
            workspace_cols!()
        ))
        .bind(doc_id)
        .bind(user_id)
        .bind(name)
        .bind(workspace_uri)
        .bind(repo_url)
        .bind(repo_dir)
        .bind(is_private)
        .bind(now_ms())
        .fetch_one(&self.pool)
        .await
        .map_err(|e| format!("save workspace failed: {e}"))
    }

    pub async fn upsert_workspace(&self, record: &CloudWorkspaceRecord) -> Result<(), String> {
        sqlx::query(
            r#"
            INSERT INTO orch_cloud_workspaces (
                doc_id, user_id, name, workspace_uri, repo_url, repo_dir,
                is_private, sandbox_id, domain, envd_access_token, created_at, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
            ON CONFLICT (doc_id) DO UPDATE SET
                user_id = EXCLUDED.user_id,
                name = EXCLUDED.name,
                workspace_uri = EXCLUDED.workspace_uri,
                repo_url = EXCLUDED.repo_url,
                repo_dir = EXCLUDED.repo_dir,
                is_private = EXCLUDED.is_private,
                sandbox_id = EXCLUDED.sandbox_id,
                domain = EXCLUDED.domain,
                envd_access_token = EXCLUDED.envd_access_token,
                created_at = EXCLUDED.created_at,
                updated_at = EXCLUDED.updated_at
            "#,
        )
        .bind(&record.doc_id)
        .bind(&record.user_id)
        .bind(&record.name)
        .bind(&record.workspace_uri)
        .bind(&record.repo_url)
        .bind(&record.repo_dir)
        .bind(record.is_private)
        .bind(&record.sandbox_id)
        .bind(&record.domain)
        .bind(&record.envd_access_token)
        .bind(record.created_at)
        .bind(record.updated_at)
        .execute(&self.pool)
        .await
        .map_err(|e| format!("upsert workspace failed: {e}"))?;
        Ok(())
    }

    pub async fn list_workspaces(
        &self,
        user_id: &str,
    ) -> Result<Vec<CloudWorkspaceRecord>, String> {
        sqlx::query_as::<_, CloudWorkspaceRecord>(concat!(
            "SELECT ",
            workspace_cols!(),
            r#" FROM orch_cloud_workspaces
            WHERE user_id = $1
            ORDER BY updated_at DESC
            LIMIT $2
            "#
        ))
        .bind(user_id)
        .bind(config::SESSION_PAGE_SIZE as i64)
        .fetch_all(&self.pool)
        .await
        .map_err(|e| format!("list workspaces failed: {e}"))
    }

    pub async fn get_github_account(
        &self,
        user_id: &str,
    ) -> Result<Option<GithubAccountRecord>, String> {
        sqlx::query_as::<_, GithubAccountRecord>(concat!(
            "SELECT ",
            github_account_cols!(),
            " FROM orch_github_accounts WHERE user_id = $1"
        ))
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| format!("get github account failed: {e}"))
    }

    pub async fn upsert_github_account(
        &self,
        record: &GithubAccountRecord,
    ) -> Result<(), String> {
        sqlx::query(
            r#"
            INSERT INTO orch_github_accounts (
                user_id, github_id, login, name, avatar_url, email, token_ciphertext, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            ON CONFLICT (user_id) DO UPDATE SET
                github_id = EXCLUDED.github_id,
                login = EXCLUDED.login,
                name = EXCLUDED.name,
                avatar_url = EXCLUDED.avatar_url,
                email = EXCLUDED.email,
                token_ciphertext = EXCLUDED.token_ciphertext,
                updated_at = EXCLUDED.updated_at
            "#,
        )
        .bind(&record.user_id)
        .bind(&record.github_id)
        .bind(&record.login)
        .bind(&record.name)
        .bind(&record.avatar_url)
        .bind(&record.email)
        .bind(&record.token_ciphertext)
        .bind(record.updated_at)
        .execute(&self.pool)
        .await
        .map_err(|e| format!("upsert github account failed: {e}"))?;
        Ok(())
    }

    pub async fn delete_github_account(&self, user_id: &str) -> Result<(), String> {
        sqlx::query("DELETE FROM orch_github_accounts WHERE user_id = $1")
            .bind(user_id)
            .execute(&self.pool)
            .await
            .map_err(|e| format!("delete github account failed: {e}"))?;
        Ok(())
    }

    pub async fn put_oauth_state(&self, record: &OAuthStateRecord) -> Result<(), String> {
        sqlx::query(
            "INSERT INTO orch_oauth_states (state, user_id, platform, expires_at) VALUES ($1, $2, $3, $4)",
        )
        .bind(&record.state)
        .bind(&record.user_id)
        .bind(&record.platform)
        .bind(record.expires_at)
        .execute(&self.pool)
        .await
        .map_err(|e| format!("store oauth state failed: {e}"))?;
        Ok(())
    }

    pub async fn take_oauth_state(&self, state: &str) -> Result<Option<OAuthStateRecord>, String> {
        sqlx::query_as::<_, OAuthStateRecord>(concat!(
            "DELETE FROM orch_oauth_states WHERE state = $1 RETURNING ",
            oauth_state_cols!()
        ))
        .bind(state)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| format!("consume oauth state failed: {e}"))
    }

    pub async fn list_all_session_ids_for_workspace(
        &self,
        user_id: &str,
        workspace_path: &str,
    ) -> Result<Vec<String>, String> {
        let rows: Vec<(String,)> = sqlx::query_as(
            "SELECT id FROM orch_cloud_sessions WHERE user_id = $1 AND workspace_path = $2",
        )
        .bind(user_id)
        .bind(workspace_path)
        .fetch_all(&self.pool)
        .await
        .map_err(|e| format!("list workspace sessions failed: {e}"))?;

        Ok(rows.into_iter().map(|(id,)| id).collect())
    }

    pub async fn get_session(&self, id: &str) -> Result<Option<CloudSessionRecord>, String> {
        sqlx::query_as::<_, CloudSessionRecord>(concat!(
            "SELECT ",
            session_cols!(),
            " FROM orch_cloud_sessions WHERE id = $1"
        ))
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| format!("get session failed: {e}"))
    }

    pub async fn ensure_session(
        &self,
        id: &str,
        workspace_path: &str,
        user_id: &str,
        repo_url: &str,
        model: &str,
    ) -> Result<(CloudSessionRecord, bool), String> {
        let now = now_ms();
        if let Some(created) = sqlx::query_as::<_, CloudSessionRecord>(concat!(
            r#"
            INSERT INTO orch_cloud_sessions (
                id, workspace_path, user_id, repo_url, model, created_at, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $6)
            ON CONFLICT (id) DO NOTHING
            RETURNING "#,
            session_cols!()
        ))
        .bind(id)
        .bind(workspace_path)
        .bind(user_id)
        .bind(repo_url)
        .bind(model)
        .bind(now)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| format!("create session failed: {e}"))?
        {
            return Ok((created, true));
        }

        let record = sqlx::query_as::<_, CloudSessionRecord>(concat!(
            r#"
            UPDATE orch_cloud_sessions
            SET updated_at = $2, model = $3
            WHERE id = $1
            RETURNING "#,
            session_cols!()
        ))
        .bind(id)
        .bind(now)
        .bind(model)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| format!("update session failed: {e}"))?
        .ok_or_else(|| format!("session {id} disappeared during ensure_session"))?;

        if record.user_id != user_id {
            return Err("session does not belong to user".to_string());
        }
        if record.workspace_path != workspace_path {
            return Err("session belongs to a different workspace".to_string());
        }
        Ok((record, false))
    }

    pub async fn set_session_title(&self, id: &str, title: &str) -> Result<(), String> {
        sqlx::query("UPDATE orch_cloud_sessions SET title = $2 WHERE id = $1")
            .bind(id)
            .bind(title)
            .execute(&self.pool)
            .await
            .map_err(|e| format!("set session title failed: {e}"))?;
        Ok(())
    }

    pub async fn release_run(&self, id: &str, run_id: &str) -> Result<(), String> {
        sqlx::query(
            r#"
            UPDATE orch_cloud_sessions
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
        .map_err(|e| format!("release run failed: {e}"))?;
        Ok(())
    }

    pub async fn request_cancel(&self, id: &str) -> Result<(), String> {
        sqlx::query("UPDATE orch_cloud_sessions SET cancel_requested = TRUE WHERE id = $1")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(|e| format!("request cancel failed: {e}"))?;
        Ok(())
    }

    pub async fn heartbeat(&self, id: &str, run_id: &str) -> Result<Beat, String> {
        let row: Option<(bool,)> = sqlx::query_as(
            r#"
            UPDATE orch_cloud_sessions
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
        .map_err(|e| format!("heartbeat failed: {e}"))?;

        match row {
            None => Ok(Beat::Lost),
            Some((cancel_requested,)) => Ok(Beat::Alive { cancel_requested }),
        }
    }

    pub async fn acquire_run(&self, id: &str, run_id: &str) -> Result<Acquire, String> {
        let now = now_ms();
        let lease_ms = config::RUN_LEASE_SECS * 1000;
        let result = sqlx::query(
            r#"
            UPDATE orch_cloud_sessions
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
        .map_err(|e| format!("acquire run failed: {e}"))?;

        if result.rows_affected() == 1 {
            Ok(Acquire::Acquired)
        } else {
            Ok(Acquire::Busy)
        }
    }

    pub async fn list_sessions_page(
        &self,
        user_id: &str,
        workspace_path: Option<&str>,
        limit: usize,
        cursor: Option<&str>,
    ) -> Result<SessionPageResponse, String> {
        let clamped_limit = limit.clamp(1, config::MAX_SESSIONS_LIMIT);
        let fetch_limit = (clamped_limit + 1) as i64;
        let parsed_cursor = cursor.and_then(decode_session_cursor);

        let mut rows = match (workspace_path, parsed_cursor) {
            (Some(ws), Some((c_ts, c_id))) => {
                sqlx::query_as::<_, CloudSessionRecord>(concat!(
                    "SELECT ",
                    session_cols!(),
                    r#" FROM orch_cloud_sessions
                    WHERE user_id = $1
                      AND workspace_path = $2
                      AND (updated_at, id) < ($3, $4)
                    ORDER BY updated_at DESC, id DESC
                    LIMIT $5
                    "#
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
                    r#" FROM orch_cloud_sessions
                    WHERE user_id = $1
                      AND workspace_path = $2
                    ORDER BY updated_at DESC, id DESC
                    LIMIT $3
                    "#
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
                    r#" FROM orch_cloud_sessions
                    WHERE user_id = $1
                      AND (updated_at, id) < ($2, $3)
                    ORDER BY updated_at DESC, id DESC
                    LIMIT $4
                    "#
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
                    r#" FROM orch_cloud_sessions
                    WHERE user_id = $1
                    ORDER BY updated_at DESC, id DESC
                    LIMIT $2
                    "#
                ))
                .bind(user_id)
                .bind(fetch_limit)
                .fetch_all(&self.pool)
                .await
            }
        }
        .map_err(|e| format!("list sessions failed: {e}"))?;

        let has_more = rows.len() > clamped_limit;
        rows.truncate(clamped_limit);
        let next_cursor = has_more
            .then(|| rows.last().map(|r| encode_session_cursor(r.updated_at, &r.id)))
            .flatten();

        Ok(SessionPageResponse {
            items: rows
                .into_iter()
                .map(CloudSessionRecord::into_summary)
                .collect(),
            next_cursor,
        })
    }

    pub async fn delete_session_atomic(&self, id: &str) -> Result<(), String> {
        let mut tx = self
            .pool
            .begin()
            .await
            .map_err(|e| format!("begin delete session tx failed: {e}"))?;
        let res = sqlx::query("DELETE FROM orch_cloud_sessions WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("delete session failed: {e}"))?;
        if res.rows_affected() > 0 {
            Database::enqueue_pending_deletions_tx(
                &mut tx,
                &[SessionStorage::prefix_for_session(id)],
            )
            .await?;
        }
        tx.commit()
            .await
            .map_err(|e| format!("commit delete session tx failed: {e}"))?;
        Ok(())
    }

    pub async fn delete_workspace_atomic(
        &self,
        doc_id: &str,
        user_id: &str,
        workspace_uri: &str,
    ) -> Result<Vec<String>, String> {
        let mut tx = self
            .pool
            .begin()
            .await
            .map_err(|e| format!("begin delete workspace tx failed: {e}"))?;

        let deleted_sessions: Vec<(String,)> = sqlx::query_as(
            "DELETE FROM orch_cloud_sessions WHERE user_id = $1 AND workspace_path = $2 RETURNING id",
        )
        .bind(user_id)
        .bind(workspace_uri)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| format!("delete workspace sessions failed: {e}"))?;

        let session_ids: Vec<String> = deleted_sessions.into_iter().map(|(id,)| id).collect();
        let prefixes: Vec<String> = session_ids
            .iter()
            .map(|id| SessionStorage::prefix_for_session(id))
            .collect();
        Database::enqueue_pending_deletions_tx(&mut tx, &prefixes).await?;

        sqlx::query("DELETE FROM orch_cloud_workspaces WHERE doc_id = $1 AND user_id = $2")
            .bind(doc_id)
            .bind(user_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("delete workspace failed: {e}"))?;

        tx.commit()
            .await
            .map_err(|e| format!("commit delete workspace tx failed: {e}"))?;
        Ok(session_ids)
    }
}

#[derive(Clone)]
pub struct CloudSessionStore {
    db: Database,
    storage: SessionStorage,
}

impl CloudSessionStore {
    pub fn new(db: Database, storage: SessionStorage) -> Self {
        Self { db, storage }
    }

    pub async fn get_entries_after_batch(
        &self,
        session_id: &str,
        after_seq: i64,
        limit: usize,
    ) -> AppResult<Vec<SessionRecord>> {
        let rows: Vec<(i64, String)> = sqlx::query_as(
            r#"
            SELECT seq, record
            FROM orch_cloud_session_entries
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
}

#[async_trait]
impl SessionStore for CloudSessionStore {
    async fn load_snapshot(&self, session_id: &str) -> AppResult<SessionSnapshot> {
        let rev: Option<(i64,)> = sqlx::query_as(
            "SELECT checkpoint_rev FROM orch_cloud_sessions WHERE id = $1",
        )
        .bind(session_id)
        .fetch_optional(&self.db.pool)
        .await
        .map_err(|e| AppError::other(format!("load snapshot rev failed: {e}")))?;

        let Some((rev,)) = rev else {
            return Ok(SessionSnapshot::default());
        };
        if rev <= 0 {
            return Ok(SessionSnapshot::default());
        }
        let mut snap = self
            .storage
            .read_json::<SessionSnapshot>(&checkpoint_key(rev as u64))
            .await?
            .unwrap_or_default();
        snap.rev = rev as u64;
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

        // Write versioned checkpoint to R2 BEFORE opening the SQL transaction so DB locks are never held over R2 I/O.
        let target_checkpoint_rev = if let Some(mut snap) = commit.snapshot {
            let next_rev = snap.rev.saturating_add(1);
            snap.rev = next_rev;
            self.storage
                .write_json(&checkpoint_key(next_rev), &snap)
                .await?;
            Some(next_rev as i64)
        } else {
            None
        };

        let mut tx = self
            .db
            .pool
            .begin()
            .await
            .map_err(|e| AppError::other(format!("begin commit_step tx failed: {e}")))?;

        if let Some(ref key) = commit.idempotency_key {
            let existing: Option<(i64, i64)> = sqlx::query_as(
                r#"
                SELECT rev, last_seq
                FROM orch_cloud_step_commits
                WHERE session_id = $1 AND idempotency_key = $2
                "#,
            )
            .bind(session_id)
            .bind(key)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| AppError::other(format!("idempotency lookup failed: {e}")))?;

            if let Some((rev, last_seq)) = existing {
                tx.commit()
                    .await
                    .map_err(|e| AppError::other(format!("commit idempotent lookup failed: {e}")))?;
                return Ok(CommitAck {
                    rev: rev.max(0) as u64,
                    last_seq,
                });
            }
        }

        let event_count = payloads.len() as i64;
        let usage = commit.usage;
        let context_tokens = commit
            .context_tokens
            .or_else(|| usage.map(|u| u.context_tokens))
            .map(|v| i64::try_from(v).unwrap_or(i64::MAX));
        let input_delta = usage
            .map(|u| i64::try_from(u.input_tokens).unwrap_or(i64::MAX))
            .unwrap_or(0);
        let output_delta = usage
            .map(|u| i64::try_from(u.output_tokens).unwrap_or(i64::MAX))
            .unwrap_or(0);
        let cached_delta = usage
            .map(|u| i64::try_from(u.cached_tokens).unwrap_or(i64::MAX))
            .unwrap_or(0);
        let reasoning_delta = usage
            .map(|u| i64::try_from(u.reasoning_tokens).unwrap_or(i64::MAX))
            .unwrap_or(0);

        let (start_seq, new_next_seq, new_rev): (i64, i64, i64) = sqlx::query_as(
            r#"
            UPDATE orch_cloud_sessions
            SET next_seq = next_seq + $2,
                context_tokens = COALESCE($3, context_tokens),
                input_tokens = input_tokens + $4,
                output_tokens = output_tokens + $5,
                cached_tokens = cached_tokens + $6,
                reasoning_tokens = reasoning_tokens + $7,
                checkpoint_rev = CASE
                    WHEN $8::BIGINT IS NOT NULL AND $8 > checkpoint_rev THEN $8
                    ELSE checkpoint_rev
                END,
                updated_at = $9
            WHERE id = $1
            RETURNING next_seq - $2 AS start_seq, next_seq, checkpoint_rev
            "#,
        )
        .bind(session_id)
        .bind(event_count)
        .bind(context_tokens)
        .bind(input_delta)
        .bind(output_delta)
        .bind(cached_delta)
        .bind(reasoning_delta)
        .bind(target_checkpoint_rev)
        .bind(now_ms())
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| AppError::other(format!("commit_step session update failed: {e}")))?;

        if !payloads.is_empty() {
            sqlx::query(
                r#"
                INSERT INTO orch_cloud_session_entries (session_id, seq, record)
                SELECT $1, $2 + idx - 1, elem
                FROM UNNEST($3::TEXT[]) WITH ORDINALITY AS t(elem, idx)
                ON CONFLICT (session_id, seq) DO UPDATE SET record = EXCLUDED.record
                "#,
            )
            .bind(session_id)
            .bind(start_seq)
            .bind(&payloads)
            .execute(&mut *tx)
            .await
            .map_err(|e| AppError::other(format!("commit_step entries insert failed: {e}")))?;
        }

        let last_seq = new_next_seq.saturating_sub(1).max(0);
        if let Some(ref key) = commit.idempotency_key {
            sqlx::query(
                r#"
                INSERT INTO orch_cloud_step_commits (session_id, idempotency_key, rev, last_seq, created_at)
                VALUES ($1, $2, $3, $4, $5)
                ON CONFLICT (session_id, idempotency_key) DO NOTHING
                "#,
            )
            .bind(session_id)
            .bind(key)
            .bind(new_rev)
            .bind(last_seq)
            .bind(now_ms())
            .execute(&mut *tx)
            .await
            .map_err(|e| AppError::other(format!("commit_step idempotency insert failed: {e}")))?;
        }

        tx.commit()
            .await
            .map_err(|e| AppError::other(format!("commit_step tx commit failed: {e}")))?;

        Ok(CommitAck {
            rev: new_rev.max(0) as u64,
            last_seq,
        })
    }

    async fn commit_compaction(
        &self,
        session_id: &str,
        commit: CompactionCommit,
    ) -> AppResult<CommitAck> {
        let next_rev = commit.expected_rev.saturating_add(1);
        let mut snap = commit.snapshot;
        snap.rev = next_rev;
        self.storage
            .write_json(&checkpoint_key(next_rev), &snap)
            .await?;

        let payloads: Vec<String> = commit
            .events
            .iter()
            .map(|record| {
                serde_json::to_string(record)
                    .map_err(|e| AppError::other(format!("serialize compaction record failed: {e}")))
            })
            .collect::<AppResult<Vec<_>>>()?;

        let mut tx = self
            .db
            .pool
            .begin()
            .await
            .map_err(|e| AppError::other(format!("begin commit_compaction tx failed: {e}")))?;

        let event_count = payloads.len() as i64;
        let updated: Option<(i64, i64)> = sqlx::query_as(
            r#"
            UPDATE orch_cloud_sessions
            SET checkpoint_rev = $2,
                context_tokens = $3,
                next_seq = next_seq + $4,
                updated_at = $5
            WHERE id = $1 AND checkpoint_rev = $6
            RETURNING next_seq - $4 AS start_seq, next_seq
            "#,
        )
        .bind(session_id)
        .bind(next_rev as i64)
        .bind(i64::try_from(commit.context_tokens).unwrap_or(i64::MAX))
        .bind(event_count)
        .bind(now_ms())
        .bind(commit.expected_rev as i64)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| AppError::other(format!("commit_compaction update failed: {e}")))?;

        let Some((start_seq, new_next_seq)) = updated else {
            return Err(AppError::conflict(format!(
                "compaction revision conflict on session {session_id} (expected rev {})",
                commit.expected_rev
            )));
        };

        if !payloads.is_empty() {
            sqlx::query(
                r#"
                INSERT INTO orch_cloud_session_entries (session_id, seq, record)
                SELECT $1, $2 + idx - 1, elem
                FROM UNNEST($3::TEXT[]) WITH ORDINALITY AS t(elem, idx)
                ON CONFLICT (session_id, seq) DO UPDATE SET record = EXCLUDED.record
                "#,
            )
            .bind(session_id)
            .bind(start_seq)
            .bind(&payloads)
            .execute(&mut *tx)
            .await
            .map_err(|e| AppError::other(format!("commit_compaction entries insert failed: {e}")))?;
        }

        tx.commit()
            .await
            .map_err(|e| AppError::other(format!("commit_compaction tx commit failed: {e}")))?;

        Ok(CommitAck {
            rev: next_rev,
            last_seq: new_next_seq.saturating_sub(1).max(0),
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
                    SELECT seq, record
                    FROM orch_cloud_session_entries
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
                    SELECT seq, record
                    FROM orch_cloud_session_entries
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
}
