use std::path::{Path, PathBuf};

use bytes::Bytes;
use orch_engine::error::{AppError, AppResult};
use orch_engine::media;
use orch_engine::persistence::{AttachmentRef, BlobRef};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BlobMeta {
    name: String,
    mime_type: String,
    sha256: String,
    size_bytes: u64,
    #[serde(default)]
    width: Option<u32>,
    #[serde(default)]
    height: Option<u32>,
}

#[derive(Clone)]
pub struct LocalBlobStore {
    root: PathBuf,
}

impl LocalBlobStore {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    fn data_path(&self, blob_id: &str) -> AppResult<PathBuf> {
        validate_blob_id(blob_id)?;
        Ok(self.root.join(format!("{blob_id}.bin")))
    }

    fn meta_path(&self, blob_id: &str) -> AppResult<PathBuf> {
        validate_blob_id(blob_id)?;
        Ok(self.root.join(format!("{blob_id}.json")))
    }

    pub async fn put_blob(&self, name: &str, mime_type: &str, bytes: &[u8]) -> AppResult<BlobRef> {
        tokio::fs::create_dir_all(&self.root)
            .await
            .map_err(|e| AppError::other(format!("Failed to create blob dir: {e}")))?;
        let sha256 = hex::encode(Sha256::digest(bytes));
        let blob_id = uuid::Uuid::new_v4().to_string();
        let is_img = media::is_image_mime(mime_type) || media::is_image_ext(name);
        let (width, height) = if is_img {
            media::image_dimensions(bytes).map_or((None, None), |(w, h)| (Some(w), Some(h)))
        } else {
            (None, None)
        };
        let meta = BlobMeta {
            name: name.to_string(),
            mime_type: mime_type.to_string(),
            sha256: sha256.clone(),
            size_bytes: bytes.len() as u64,
            width,
            height,
        };
        tokio::fs::write(self.data_path(&blob_id)?, bytes)
            .await
            .map_err(|e| AppError::other(format!("Failed to write blob: {e}")))?;
        let meta_bytes = serde_json::to_vec(&meta)
            .map_err(|e| AppError::other(format!("Failed to serialize blob meta: {e}")))?;
        tokio::fs::write(self.meta_path(&blob_id)?, meta_bytes)
            .await
            .map_err(|e| AppError::other(format!("Failed to write blob meta: {e}")))?;
        Ok(BlobRef {
            blob_id,
            sha256,
            name: meta.name,
            mime_type: meta.mime_type,
            size_bytes: meta.size_bytes,
            width,
            height,
        })
    }

    pub async fn get_blob(&self, blob_id: &str) -> AppResult<(Bytes, String, String)> {
        let data_path = self.data_path(blob_id)?;
        let meta_path = self.meta_path(blob_id)?;
        let bytes = tokio::fs::read(&data_path)
            .await
            .map_err(|_| AppError::not_found(format!("Blob not found: {blob_id}")))?;
        let meta: BlobMeta = tokio::fs::read(&meta_path)
            .await
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .unwrap_or(BlobMeta {
                name: blob_id.to_string(),
                mime_type: "application/octet-stream".to_string(),
                sha256: String::new(),
                size_bytes: bytes.len() as u64,
                width: None,
                height: None,
            });
        Ok((Bytes::from(bytes), meta.mime_type, meta.name))
    }

    pub async fn resolve_attachments(
        &self,
        _workspace: &Path,
        refs: &[BlobRef],
    ) -> AppResult<Vec<AttachmentRef>> {
        let mut out = Vec::with_capacity(refs.len());
        for b in refs {
            let (bytes, mime, name) = self.get_blob(&b.blob_id).await?;
            let is_image = media::is_image_mime(&mime) || media::is_image_ext(&name);
            let (width, height) = match (b.width, b.height) {
                (Some(w), Some(h)) => (Some(w), Some(h)),
                _ if is_image => media::image_dimensions(&bytes)
                    .map_or((None, None), |(w, h)| (Some(w), Some(h))),
                _ => (None, None),
            };
            out.push(AttachmentRef {
                path: String::new(),
                name,
                is_image,
                blob_id: Some(b.blob_id.clone()),
                sha256: Some(b.sha256.clone()),
                mime_type: Some(mime),
                size_bytes: Some(bytes.len() as u64),
                width,
                height,
                raw_bytes: Some(bytes.to_vec()),
            });
        }
        Ok(out)
    }
}

fn validate_blob_id(blob_id: &str) -> AppResult<()> {
    if blob_id.is_empty()
        || blob_id.len() > 128
        || !blob_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(AppError::bad_request("Invalid blob id"));
    }
    Ok(())
}

