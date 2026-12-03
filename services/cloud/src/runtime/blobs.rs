use aws_sdk_s3::primitives::ByteStream;
use bytes::Bytes;
use futures::stream::{self, StreamExt, TryStreamExt};
use orch_core::config as hconfig;
use orch_core::error::{AppError, AppResult};
use orch_core::media;
use orch_core::util::{now_ms, safe_file_name};
use orch_core::wire::events::BlobRef;
use sha2::{Digest, Sha256};

use crate::runtime::db::Database;
use crate::runtime::r2::R2Storage;

#[derive(Debug, Clone, sqlx::FromRow)]
struct BlobRecord {
    blob_id: String,
    sha256: String,
    mime_type: String,
    size_bytes: i64,
    name: String,
    width: Option<i32>,
    height: Option<i32>,
    r2_key: String,
}

impl BlobRecord {
    fn into_ref(self) -> BlobRef {
        BlobRef {
            blob_id: self.blob_id,
            sha256: self.sha256,
            mime_type: self.mime_type,
            size_bytes: self.size_bytes.max(0) as u64,
            name: self.name,
            width: self.width.and_then(|v| u32::try_from(v).ok()),
            height: self.height.and_then(|v| u32::try_from(v).ok()),
        }
    }
}

pub fn is_safe_blob_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
}

pub struct DownloadedBlobStream {
    pub stream: ByteStream,
    pub mime_type: String,
    pub sha256: String,
}

#[derive(Clone)]
pub struct CloudBlobStore {
    db: Database,
    storage: R2Storage,
}

impl CloudBlobStore {
    pub fn new(db: Database, storage: R2Storage) -> Self {
        Self { db, storage }
    }

