use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use bytes::Bytes;
use rig::completion::ToolAnnotations;
use rig::tool::{Tool, ToolContext};
use rig_core::tool::Touches;
use rig_tools::workspace::{Root, Stat, Workspace};
use rig_tools::{Delete, Edit, Seen, Write};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use similar::{ChangeTag, TextDiff};

use crate::traits::BlobWriter;
use crate::util::{display_relative, looks_binary, safe_file_name};
use crate::wire::views::{
    DiffChangeKind, DiffHunk, DiffLine, DiffLineKind, FileDiffDocument, ToolDiffSummary,
};

pub const DIFF_BLOB_MIME: &str = "application/vnd.orch.diff+json";

const DIFF_CONTEXT_LINES: usize = 3;
const MAX_DIFF_SNAPSHOT_BYTES: u64 = 2 * 1024 * 1024;
const MAX_DIFF_RENDERED_LINES: usize = 2_500;
const MAX_DIFF_PAYLOAD_BYTES: usize = 512 * 1024;

#[derive(Default)]
pub struct DiffRecorder {
    queues: Mutex<HashMap<(String, String), VecDeque<Option<ToolDiffSummary>>>>,
}

impl DiffRecorder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn record(&self, tool_name: &str, requested_path: &str, summary: Option<ToolDiffSummary>) {
        let mut guard = self.queues.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .entry((tool_name.to_string(), requested_path.to_string()))
            .or_default()
            .push_back(summary);
    }

    pub fn take(&self, tool_name: &str, requested_path: &str) -> Option<ToolDiffSummary> {
        let mut guard = self.queues.lock().unwrap_or_else(|p| p.into_inner());
        let key = (tool_name.to_string(), requested_path.to_string());
        let entry = guard.get_mut(&key)?;
        let item = entry.pop_front();
        if entry.is_empty() {
            guard.remove(&key);
        }
        item.flatten()
    }
}

fn strip_line_ending(s: &str) -> String {
    s.strip_suffix("\r\n")
        .or_else(|| s.strip_suffix('\n'))
        .unwrap_or(s)
        .to_string()
}

pub fn compute_file_diff(
    path: String,
    before: Option<&str>,
    after: Option<&str>,
    change_kind: DiffChangeKind,
) -> Option<FileDiffDocument> {
    if before == after {
        return None;
    }
    let old_text = before.unwrap_or("");
    let new_text = after.unwrap_or("");
    if old_text == new_text {
        return None;
    }

    let diff = TextDiff::from_lines(old_text, new_text);
    let mut added_lines = 0u32;
    let mut removed_lines = 0u32;
    for change in diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Insert => added_lines = added_lines.saturating_add(1),
            ChangeTag::Delete => removed_lines = removed_lines.saturating_add(1),
            ChangeTag::Equal => {}
        }
    }
    if added_lines == 0 && removed_lines == 0 {
        return None;
    }

    let mut hunks = Vec::new();
    let mut rendered_lines = 0usize;
    let mut approx_bytes = path.len() + 128;
    let mut truncated = false;

    'groups: for group in diff.grouped_ops(DIFF_CONTEXT_LINES) {
        let (Some(first), Some(last)) = (group.first(), group.last()) else {
            continue;
        };
        let old_start_0 = first.old_range().start;
        let old_end_0 = last.old_range().end;
        let new_start_0 = first.new_range().start;
        let new_end_0 = last.new_range().end;

        let old_count = old_end_0.saturating_sub(old_start_0) as u32;
        let new_count = new_end_0.saturating_sub(new_start_0) as u32;
        let old_start = if old_count == 0 {
            old_start_0 as u32
        } else {
            (old_start_0 + 1) as u32
        };
        let new_start = if new_count == 0 {
            new_start_0 as u32
        } else {
            (new_start_0 + 1) as u32
        };
        let header = format!("@@ -{old_start},{old_count} +{new_start},{new_count} @@");

        let mut lines = Vec::new();
        for op in &group {
            for change in diff.iter_changes(op) {
                let text = strip_line_ending(change.value());
                let line_budget = text.len() + 48;
                if rendered_lines >= MAX_DIFF_RENDERED_LINES
                    || approx_bytes.saturating_add(line_budget) > MAX_DIFF_PAYLOAD_BYTES
                {
                    truncated = true;
                    if !lines.is_empty() {
                        hunks.push(DiffHunk {
                            header,
                            old_start,
                            old_lines: old_count,
                            new_start,
                            new_lines: new_count,
                            lines,
                        });
                    }
                    break 'groups;
                }
                let kind = match change.tag() {
                    ChangeTag::Equal => DiffLineKind::Context,
                    ChangeTag::Insert => DiffLineKind::Add,
                    ChangeTag::Delete => DiffLineKind::Remove,
                };
                lines.push(DiffLine {
                    kind,
                    old_line: change.old_index().map(|i| (i + 1) as u32),
                    new_line: change.new_index().map(|i| (i + 1) as u32),
                    text,
                });
                rendered_lines += 1;
                approx_bytes = approx_bytes.saturating_add(line_budget);
            }
        }
        if !lines.is_empty() {
            hunks.push(DiffHunk {
                header,
                old_start,
                old_lines: old_count,
                new_start,
                new_lines: new_count,
                lines,
            });
        }
    }

    Some(FileDiffDocument {
        path,
        change_kind,
        added_lines,
        removed_lines,
        truncated,
        hunks,
    })
}

