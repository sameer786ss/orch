use std::sync::Arc;

use async_trait::async_trait;
use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use futures::stream::{self, StreamExt, TryStreamExt};
use orchharness::backend::SessionStore;
use orchharness::error::{AppError, AppResult};
use orchharness::persistence::{
    ChatEvent, HistoryUserPart, SessionRecord, SessionRecordPage, SessionSnapshot, SessionSummary,
    TurnUsage,
};

use crate::shared::config;
use crate::shared::db::{Database, SessionStorage};
use crate::shared::util::{fast_hash_hex, non_empty, now_ms};

const MAX_HYDRATED_MEDIA_BYTES: usize = 24 * 1024 * 1024;

pub fn workspace_doc_id(user_id: &str, workspace_uri: &str) -> String {
    fast_hash_hex(&format!("{user_id}\0{workspace_uri}"))
}

fn image_ext_for_mime(mime: &str) -> &'static str {
    match mime.trim().to_ascii_lowercase().as_str() {
        "image/jpeg" | "image/jpg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        _ => "png",
    }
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

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct OAuthStateRecord {
    pub state: String,
    pub user_id: String,
    pub platform: String,
    pub expires_at: i64,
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

impl CloudSessionRecord {
    pub fn is_running(&self, now_ms: i64) -> bool {
        self.run_status == "running"
            && now_ms.saturating_sub(self.run_heartbeat) < config::RUN_LEASE_SECS * 1000
    }

    pub fn last_seq(&self) -> i64 {
        self.next_seq.saturating_sub(1).max(0)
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
    Gone,
    Alive { owned: bool, cancel_requested: bool },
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
        sqlx::query_as::<_, CloudWorkspaceRecord>(
            "SELECT * FROM orch_cloud_workspaces WHERE doc_id = $1",
        )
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
        sqlx::query_as::<_, CloudWorkspaceRecord>(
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
            RETURNING *
            "#,
        )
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
        sqlx::query_as::<_, CloudWorkspaceRecord>(
            r#"
            SELECT * FROM orch_cloud_workspaces
            WHERE user_id = $1
            ORDER BY updated_at DESC
            LIMIT $2
            "#,
        )
        .bind(user_id)
        .bind(config::SESSION_PAGE_SIZE as i64)
        .fetch_all(&self.pool)
        .await
        .map_err(|e| format!("list workspaces failed: {e}"))
    }

    pub async fn delete_workspace(&self, doc_id: &str) -> Result<(), String> {
        sqlx::query("DELETE FROM orch_cloud_workspaces WHERE doc_id = $1")
            .bind(doc_id)
            .execute(&self.pool)
            .await
            .map_err(|e| format!("delete workspace failed: {e}"))?;
        Ok(())
    }

    pub async fn get_github_account(
        &self,
        user_id: &str,
    ) -> Result<Option<GithubAccountRecord>, String> {
        sqlx::query_as::<_, GithubAccountRecord>(
            "SELECT * FROM orch_github_accounts WHERE user_id = $1",
        )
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
        sqlx::query_as::<_, OAuthStateRecord>(
            "DELETE FROM orch_oauth_states WHERE state = $1 RETURNING *",
        )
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
        sqlx::query_as::<_, CloudSessionRecord>(
            "SELECT * FROM orch_cloud_sessions WHERE id = $1",
        )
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
        if let Some(created) = sqlx::query_as::<_, CloudSessionRecord>(
            r#"
            INSERT INTO orch_cloud_sessions (
                id, workspace_path, user_id, repo_url, model, created_at, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $6)
            ON CONFLICT (id) DO NOTHING
            RETURNING *
            "#,
        )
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

        let record = sqlx::query_as::<_, CloudSessionRecord>(
            r#"
            UPDATE orch_cloud_sessions
            SET updated_at = $2, model = $3
            WHERE id = $1
            RETURNING *
            "#,
        )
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
        let row: Option<(String, bool)> = sqlx::query_as(
            r#"
            UPDATE orch_cloud_sessions
            SET run_heartbeat = $2
            WHERE id = $1
            RETURNING run_id, cancel_requested
            "#,
        )
        .bind(id)
        .bind(now_ms())
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| format!("heartbeat failed: {e}"))?;

        match row {
            None => Ok(Beat::Gone),
            Some((current_run_id, cancel_requested)) => Ok(Beat::Alive {
                owned: current_run_id == run_id,
                cancel_requested,
            }),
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

    pub async fn list_sessions(
        &self,
        user_id: &str,
        workspace_path: Option<&str>,
    ) -> Result<Vec<SessionSummary>, String> {
        let rows = sqlx::query_as::<_, CloudSessionRecord>(
            r#"
            SELECT * FROM orch_cloud_sessions
            WHERE user_id = $1
              AND ($2::TEXT IS NULL OR workspace_path = $2)
            ORDER BY updated_at DESC, id DESC
            LIMIT $3
            "#,
        )
        .bind(user_id)
        .bind(workspace_path)
        .bind(config::SESSION_PAGE_SIZE as i64)
        .fetch_all(&self.pool)
        .await
        .map_err(|e| format!("list sessions failed: {e}"))?;

        Ok(rows
            .into_iter()
            .map(CloudSessionRecord::into_summary)
            .collect())
    }

    pub async fn delete_session_and_entries(&self, id: &str) -> Result<(), String> {
        sqlx::query("DELETE FROM orch_cloud_sessions WHERE id = $1")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(|e| format!("delete session failed: {e}"))?;
        Ok(())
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

    pub async fn get_entries_after(
        &self,
        session_id: &str,
        after_seq: i64,
    ) -> AppResult<Vec<SessionRecord>> {
        let rows: Vec<(i64, String)> = sqlx::query_as(
            r#"
            SELECT seq, record
            FROM orch_cloud_session_entries
            WHERE session_id = $1 AND seq > $2
            ORDER BY seq ASC
            "#,
        )
        .bind(session_id)
        .bind(after_seq)
        .fetch_all(&self.db.pool)
        .await
        .map_err(|e| AppError::other(format!("get entries after failed: {e}")))?;

        let parsed = rows
            .into_iter()
            .map(|(seq, raw)| {
                serde_json::from_str::<ChatEvent>(&raw)
                    .map(|event| (seq, event))
                    .map_err(|e| {
                        AppError::other(format!("corrupt session entry {session_id}/{seq}: {e}"))
                    })
            })
            .collect::<AppResult<Vec<_>>>()?;

        let media_budget = Arc::new(std::sync::atomic::AtomicUsize::new(MAX_HYDRATED_MEDIA_BYTES));
        stream::iter(parsed)
            .map(|(seq, mut event)| {
                let budget = media_budget.clone();
                async move {
                    self.hydrate_media(&mut event, &budget).await?;
                    Ok::<_, AppError>(SessionRecord { seq, event })
                }
            })
            .buffered(8)
            .try_collect::<Vec<_>>()
            .await
    }

    async fn externalize_media(&self, records: &[ChatEvent]) -> AppResult<Vec<ChatEvent>> {
        let storage = self.storage.clone();
        stream::iter(records.iter().cloned())
            .map(|record| {
                let storage = storage.clone();
                async move {
                    match record {
                        ChatEvent::User { content } => {
                            let next_content = stream::iter(content)
                                .map(|part| {
                                    let storage = storage.clone();
                                    async move {
                                        match part {
                                            HistoryUserPart::Image {
                                                mime_type,
                                                data: Some(b64),
                                                uri: None,
                                            } => match STANDARD.decode(&b64) {
                                                Ok(bytes) => {
                                                    let ext = image_ext_for_mime(&mime_type);
                                                    let hash = fast_hash_hex(&b64);
                                                    let key = format!("blobs/{hash}.{ext}");
                                                    storage.write_bytes(&key, &bytes).await?;
                                                    Ok::<HistoryUserPart, AppError>(HistoryUserPart::Image {
                                                        mime_type,
                                                        data: None,
                                                        uri: Some(format!("r2://{key}")),
                                                    })
                                                }
                                                Err(_) => Ok(HistoryUserPart::Image {
                                                    mime_type,
                                                    data: Some(b64),
                                                    uri: None,
                                                }),
                                            },
                                            other => Ok(other),
                                        }
                                    }
                                })
                                .buffered(8)
                                .try_collect::<Vec<_>>()
                                .await?;
                            Ok(ChatEvent::User { content: next_content })
                        }
                        other => Ok(other),
                    }
                }
            })
            .buffered(8)
            .try_collect()
            .await
    }

    async fn hydrate_media(
        &self,
        record: &mut ChatEvent,
        budget_remaining: &std::sync::atomic::AtomicUsize,
    ) -> AppResult<()> {
        let ChatEvent::User { content } = record else {
            return Ok(());
        };
        let keys: Vec<(usize, String)> = content
            .iter()
            .enumerate()
            .filter_map(|(index, part)| match part {
                HistoryUserPart::Image {
                    data: None,
                    uri: Some(uri),
                    ..
                } => uri
                    .strip_prefix("r2://")
                    .map(|key| (index, key.to_string())),
                _ => None,
            })
            .collect();
        if keys.is_empty()
            || budget_remaining.load(std::sync::atomic::Ordering::Relaxed) == 0
        {
            return Ok(());
        }
        let results = stream::iter(keys)
            .map(|(index, key)| {
                let storage = self.storage.clone();
                async move { Ok::<_, AppError>((index, storage.read_bytes(&key).await?)) }
            })
            .buffered(8)
            .try_collect::<Vec<_>>()
            .await?;
        for (index, bytes) in results {
            let Some(bytes) = bytes else {
                continue;
            };
            let size = bytes.len();
            let mut cur = budget_remaining.load(std::sync::atomic::Ordering::Relaxed);
            let allowed = loop {
                if size > cur {
                    break false;
                }
                match budget_remaining.compare_exchange_weak(
                    cur,
                    cur - size,
                    std::sync::atomic::Ordering::AcqRel,
                    std::sync::atomic::Ordering::Relaxed,
                ) {
                    Ok(_) => break true,
                    Err(actual) => cur = actual,
                }
            };
            if !allowed {
                continue;
            }
            if let HistoryUserPart::Image { data, uri, .. } = &mut content[index] {
                *data = Some(STANDARD.encode(&bytes));
                *uri = None;
            }
        }
        Ok(())
    }
}

#[async_trait]
impl SessionStore for CloudSessionStore {
    async fn load_snapshot(&self, _session_id: &str) -> AppResult<SessionSnapshot> {
        Ok(self
            .storage
            .read_json::<SessionSnapshot>("conversation.json")
            .await?
            .unwrap_or_default())
    }

    async fn save_snapshot(&self, _session_id: &str, snapshot: &SessionSnapshot) -> AppResult<()> {
        self.storage.write_json("conversation.json", snapshot).await
    }

    async fn append_history(&self, session_id: &str, records: &[ChatEvent]) -> AppResult<()> {
        if records.is_empty() {
            return Ok(());
        }
        let prepared = self.externalize_media(records).await?;
        let payloads: Vec<String> = prepared
            .iter()
            .map(|record| {
                serde_json::to_string(record)
                    .map_err(|e| AppError::other(format!("serialize history record failed: {e}")))
            })
            .collect::<AppResult<Vec<_>>>()?;

        sqlx::query(
            r#"
            WITH seq_range AS (
                UPDATE orch_cloud_sessions
                SET next_seq = next_seq + $2,
                    updated_at = $3
                WHERE id = $1
                RETURNING next_seq - $2 AS start_seq
            )
            INSERT INTO orch_cloud_session_entries (session_id, seq, record)
            SELECT $1, seq_range.start_seq + idx - 1, elem
            FROM seq_range, UNNEST($4::TEXT[]) WITH ORDINALITY AS t(elem, idx)
            ON CONFLICT (session_id, seq) DO UPDATE SET record = EXCLUDED.record
            "#,
        )
        .bind(session_id)
        .bind(payloads.len() as i64)
        .bind(now_ms())
        .bind(&payloads)
        .execute(&self.db.pool)
        .await
        .map_err(|e| AppError::other(format!("append history failed: {e}")))?;

        Ok(())
    }

    async fn get_history(
        &self,
        session_id: &str,
        limit: usize,
        before_seq: Option<i64>,
    ) -> AppResult<SessionRecordPage> {
        let mut rows: Vec<(i64, String)> = sqlx::query_as(
            r#"
            SELECT seq, record
            FROM orch_cloud_session_entries
            WHERE session_id = $1
              AND ($2::BIGINT IS NULL OR seq < $2)
            ORDER BY seq DESC
            LIMIT $3
            "#,
        )
        .bind(session_id)
        .bind(before_seq)
        .bind((limit + 1) as i64)
        .fetch_all(&self.db.pool)
        .await
        .map_err(|e| AppError::other(format!("get history failed: {e}")))?;

        let has_more = rows.len() > limit;
        rows.truncate(limit);
        rows.reverse();

        let parsed = rows
            .into_iter()
            .map(|(seq, raw)| {
                serde_json::from_str::<ChatEvent>(&raw)
                    .map(|record| (seq, record))
                    .map_err(|e| {
                        AppError::other(format!("corrupt session entry {session_id}/{seq}: {e}"))
                    })
            })
            .collect::<AppResult<Vec<_>>>()?;

        let media_budget = Arc::new(std::sync::atomic::AtomicUsize::new(MAX_HYDRATED_MEDIA_BYTES));
        let records = stream::iter(parsed)
            .map(|(seq, mut record)| {
                let budget = media_budget.clone();
                async move {
                    self.hydrate_media(&mut record, &budget).await?;
                    Ok::<_, AppError>(SessionRecord { seq, event: record })
                }
            })
            .buffered(8)
            .try_collect::<Vec<_>>()
            .await?;

        let earliest_seq = records.first().map(|r| r.seq);
        Ok(SessionRecordPage {
            records,
            has_more,
            earliest_seq,
        })
    }

    async fn set_context_tokens(&self, session_id: &str, tokens: u64) -> AppResult<()> {
        sqlx::query(
            "UPDATE orch_cloud_sessions SET context_tokens = $2, updated_at = $3 WHERE id = $1",
        )
        .bind(session_id)
        .bind(i64::try_from(tokens).unwrap_or(i64::MAX))
        .bind(now_ms())
        .execute(&self.db.pool)
        .await
        .map_err(|e| AppError::other(format!("set context tokens failed: {e}")))?;
        Ok(())
    }

    async fn record_usage(&self, session_id: &str, usage: &TurnUsage) -> AppResult<()> {
        sqlx::query(
            r#"
            UPDATE orch_cloud_sessions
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
}
