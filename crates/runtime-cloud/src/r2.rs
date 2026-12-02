use std::io;
use std::sync::Arc;
use std::time::Duration;

use aws_sdk_s3::config::{BehaviorVersion, Builder as S3ConfigBuilder, Credentials, Region};
use aws_sdk_s3::primitives::ByteStream;
use aws_sdk_s3::types::{Delete, ObjectIdentifier};
use bytes::Bytes;
use moka::future::Cache;
use orch_engine::error::{AppError, AppResult};
use orch_engine::persistence::SessionSnapshot;
use serde::de::DeserializeOwned;
use serde::Serialize;
use tokio_util::sync::CancellationToken;

use crate::config::{self, R2Config};
use crate::db::Database;

const CHECKPOINT_CACHE_CAPACITY: u64 = 256;
const CHECKPOINT_CACHE_IDLE_SECS: u64 = 1800;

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
    checkpoint_cache: Cache<String, Arc<SessionSnapshot>>,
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
            checkpoint_cache: Cache::builder()
                .max_capacity(CHECKPOINT_CACHE_CAPACITY)
                .time_to_idle(Duration::from_secs(CHECKPOINT_CACHE_IDLE_SECS))
                .build(),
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

    pub async fn read_checkpoint(&self, rev: u64) -> AppResult<Option<SessionSnapshot>> {
        let rel = format!("checkpoints/{rev}.json");
        let full_key = self.object_name(&rel);
        if let Some(cached) = self.storage.checkpoint_cache.get(&full_key).await {
            return Ok(Some((*cached).clone()));
        }
        let Some(mut snap) = self.read_json::<SessionSnapshot>(&rel).await? else {
            return Ok(None);
        };
        snap.rev = rev;
        self.storage
            .checkpoint_cache
            .insert(full_key, Arc::new(snap.clone()))
            .await;
        Ok(Some(snap))
    }

    pub async fn write_checkpoint(&self, rev: u64, snap: SessionSnapshot) -> AppResult<()> {
        let rel = format!("checkpoints/{rev}.json");
        let full_key = self.object_name(&rel);
        self.write_json(&rel, &snap).await?;
        self.storage
            .checkpoint_cache
            .insert(full_key, Arc::new(snap))
            .await;
        Ok(())
    }
}