enum FileSnapshot {
    Missing,
    Text(String),
    Skip,
}

async fn snapshot_text_file(
    workspace: Arc<dyn Workspace>,
    base: Option<PathBuf>,
    requested_path: &str,
) -> (String, FileSnapshot) {
    let root = Root {
        workspace: workspace.clone(),
        base: base.clone(),
        confine: true,
    };
    let resolved = match root.place(requested_path) {
        Ok(p) => p,
        Err(_) => return (requested_path.to_string(), FileSnapshot::Skip),
    };
    let display_path = match base.as_deref() {
        Some(b) => display_relative(&workspace.canonical(b), &resolved),
        None => resolved.to_string_lossy().replace('\\', "/"),
    };
    let path_task = resolved;
    let snapshot = rig_tools::blocking(move || match workspace.stat(&path_task) {
        Ok(Stat::Missing) => Ok(FileSnapshot::Missing),
        Ok(Stat::File { size, .. }) => {
            if size > MAX_DIFF_SNAPSHOT_BYTES {
                return Ok(FileSnapshot::Skip);
            }
            match workspace.read(&path_task, MAX_DIFF_SNAPSHOT_BYTES) {
                Ok(contents) => {
                    if contents.size > MAX_DIFF_SNAPSHOT_BYTES || looks_binary(&contents.bytes) {
                        Ok(FileSnapshot::Skip)
                    } else {
                        match std::str::from_utf8(&contents.bytes) {
                            Ok(text) => Ok(FileSnapshot::Text(text.to_string())),
                            Err(_) => Ok(FileSnapshot::Skip),
                        }
                    }
                }
                Err(_) => Ok(FileSnapshot::Skip),
            }
        }
        Ok(_) | Err(_) => Ok(FileSnapshot::Skip),
    })
    .await
    .unwrap_or(FileSnapshot::Skip);

    (display_path, snapshot)
}

async fn store_diff_document(
    blobs: &Arc<dyn BlobWriter>,
    doc: FileDiffDocument,
) -> Option<ToolDiffSummary> {
    let bytes = match serde_json::to_vec(&doc) {
        Ok(b) => b,
        Err(error) => {
            tracing::warn!(%error, path = %doc.path, "failed to serialize tool diff document");
            return None;
        }
    };
    let name = format!("{}.diff.json", safe_file_name(&doc.path));
    match blobs
        .store_blob(Some(&name), Some(DIFF_BLOB_MIME), Bytes::from(bytes))
        .await
    {
        Ok(blob_ref) => Some(ToolDiffSummary {
            blob_id: blob_ref.blob_id,
            path: doc.path,
            change_kind: doc.change_kind,
            added_lines: doc.added_lines,
            removed_lines: doc.removed_lines,
            hunk_count: doc.hunks.len() as u32,
            truncated: doc.truncated,
        }),
        Err(error) => {
            tracing::warn!(%error, path = %doc.path, "failed to store tool diff blob");
            None
        }
    }
}

pub struct TrackedArgs<T> {
    pub path: Option<String>,
    pub inner: T,
}

impl<'de, T: DeserializeOwned> Deserialize<'de> for TrackedArgs<T> {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let val = serde_json::Value::deserialize(deserializer)?;
        let path = val
            .get("path")
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let inner = serde_json::from_value(val).map_err(serde::de::Error::custom)?;
        Ok(Self { path, inner })
    }
}

