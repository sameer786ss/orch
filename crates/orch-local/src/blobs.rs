use std::path::{Path, PathBuf};

use bytes::Bytes;
use orch_core::error::{AppError, AppResult};
use orch_core::llm::AttachmentRef;
use orch_core::media;
use orch_core::util::safe_file_name;
use orch_core::wire::events::BlobRef;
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
        let data_path = self.data_path(&blob_id)?;
        let meta_path = self.meta_path(&blob_id)?;
        let meta_bytes = serde_json::to_vec(&meta)
            .map_err(|e| AppError::other(format!("Failed to serialize blob meta: {e}")))?;
        tokio::fs::write(&data_path, bytes)
            .await
            .map_err(|e| AppError::other(format!("Failed to write blob: {e}")))?;
        if let Err(e) = tokio::fs::write(&meta_path, meta_bytes).await {
            let _ = tokio::fs::remove_file(&data_path).await;
            return Err(AppError::other(format!("Failed to write blob meta: {e}")));
        }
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
        let fs_meta = tokio::fs::metadata(&data_path)
            .await
            .map_err(|_| AppError::not_found(format!("Blob not found: {blob_id}")))?;
        if fs_meta.len() > orch_core::config::MAX_ATTACHMENT_SOURCE_BYTES {
            return Err(AppError::payload_too_large(format!("Blob too large: {blob_id}")));
        }
        let bytes = tokio::fs::read(&data_path)
            .await
            .map_err(|_| AppError::not_found(format!("Blob not found: {blob_id}")))?;
        let raw_meta = tokio::fs::read(&meta_path)
            .await
            .map_err(|e| AppError::other(format!("Failed to read blob metadata {blob_id}: {e}")))?;
        let meta: BlobMeta = serde_json::from_slice(&raw_meta)
            .map_err(|e| AppError::other(format!("Corrupt blob metadata {blob_id}: {e}")))?;
        Ok((Bytes::from(bytes), meta.mime_type, meta.name))
    }

    pub async fn resolve_attachments(
        &self,
        workspace: &Path,
        refs: &[BlobRef],
    ) -> AppResult<Vec<AttachmentRef>> {
        if refs.is_empty() {
            return Ok(Vec::new());
        }
        let uploads_dir = workspace.join(".orch_uploads");
        tokio::fs::create_dir_all(&uploads_dir)
            .await
            .map_err(|e| AppError::other(format!("Failed to create uploads dir: {e}")))?;
        let mut out = Vec::with_capacity(refs.len());
        for b in refs {
            let (bytes, mime, name) = self.get_blob(&b.blob_id).await?;
            let safe_name = safe_file_name(&name);
            let short_id = &b.blob_id[..8.min(b.blob_id.len())];
            let file_name = format!("{short_id}_{safe_name}");
            let staged_full = uploads_dir.join(&file_name);
            tokio::fs::write(&staged_full, &bytes)
                .await
                .map_err(|e| AppError::other(format!("Failed to stage attachment {name}: {e}")))?;
            let rel_path = format!(".orch_uploads/{file_name}");
            let is_image = media::is_image_mime(&mime) || media::is_image_ext(&name);
            let (width, height) = match (b.width, b.height) {
                (Some(w), Some(h)) => (Some(w), Some(h)),
                _ if is_image => media::image_dimensions(&bytes)
                    .map_or((None, None), |(w, h)| (Some(w), Some(h))),
                _ => (None, None),
            };
            out.push(AttachmentRef {
                path: rel_path,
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
