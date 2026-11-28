use std::io;
use std::sync::Arc;
use std::time::Duration;

use aws_sdk_s3::config::{BehaviorVersion, Builder as S3ConfigBuilder, Credentials, Region};
use aws_sdk_s3::primitives::ByteStream;
use aws_sdk_s3::types::{Delete, ObjectIdentifier};
use orchharness::error::{AppError, AppResult};
use serde::de::DeserializeOwned;
use serde::Serialize;
use sqlx::postgres::PgPoolOptions;
use sqlx::PgPool;

use crate::shared::config::{self, R2Config};

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS orch_cloud_workspaces (
    doc_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    workspace_uri TEXT NOT NULL,
    repo_url TEXT NOT NULL,
    repo_dir TEXT NOT NULL,
    is_private BOOLEAN NOT NULL DEFAULT FALSE,
    sandbox_id TEXT NOT NULL DEFAULT '',
    domain TEXT NOT NULL DEFAULT '',
    envd_access_token TEXT NOT NULL DEFAULT '',
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orch_cloud_workspaces_user_updated
    ON orch_cloud_workspaces (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS orch_github_accounts (
    user_id TEXT PRIMARY KEY,
    github_id TEXT NOT NULL,
    login TEXT NOT NULL,
    name TEXT NOT NULL,
    avatar_url TEXT NOT NULL,
    email TEXT NOT NULL,
    token_ciphertext TEXT NOT NULL,
    updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS orch_oauth_states (
    state TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    expires_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS orch_cloud_sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    workspace_path TEXT NOT NULL,
    user_id TEXT NOT NULL,
    repo_url TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT '',
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    next_seq BIGINT NOT NULL DEFAULT 1,
    context_tokens BIGINT NOT NULL DEFAULT 0,
    input_tokens BIGINT NOT NULL DEFAULT 0,
    output_tokens BIGINT NOT NULL DEFAULT 0,
    cached_tokens BIGINT NOT NULL DEFAULT 0,
    reasoning_tokens BIGINT NOT NULL DEFAULT 0,
    run_status TEXT NOT NULL DEFAULT '',
    run_id TEXT NOT NULL DEFAULT '',
    run_heartbeat BIGINT NOT NULL DEFAULT 0,
    cancel_requested BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_orch_cloud_sessions_user_updated
    ON orch_cloud_sessions (user_id, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_orch_cloud_sessions_user_ws_updated
    ON orch_cloud_sessions (user_id, workspace_path, updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS orch_cloud_session_entries (
    session_id TEXT NOT NULL REFERENCES orch_cloud_sessions(id) ON DELETE CASCADE,
    seq BIGINT NOT NULL,
    record TEXT NOT NULL,
    PRIMARY KEY (session_id, seq)
);

CREATE TABLE IF NOT EXISTS budget (
    user_id TEXT PRIMARY KEY,
    cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    limit_usd DOUBLE PRECISION NOT NULL DEFAULT 20.0,
    period TEXT NOT NULL
);
"#;

#[derive(Clone)]
pub struct Database {
    pub pool: PgPool,
}

impl Database {
    pub async fn connect(database_url: &str) -> Self {
        let pool = PgPoolOptions::new()
            .max_connections(config::DB_MAX_CONNECTIONS)
            .acquire_timeout(Duration::from_secs(config::DB_ACQUIRE_TIMEOUT_SECS))
            .connect(database_url)
            .await
            .expect("failed to connect to PostgreSQL database");

        sqlx::raw_sql(SCHEMA_SQL)
            .execute(&pool)
            .await
            .expect("failed to initialize PostgreSQL schema");

        Self { pool }
    }
}

#[derive(Clone)]
pub struct R2Storage {
    s3: aws_sdk_s3::Client,
    bucket: Arc<str>,
}

impl R2Storage {
    pub fn new(config: &R2Config) -> Self {
        let credentials = Credentials::new(
            &config.access_key_id,
            &config.secret_access_key,
            None,
            None,
            "r2",
        );
        let s3_config = S3ConfigBuilder::new()
            .behavior_version(BehaviorVersion::latest())
            .region(Region::new("auto"))
            .endpoint_url(&config.endpoint)
            .credentials_provider(credentials)
            .force_path_style(true)
            .build();
        Self {
            s3: aws_sdk_s3::Client::from_conf(s3_config),
            bucket: Arc::from(config.bucket.as_str()),
        }
    }

    pub fn for_session(&self, session_id: impl Into<String>) -> SessionStorage {
        SessionStorage {
            s3: self.s3.clone(),
            bucket: self.bucket.clone(),
            session_id: Arc::from(session_id.into()),
        }
    }
}

#[derive(Clone)]
pub struct SessionStorage {
    s3: aws_sdk_s3::Client,
    bucket: Arc<str>,
    session_id: Arc<str>,
}

impl SessionStorage {
    fn object_name(&self, key: &str) -> String {
        format!("sessions/{}/{key}", self.session_id)
    }

    pub async fn read_bytes(&self, key: &str) -> AppResult<Option<Vec<u8>>> {
        let obj = self.object_name(key);
        match self
            .s3
            .get_object()
            .bucket(&*self.bucket)
            .key(&obj)
            .send()
            .await
        {
            Ok(output) => {
                let bytes = output
                    .body
                    .collect()
                    .await
                    .map_err(|e| AppError::Io(io::Error::other(format!("R2 body read failed: {e}"))))?;
                Ok(Some(bytes.into_bytes().to_vec()))
            }
            Err(err) if err.as_service_error().is_some_and(|e| e.is_no_such_key()) => Ok(None),
            Err(err) => Err(AppError::other(format!("R2 read {obj} failed: {err}"))),
        }
    }

    pub async fn write_bytes(&self, key: &str, bytes: &[u8]) -> AppResult<()> {
        let obj = self.object_name(key);
        self.s3
            .put_object()
            .bucket(&*self.bucket)
            .key(&obj)
            .content_type("application/octet-stream")
            .body(ByteStream::from(bytes.to_vec()))
            .send()
            .await
            .map_err(|e| AppError::Io(io::Error::other(format!("R2 upload {obj} failed: {e}"))))?;
        Ok(())
    }

    pub async fn read_json<T: DeserializeOwned>(&self, key: &str) -> AppResult<Option<T>> {
        let Some(bytes) = self.read_bytes(key).await? else {
            return Ok(None);
        };
        serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|e| AppError::other(format!("R2 JSON {key} invalid: {e}")))
    }

    pub async fn write_json<T: Serialize>(&self, key: &str, value: &T) -> AppResult<()> {
        let bytes = serde_json::to_vec(value)
            .map_err(|e| AppError::other(format!("R2 JSON serialize failed: {e}")))?;
        self.write_bytes(key, &bytes).await
    }

    pub async fn delete_prefix(&self) -> Result<(), String> {
        let prefix = format!("sessions/{}/", self.session_id);
        let mut token: Option<String> = None;
        loop {
            let resp = self
                .s3
                .list_objects_v2()
                .bucket(&*self.bucket)
                .prefix(&prefix)
                .set_continuation_token(token)
                .send()
                .await
                .map_err(|e| format!("R2 list {prefix} failed: {e}"))?;

            let objects: Vec<ObjectIdentifier> = resp
                .contents()
                .iter()
                .filter_map(|obj| obj.key())
                .filter_map(|k| ObjectIdentifier::builder().key(k).build().ok())
                .collect();

            if !objects.is_empty() {
                let delete = Delete::builder()
                    .set_objects(Some(objects))
                    .quiet(true)
                    .build()
                    .map_err(|e| format!("R2 delete build failed: {e}"))?;
                self.s3
                    .delete_objects()
                    .bucket(&*self.bucket)
                    .delete(delete)
                    .send()
                    .await
                    .map_err(|e| format!("R2 delete {prefix} failed: {e}"))?;
            }

            token = resp
                .next_continuation_token()
                .filter(|_| resp.is_truncated() == Some(true))
                .map(str::to_string);
            if token.is_none() {
                break;
            }
        }
        Ok(())
    }
}