pub struct TrackedWrite {
    pub workspace: Arc<dyn Workspace>,
    pub base: Option<PathBuf>,
    pub seen: Seen,
    pub blobs: Arc<dyn BlobWriter>,
    pub recorder: Arc<DiffRecorder>,
}

impl TrackedWrite {
    fn inner(&self) -> Write {
        Write {
            root: Root {
                workspace: self.workspace.clone(),
                base: self.base.clone(),
                confine: true,
            },
            seen: self.seen.clone(),
        }
    }
}

impl Tool for TrackedWrite {
    const NAME: &'static str = Write::NAME;
    type Args = TrackedArgs<<Write as Tool>::Args>;
    type Output = <Write as Tool>::Output;
    type Error = <Write as Tool>::Error;

    fn description(&self) -> String {
        self.inner().description()
    }

    fn parameters(&self) -> serde_json::Value {
        self.inner().parameters()
    }

    fn annotations(&self) -> ToolAnnotations {
        self.inner().annotations()
    }

    fn footprint(&self, args: &Self::Args) -> Touches {
        self.inner().footprint(&args.inner)
    }

    async fn call(
        &self,
        context: &mut ToolContext,
        args: Self::Args,
    ) -> Result<Self::Output, Self::Error> {
        let pre = match args.path.as_deref() {
            Some(p) => Some(snapshot_text_file(self.workspace.clone(), self.base.clone(), p).await),
            None => None,
        };
        let output = self.inner().call(context, args.inner).await?;
        if let Some(raw_path) = args.path.as_deref() {
            let (display_path, post) =
                snapshot_text_file(self.workspace.clone(), self.base.clone(), raw_path).await;
            let pre_snap = pre.map(|(_, s)| s).unwrap_or(FileSnapshot::Skip);
            let doc = match (pre_snap, post) {
                (FileSnapshot::Missing, FileSnapshot::Text(after)) => {
                    compute_file_diff(display_path, None, Some(&after), DiffChangeKind::Created)
                }
                (FileSnapshot::Text(before), FileSnapshot::Text(after)) => compute_file_diff(
                    display_path,
                    Some(&before),
                    Some(&after),
                    DiffChangeKind::Modified,
                ),
                _ => None,
            };
            let summary = match doc {
                Some(d) => store_diff_document(&self.blobs, d).await,
                None => None,
            };
            self.recorder.record(Self::NAME, raw_path, summary);
        }
        Ok(output)
    }
}

pub struct TrackedEdit {
    pub workspace: Arc<dyn Workspace>,
    pub base: Option<PathBuf>,
    pub seen: Seen,
    pub blobs: Arc<dyn BlobWriter>,
    pub recorder: Arc<DiffRecorder>,
}

impl TrackedEdit {
    fn inner(&self) -> Edit {
        Edit {
            root: Root {
                workspace: self.workspace.clone(),
                base: self.base.clone(),
                confine: true,
            },
            seen: self.seen.clone(),
        }
    }
}

impl Tool for TrackedEdit {
    const NAME: &'static str = Edit::NAME;
    type Args = TrackedArgs<<Edit as Tool>::Args>;
    type Output = <Edit as Tool>::Output;
    type Error = <Edit as Tool>::Error;

    fn description(&self) -> String {
        self.inner().description()
    }

    fn parameters(&self) -> serde_json::Value {
        self.inner().parameters()
    }

    fn annotations(&self) -> ToolAnnotations {
        self.inner().annotations()
    }

    fn footprint(&self, args: &Self::Args) -> Touches {
        self.inner().footprint(&args.inner)
    }

