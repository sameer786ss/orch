use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::body::Body;
use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config as MatcherConfig, Matcher, Utf32Str};
use crate::config::SKIP_DIRS;
use crate::error::{AppError, AppResult};
use crate::util::{display_relative, looks_binary};
use crate::wire::models::{CloudFileContent, CloudFileEntry};
use rig_tools::workspace::{Listing, Root, Stat, Workspace};

use crate::server::backend::BinaryStream;

const MAX_INDEX_FILES: usize = 25_000;
const MAX_TEXT_PREVIEW_BYTES: usize = 2 * 1024 * 1024;
const MAX_BINARY_PREVIEW_BYTES: usize = 30 * 1024 * 1024;

#[derive(Clone, Default)]
pub struct FileIndex {
    pub files: Vec<CloudFileEntry>,
    pub truncated: bool,
}

pub async fn build_file_index(ws: Arc<dyn Workspace>, base: PathBuf) -> AppResult<FileIndex> {
    rig_tools::blocking(move || {
        let root = ws.canonical(&base);
        let listed = ws
            .files(&root, None, Listing::Visible)
            .map_err(|e| rig::tool::ToolExecutionError::other(e.to_string()))?;
        let mut files = Vec::new();
        let mut truncated = false;
        let mut seen = HashSet::new();
        for path in listed.files {
            if path
                .components()
                .any(|c| c.as_os_str().to_str().is_some_and(|s| SKIP_DIRS.contains(&s)))
            {
                continue;
            }
            if files.len() >= MAX_INDEX_FILES {
                truncated = true;
                break;
            }
            let rel = display_relative(&root, &path);
            if seen.insert(rel.clone()) {
                let name = path
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| rel.clone());
                files.push(CloudFileEntry { path: rel, name });
            }
        }
        files.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(FileIndex { files, truncated })
    })
    .await
    .map_err(|e| AppError::other(e.to_string()))
}

pub fn search_file_index(index: &FileIndex, query: &str, limit: usize) -> Vec<CloudFileEntry> {
    let q = query.trim();
    if q.is_empty() {
        return index.files.iter().take(limit).cloned().collect();
    }
    let mut matcher = Matcher::new(MatcherConfig::DEFAULT.match_paths());
    let pattern = Pattern::parse(q, CaseMatching::Ignore, Normalization::Smart);
    let mut buf = Vec::new();
    let mut scored: Vec<(u32, &CloudFileEntry)> = index
        .files
        .iter()
        .filter_map(|entry| {
            let hay = Utf32Str::new(&entry.path, &mut buf);
            pattern.score(hay, &mut matcher).map(|s| (s, entry))
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.path.len().cmp(&b.1.path.len())));
    scored.into_iter().take(limit).map(|(_, e)| e.clone()).collect()
}

pub async fn read_text_preview(ws: Arc<dyn Workspace>, base: PathBuf, path: &str) -> AppResult<CloudFileContent> {
    let canonical_base = ws.canonical(&base);
    let root = Root {
        workspace: ws.clone(),
        base: Some(canonical_base.clone()),
        confine: true,
    };
    let resolved = root
        .place(path)
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    let rel = display_relative(&canonical_base, &resolved);
    let path_task = resolved;
    let rel_task = rel.clone();
    tokio::task::spawn_blocking(move || {
        match ws.stat(&path_task) {
            Ok(Stat::File { .. }) => {}
            Ok(Stat::Missing) => return Err(AppError::not_found(format!("Not found: {rel_task}"))),
            Ok(_) => return Err(AppError::bad_request(format!("{rel_task} is not a file"))),
            Err(e) => return Err(AppError::other(format!("Failed to stat {rel_task}: {e}"))),
        }
        let contents = ws
            .read(&path_task, MAX_TEXT_PREVIEW_BYTES as u64)
            .map_err(|e| AppError::other(format!("Failed to read {rel_task}: {e}")))?;
        if looks_binary(&contents.bytes) {
            return Err(AppError::bad_request(format!("{rel_task} is a binary file")));
        }
        let truncated = contents.size > contents.bytes.len() as u64;
        Ok(CloudFileContent {
            path: rel_task,
            content: String::from_utf8_lossy(&contents.bytes).into_owned(),
            truncated,
        })
    })
    .await
    .map_err(|e| AppError::other(format!("Read preview task failed: {e}")))?
}

pub async fn read_binary_preview(ws: Arc<dyn Workspace>, base: PathBuf, path: &str) -> AppResult<BinaryStream> {
    let canonical_base = ws.canonical(&base);
    let root = Root {
        workspace: ws.clone(),
        base: Some(canonical_base.clone()),
        confine: true,
    };
    let resolved = root
        .place(path)
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    let rel = display_relative(&canonical_base, &resolved);
    let path_task = resolved.clone();
    let (bytes, mime) = tokio::task::spawn_blocking(move || {
        match ws.stat(&path_task) {
            Ok(Stat::File { size, .. }) => {
                if size > MAX_BINARY_PREVIEW_BYTES as u64 {
                    return Err(AppError::bad_request(format!(
                        "{rel} exceeds {} MB preview limit",
                        MAX_BINARY_PREVIEW_BYTES / (1024 * 1024)
                    )));
                }
            }
            Ok(Stat::Missing) => return Err(AppError::not_found(format!("Not found: {rel}"))),
            Ok(_) => return Err(AppError::bad_request(format!("{rel} is not a file"))),
            Err(e) => return Err(AppError::other(format!("Failed to stat {rel}: {e}"))),
        }
        let contents = ws
            .read(&path_task, MAX_BINARY_PREVIEW_BYTES as u64)
            .map_err(|e| AppError::other(format!("Failed to read {rel}: {e}")))?;
        let mime = mime_guess::from_path(&path_task)
            .first_or_octet_stream()
            .essence_str()
            .to_string();
        Ok((contents.bytes, mime))
    })
    .await
    .map_err(|e| AppError::other(format!("Binary preview task failed: {e}")))??;

    let len = bytes.len() as u64;
    Ok(BinaryStream {
        body: Body::from(bytes),
        content_type: mime,
        content_length: Some(len),
        etag: None,
        cache_control: Some("private, max-age=30".to_string()),
    })
}

pub fn place_in_workspace(ws: &Arc<dyn Workspace>, base: &Path, sub: &str) -> AppResult<PathBuf> {
    let root = Root {
        workspace: ws.clone(),
        base: Some(ws.canonical(base)),
        confine: true,
    };
    root.place(sub).map_err(|e| AppError::bad_request(e.to_string()))
}
