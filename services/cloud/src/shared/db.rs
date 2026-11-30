use std::io;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use aws_sdk_s3::config::{BehaviorVersion, Builder as S3ConfigBuilder, Credentials, Region};
use aws_sdk_s3::primitives::ByteStream;
use aws_sdk_s3::types::{Delete, ObjectIdentifier};
use bytes::Bytes;
use orchharness::error::{AppError, AppResult};
use serde::de::DeserializeOwned;
use serde::Serialize;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{PgPool, Postgres, Transaction};
use tokio_util::sync::CancellationToken;

use crate::shared::config::{self, R2Config};
use crate::shared::util::now_ms;

#[derive(Clone)]
pub struct Database {
    pub pool: PgPool,
}

impl Database {
    pub async fn connect(database_url: &str) -> Self {
        let mut connect_opts = PgConnectOptions::from_str(database_url)
            .expect("DATABASE_URL must be a valid PostgreSQL connection string");
        let is_pooler = connect_opts.get_host().contains("-pooler");
        if is_pooler {
            connect_opts = connect_opts.statement_cache_capacity(0);
        }

        let pool = PgPoolOptions::new()
            .max_connections(config::DB_MAX_CONNECTIONS)
            .acquire_timeout(Duration::from_secs(config::DB_ACQUIRE_TIMEOUT_SECS))
            .idle_timeout(Some(Duration::from_secs(300)))
            .max_lifetime(Some(Duration::from_secs(1800)))
            .test_before_acquire(true)
            .connect_with(connect_opts)
            .await
            .expect("failed to connect to PostgreSQL database");

        let mut migrator = sqlx::migrate!("./migrations");
        if is_pooler {
            // PgBouncer transaction pooling (-pooler) breaks PostgreSQL advisory locks;
            // orch-cloud-harness runs on a single VM so disabling migration locks is safe.
            migrator.set_locking(false);
        }
        migrator
            .run(&pool)
            .await
            .expect("failed to run PostgreSQL migrations");

        Self { pool }
    }

    pub async fn health_check(&self) -> Result<(), String> {
        sqlx::query_scalar::<_, i32>("SELECT 1")
            .fetch_one(&self.pool)
            .await
            .map(|_| ())
            .map_err(|e| format!("database health check failed: {e}"))
    }

    /// Single-VM startup crash recovery: clear any run leases left in `running` state
    /// from an abrupt termination before this process booted.
    pub async fn reset_stale_runs(&self) {
        match sqlx::query(
            r#"
            UPDATE orch_cloud_sessions
            SET run_status = 'idle',
                run_id = '',
                cancel_requested = FALSE
            WHERE run_status = 'running'
            "#,
        )
        .execute(&self.pool)
        .await
        {
            Ok(result) if result.rows_affected() > 0 => {
                tracing::info!(
                    cleared = result.rows_affected(),
                    "cleared stale session run leases on startup"
                );
            }
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(%error, "failed to clear stale session run leases on startup");
            }
        }
    }

    pub async fn enqueue_pending_deletion_tx(
        tx: &mut Transaction<'_, Postgres>,
        prefix: &str,
    ) -> Result<(), String> {
        let now = now_ms();
        sqlx::query(
            r#"
            INSERT INTO orch_pending_deletions (prefix, attempts, next_retry_at, created_at)
            VALUES ($1, 0, $2, $2)
            "#,
        )
        .bind(prefix)
        .bind(now)
        .execute(&mut **tx)
        .await
        .map_err(|e| format!("enqueue pending deletion failed: {e}"))?;
        Ok(())
    }

    pub async fn enqueue_pending_deletions_tx(
        tx: &mut Transaction<'_, Postgres>,
        prefixes: &[String],
    ) -> Result<(), String> {
        if prefixes.is_empty() {
            return Ok(());
        }
        let now = now_ms();
        sqlx::query(
            r#"
            INSERT INTO orch_pending_deletions (prefix, attempts, next_retry_at, created_at)
            SELECT elem, 0, $2, $2
            FROM UNNEST($1::TEXT[]) AS elem
            "#,
        )
        .bind(prefixes)
        .bind(now)
        .execute(&mut **tx)
        .await
        .map_err(|e| format!("enqueue pending deletions failed: {e}"))?;
        Ok(())
    }

    pub async fn fetch_due_deletions(&self, limit: i64) -> Result<Vec<(i64, String, i32)>, String> {
        sqlx::query_as(
            r#"
            SELECT id, prefix, attempts
            FROM orch_pending_deletions
            WHERE next_retry_at <= $1
            ORDER BY next_retry_at ASC, id ASC
            LIMIT $2
            "#,
        )
        .bind(now_ms())
        .bind(limit)
        .fetch_all(&self.pool)
        .await
        .map_err(|e| format!("fetch due deletions failed: {e}"))
    }

    pub async fn complete_pending_deletion(&self, id: i64) -> Result<(), String> {
        sqlx::query("DELETE FROM orch_pending_deletions WHERE id = $1")
            .bind(id)
            .execute(&self.pool)
            .await
            .map_err(|e| format!("complete pending deletion failed: {e}"))?;
        Ok(())
    }

    pub async fn reschedule_pending_deletion(&self, id: i64, next_attempts: i32) -> Result<(), String> {
        let backoff_secs = (30i64 << next_attempts.min(8)).min(3600);
        let next_retry = now_ms().saturating_add(backoff_secs * 1000);
        sqlx::query(
            r#"
            UPDATE orch_pending_deletions
            SET attempts = $2,
                next_retry_at = $3
            WHERE id = $1
            "#,
        )
        .bind(id)
        .bind(next_attempts)
        .bind(next_retry)
        .execute(&self.pool)
        .await
        .map_err(|e| format!("reschedule pending deletion failed: {e}"))?;
        Ok(())
    }
}