    async fn call(
        &self,
        context: &mut ToolContext,
        args: Self::Args,
    ) -> Result<Self::Output, Self::Error> {
        let pre = match args.path.as_deref() {
            Some(p) => Some(snapshot_text_file(self.workspace.clone(), self.base.clone(), p).await),
            None => None,
        };
        let output = self.inner().call(context, args.inner).await?;
        if let Some(raw_path) = args.path.as_deref() {
            let (display_path, post) =
                snapshot_text_file(self.workspace.clone(), self.base.clone(), raw_path).await;
            let pre_snap = pre.map(|(_, s)| s).unwrap_or(FileSnapshot::Skip);
            let doc = match (pre_snap, post) {
                (FileSnapshot::Text(before), FileSnapshot::Text(after)) => compute_file_diff(
                    display_path,
                    Some(&before),
                    Some(&after),
                    DiffChangeKind::Modified,
                ),
                (FileSnapshot::Missing, FileSnapshot::Text(after)) => {
                    compute_file_diff(display_path, None, Some(&after), DiffChangeKind::Created)
                }
                _ => None,
            };
            let summary = match doc {
                Some(d) => store_diff_document(&self.blobs, d).await,
                None => None,
            };
            self.recorder.record(Self::NAME, raw_path, summary);
        }
        Ok(output)
    }
}

pub struct TrackedDelete {
    pub workspace: Arc<dyn Workspace>,
    pub base: Option<PathBuf>,
    pub blobs: Arc<dyn BlobWriter>,
    pub recorder: Arc<DiffRecorder>,
}

impl TrackedDelete {
    fn inner(&self) -> Delete {
        Delete {
            root: Root {
                workspace: self.workspace.clone(),
                base: self.base.clone(),
                confine: true,
            },
        }
    }
}

impl Tool for TrackedDelete {
    const NAME: &'static str = Delete::NAME;
    type Args = TrackedArgs<<Delete as Tool>::Args>;
    type Output = <Delete as Tool>::Output;
    type Error = <Delete as Tool>::Error;

    fn description(&self) -> String {
        self.inner().description()
    }

    fn parameters(&self) -> serde_json::Value {
        self.inner().parameters()
    }

    fn annotations(&self) -> ToolAnnotations {
        self.inner().annotations()
    }

    fn footprint(&self, args: &Self::Args) -> Touches {
        self.inner().footprint(&args.inner)
    }

    async fn call(
        &self,
        context: &mut ToolContext,
        args: Self::Args,
    ) -> Result<Self::Output, Self::Error> {
        let pre = match args.path.as_deref() {
            Some(p) => Some(snapshot_text_file(self.workspace.clone(), self.base.clone(), p).await),
            None => None,
        };
        let output = self.inner().call(context, args.inner).await?;
        if let Some(raw_path) = args.path.as_deref() {
            let doc = match pre {
                Some((display_path, FileSnapshot::Text(before))) => {
                    compute_file_diff(display_path, Some(&before), None, DiffChangeKind::Deleted)
                }
                _ => None,
            };
            let summary = match doc {
                Some(d) => store_diff_document(&self.blobs, d).await,
                None => None,
            };
            self.recorder.record(Self::NAME, raw_path, summary);
        }
        Ok(output)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_modified_diff_with_exact_line_numbers() {
        let before = "line1\nline2\nline3\nline4\n";
        let after = "line1\nline2_changed\nline3\nline4\nline5\n";
        let doc = compute_file_diff(
            "src/app.rs".to_string(),
            Some(before),
            Some(after),
            DiffChangeKind::Modified,
        )
        .expect("diff should exist");

        assert_eq!(doc.change_kind, DiffChangeKind::Modified);
        assert_eq!(doc.added_lines, 2);
        assert_eq!(doc.removed_lines, 1);
        assert!(!doc.truncated);
        assert_eq!(doc.hunks.len(), 1);
        assert_eq!(doc.hunks[0].old_start, 1);
        assert_eq!(doc.hunks[0].new_start, 1);
    }

    #[test]
    fn returns_none_for_identical_content() {
        let content = "same\ncontent\n";
        assert!(
            compute_file_diff(
                "src/same.rs".to_string(),
                Some(content),
                Some(content),
                DiffChangeKind::Modified,
            )
            .is_none()
        );
    }

    #[test]
    fn computes_created_and_deleted_diffs() {
        let created = compute_file_diff(
            "new.txt".to_string(),
            None,
            Some("a\nb\n"),
            DiffChangeKind::Created,
        )
        .expect("created diff");
        assert_eq!(created.added_lines, 2);
        assert_eq!(created.removed_lines, 0);

        let deleted = compute_file_diff(
            "old.txt".to_string(),
            Some("x\ny\nz\n"),
            None,
            DiffChangeKind::Deleted,
        )
        .expect("deleted diff");
        assert_eq!(deleted.added_lines, 0);
        assert_eq!(deleted.removed_lines, 3);
    }
}