    pub async fn upload_blob(
        &self,
        user_id: &str,
        raw_name: Option<&str>,
        mime_type: Option<&str>,
        width: Option<u32>,
        height: Option<u32>,
        bytes: Bytes,
    ) -> AppResult<BlobRef> {
        let max_bytes = hconfig::MAX_ATTACHMENT_SOURCE_BYTES as usize;
        if bytes.len() > max_bytes {
            return Err(AppError::payload_too_large(format!(
                "Blob exceeds the {} MB limit",
                max_bytes / (1024 * 1024)
            )));
        }
        if bytes.is_empty() {
            return Err(AppError::bad_request("Empty blob payload"));
        }

        let name = safe_file_name(
            raw_name
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("attachment.bin"),
        );
        let mime_type = mime_type
            .map(|s| s.split(';').next().unwrap_or(s).trim())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                mime_guess::from_path(&name)
                    .first_or_octet_stream()
                    .essence_str()
                    .to_string()
            });

        let size_bytes = bytes.len() as u64;
        let sha256 = hex::encode(Sha256::digest(&bytes));
        let (width, height) = match (width, height) {
            (Some(w), Some(h)) => (Some(w), Some(h)),
            _ if media::is_image_mime(&mime_type) || media::is_image_ext(&name) => {
                media::image_dimensions(&bytes).map_or((width, height), |(w, h)| (Some(w), Some(h)))
            }
            _ => (width, height),
        };

        if let Some(mut existing) = sqlx::query_as::<_, BlobRecord>(
            r#"
            SELECT blob_id, sha256, mime_type, size_bytes, name, width, height, r2_key
            FROM blobs
            WHERE user_id = $1 AND sha256 = $2
            ORDER BY created_at DESC
            LIMIT 1
            "#,
        )
        .bind(user_id)
        .bind(&sha256)
        .fetch_optional(&self.db.pool)
        .await
        .map_err(|e| AppError::other(format!("blob lookup failed: {e}")))?
        {
            existing.name = name;
            let mut r = existing.into_ref();
            r.width = r.width.or(width);
            r.height = r.height.or(height);
            return Ok(r);
        }

        let blob_id = uuid::Uuid::new_v4().simple().to_string();
        let r2_key = format!("blobs/{user_id}/{sha256}");
        self.storage.put_object_bytes(&r2_key, bytes, &mime_type).await?;

        let width_i32 = width.and_then(|v| i32::try_from(v).ok());
        let height_i32 = height.and_then(|v| i32::try_from(v).ok());

        if let Err(err) = sqlx::query(
            r#"
            INSERT INTO blobs (
                blob_id, user_id, sha256, mime_type, size_bytes, name, width, height, r2_key, created_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            "#,
        )
        .bind(&blob_id)
        .bind(user_id)
        .bind(&sha256)
        .bind(&mime_type)
        .bind(size_bytes as i64)
        .bind(&name)
        .bind(width_i32)
        .bind(height_i32)
        .bind(&r2_key)
        .bind(now_ms())
        .execute(&self.db.pool)
        .await
        {
            let still_referenced: Option<i32> = sqlx::query_scalar(
                "SELECT 1 FROM blobs WHERE user_id = $1 AND sha256 = $2 LIMIT 1",
            )
            .bind(user_id)
            .bind(&sha256)
            .fetch_optional(&self.db.pool)
            .await
            .ok()
            .flatten();
            if still_referenced.is_none()
                && let Ok(mut tx) = self.db.pool.begin().await
                && Database::enqueue_pending_deletions_tx(&mut tx, &[r2_key]).await.is_ok()
            {
                let _ = tx.commit().await;
            }
            return Err(AppError::other(format!("blob metadata insert failed: {err}")));
        }

        Ok(BlobRef {
            blob_id,
            sha256,
            mime_type,
            size_bytes,
            name,
            width,
            height,
        })
    }

    pub async fn download_blob_stream(
        &self,
        user_id: &str,
        blob_id: &str,
    ) -> AppResult<DownloadedBlobStream> {
        if !is_safe_blob_id(blob_id) {
            return Err(AppError::bad_request("Invalid blob ID"));
        }

        let record = sqlx::query_as::<_, BlobRecord>(
            r#"
            SELECT blob_id, sha256, mime_type, size_bytes, name, width, height, r2_key
            FROM blobs
            WHERE blob_id = $1 AND user_id = $2
            "#,
        )
        .bind(blob_id)
        .bind(user_id)
        .fetch_optional(&self.db.pool)
        .await
        .map_err(|e| AppError::other(format!("blob metadata lookup failed: {e}")))?
        .ok_or_else(|| AppError::not_found("Blob not found"))?;

        let (stream, r2_ct) = self
            .storage
            .get_object_stream(&record.r2_key)
            .await?
            .ok_or_else(|| AppError::not_found("Blob content not found"))?;

        let mime_type = if !record.mime_type.is_empty() {
            record.mime_type
        } else {
            r2_ct.unwrap_or_else(|| "application/octet-stream".to_string())
        };

        Ok(DownloadedBlobStream {
            stream,
            mime_type,
            sha256: record.sha256,
        })
    }

    pub async fn load_user_blobs(
        &self,
        user_id: &str,
        refs: &[BlobRef],
    ) -> AppResult<Vec<(BlobRef, Bytes)>> {
        if refs.is_empty() {
            return Ok(Vec::new());
        }
        let total_declared = refs
            .iter()
            .try_fold(0u64, |acc, r| acc.checked_add(r.size_bytes))
            .ok_or_else(|| AppError::payload_too_large("Attachments exceed size limits"))?;
        if total_declared > hconfig::CLOUD_MAX_ATTACHMENT_TOTAL_BYTES as u64 {
            return Err(AppError::payload_too_large(format!(
                "Attachments exceed the {} MB limit",
                hconfig::CLOUD_MAX_ATTACHMENT_TOTAL_BYTES / (1024 * 1024)
            )));
        }

        let mut verified = Vec::with_capacity(refs.len());
        let mut total_actual = 0u64;
        for r in refs {
            if !is_safe_blob_id(&r.blob_id) {
                return Err(AppError::bad_request("Invalid attachment blobId"));
            }
            let rec = sqlx::query_as::<_, BlobRecord>(
                r#"
                SELECT blob_id, sha256, mime_type, size_bytes, name, width, height, r2_key
                FROM blobs
                WHERE blob_id = $1 AND user_id = $2
                "#,
            )
            .bind(&r.blob_id)
            .bind(user_id)
            .fetch_optional(&self.db.pool)
            .await
            .map_err(|e| AppError::other(format!("blob verification failed: {e}")))?
            .ok_or_else(|| AppError::not_found(format!("Attachment blob {} not found", r.blob_id)))?;

            total_actual = total_actual.saturating_add(rec.size_bytes.max(0) as u64);
            if total_actual > hconfig::CLOUD_MAX_ATTACHMENT_TOTAL_BYTES as u64 {
                return Err(AppError::payload_too_large(format!(
                    "Attachments exceed the {} MB limit",
                    hconfig::CLOUD_MAX_ATTACHMENT_TOTAL_BYTES / (1024 * 1024)
                )));
            }
            let mut blob_ref = rec.clone().into_ref();
            if !r.name.trim().is_empty() {
                blob_ref.name = safe_file_name(&r.name);
            }
            verified.push((blob_ref, rec.r2_key));
        }

        let storage = self.storage.clone();
        stream::iter(verified)
            .map(|(blob_ref, r2_key)| {
                let storage = storage.clone();
                async move {
                    let bytes = storage
                        .get_object_bytes(&r2_key)
                        .await?
                        .ok_or_else(|| {
                            AppError::not_found(format!(
                                "Attachment blob {} content missing",
                                blob_ref.blob_id
                            ))
                        })?;
                    Ok::<_, AppError>((blob_ref, bytes))
                }
            })
            .buffered(8)
            .try_collect()
            .await
    }
}