pub fn spawn_deletion_sweeper(
    db: Database,
    storage: R2Storage,
    shutdown: CancellationToken,
) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(
            config::DELETION_SWEEP_INTERVAL_SECS,
        ));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                _ = shutdown.cancelled() => return,
                _ = ticker.tick() => {
                    let due = match db.fetch_due_deletions(32).await {
                        Ok(rows) => rows,
                        Err(error) => {
                            tracing::warn!(%error, "pending deletion sweep query failed");
                            continue;
                        }
                    };
                    for (id, prefix, attempts) in due {
                        if shutdown.is_cancelled() {
                            return;
                        }
                        match storage.delete_prefix_checked(&prefix).await {
                            Ok(()) => {
                                if let Err(error) = db.complete_pending_deletion(id).await {
                                    tracing::warn!(id, %prefix, %error, "failed to clear completed R2 deletion");
                                }
                            }
                            Err(error) => {
                                tracing::warn!(id, %prefix, attempts, %error, "R2 prefix deletion failed; scheduling retry");
                                let _ = db.reschedule_pending_deletion(id, attempts + 1).await;
                            }
                        }
                    }
                }
            }
        }
    });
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
            storage: self.clone(),
            session_id: Arc::from(session_id.into()),
        }
    }

    pub async fn put_object_bytes(
        &self,
        key: &str,
        bytes: Bytes,
        content_type: &str,
    ) -> AppResult<()> {
        self.s3
            .put_object()
            .bucket(&*self.bucket)
            .key(key)
            .content_type(content_type)
            .body(ByteStream::from(bytes))
            .send()
            .await
            .map_err(|e| AppError::Io(io::Error::other(format!("R2 upload {key} failed: {e}"))))?;
        Ok(())
    }

    pub async fn get_object_bytes(&self, key: &str) -> AppResult<Option<Bytes>> {
        match self
            .s3
            .get_object()
            .bucket(&*self.bucket)
            .key(key)
            .send()
            .await
        {
            Ok(output) => {
                let collected = output.body.collect().await.map_err(|e| {
                    AppError::Io(io::Error::other(format!("R2 body read failed: {e}")))
                })?;
                Ok(Some(collected.into_bytes()))
            }
            Err(err) if err.as_service_error().is_some_and(|e| e.is_no_such_key()) => Ok(None),
            Err(err) => Err(AppError::other(format!("R2 read {key} failed: {err}"))),
        }
    }

    pub async fn get_object_stream(
        &self,
        key: &str,
    ) -> AppResult<Option<(ByteStream, Option<String>)>> {
        match self
            .s3
            .get_object()
            .bucket(&*self.bucket)
            .key(key)
            .send()
            .await
        {
            Ok(output) => {
                let content_type = output.content_type().map(str::to_string);
                Ok(Some((output.body, content_type)))
            }
            Err(err) if err.as_service_error().is_some_and(|e| e.is_no_such_key()) => Ok(None),
            Err(err) => Err(AppError::other(format!("R2 stream {key} failed: {err}"))),
        }
    }

    pub async fn delete_prefix_checked(&self, prefix: &str) -> Result<(), String> {
        let mut token: Option<String> = None;
        loop {
            let resp = self
                .s3
                .list_objects_v2()
                .bucket(&*self.bucket)
                .prefix(prefix)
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
                    .quiet(false)
                    .build()
                    .map_err(|e| format!("R2 delete build failed: {e}"))?;
                let del_resp = self
                    .s3
                    .delete_objects()
                    .bucket(&*self.bucket)
                    .delete(delete)
                    .send()
                    .await
                    .map_err(|e| format!("R2 delete {prefix} failed: {e}"))?;
                if !del_resp.errors().is_empty() {
                    let first = &del_resp.errors()[0];
                    return Err(format!(
                        "R2 delete {prefix} reported {} errors (first key={:?} code={:?})",
                        del_resp.errors().len(),
                        first.key(),
                        first.code(),
                    ));
                }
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

#[derive(Clone)]
pub struct SessionStorage {
    storage: R2Storage,
    session_id: Arc<str>,
}

impl SessionStorage {
    fn object_name(&self, key: &str) -> String {
        format!("sessions/{}/{key}", self.session_id)
    }

    pub fn prefix_for_session(session_id: &str) -> String {
        format!("sessions/{session_id}/")
    }

    pub async fn read_bytes(&self, key: &str) -> AppResult<Option<Bytes>> {
        self.storage.get_object_bytes(&self.object_name(key)).await
    }

    pub async fn write_bytes(&self, key: &str, bytes: Bytes, content_type: &str) -> AppResult<()> {
        self.storage
            .put_object_bytes(&self.object_name(key), bytes, content_type)
            .await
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
        self.write_bytes(key, Bytes::from(bytes), "application/json")
            .await
    }
}
