use std::path::Path;
use std::sync::Arc;

use async_trait::async_trait;
use bytes::Bytes;
use orch_protocol::events::{BlobRef, SessionRecord};
use path_clean::PathClean;
use serde::{Deserialize, Serialize};

use crate::command::{CommandResult, CommandTaskStatus};
use crate::config;
use crate::connector_tools::client::ComposioTransport;
use crate::error::{AppError, AppResult};
use crate::llm::client::ChatClient;
use crate::persistence::{CommitAck, CompactionCommit, SessionRecordPage, SessionSnapshot, StepCommit};

#[derive(Debug, Clone, Default)]
pub struct PathStat {
    pub exists: bool,
    pub is_file: bool,
    pub is_dir: bool,
    pub size: u64,
    pub mtime_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadRangeResult {
    pub start_line: usize,
    pub end_line: usize,
    pub total_lines: Option<usize>,
    pub content: String,
    pub has_more: bool,
    pub line_truncated: bool,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum SearchTopic {
    #[default]
    General,
    News,
    Finance,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum SearchDepth {
    #[default]
    Basic,
    Advanced,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TavilyRequest {
    pub query: String,
    #[serde(rename = "maxResults", skip_serializing_if = "Option::is_none")]
    pub max_results: Option<u32>,
    #[serde(rename = "searchDepth", skip_serializing_if = "Option::is_none")]
    pub search_depth: Option<SearchDepth>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub topic: Option<SearchTopic>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub domain: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TavilyResponse {
    #[serde(default)]
    pub results: Vec<TavilyResult>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TavilyResult {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub content: String,
}

#[async_trait]
pub trait WorkspaceRuntime: Send + Sync {
    fn root(&self) -> Option<String>;
    fn resolve_in_workspace(&self, input: &str) -> AppResult<String>;
    fn display_relative(&self, path: &str) -> String;
    async fn stat(&self, abs_path: &str) -> AppResult<PathStat>;
    async fn read_bytes(&self, abs_path: &str, max_bytes: Option<u64>) -> AppResult<Vec<u8>>;
    async fn read_range(
        &self,
        abs_path: &str,
        start_line: Option<usize>,
        end_line: Option<usize>,
        max_lines: usize,
        max_chars: usize,
    ) -> AppResult<ReadRangeResult> {
        let bytes = self.read_bytes(abs_path, Some(config::FILE_SIZE_LIMIT)).await?;
        if crate::util::looks_binary(&bytes) {
            return Err(AppError::other(format!(
                "{} is a binary file ({} bytes) and cannot be read as text",
                self.display_relative(abs_path),
                bytes.len()
            )));
        }
        let text = String::from_utf8_lossy(&bytes);
        Ok(window_lines_structured(&text, start_line, end_line, max_lines, max_chars))
    }
    async fn write_bytes(&self, abs_path: &str, bytes: &[u8]) -> AppResult<()>;
    async fn create_file_if_absent(&self, abs_path: &str, bytes: &[u8]) -> AppResult<()> {
        if self.stat(abs_path).await?.exists {
            return Err(AppError::conflict(format!(
                "file already exists: {}",
                self.display_relative(abs_path)
            )));
        }
        self.write_bytes(abs_path, bytes).await
    }
    async fn append_file(&self, abs_path: &str, bytes: &[u8], max_total_bytes: u64) -> AppResult<bool> {
        let st = self.stat(abs_path).await?;
        if st.exists && st.is_dir {
            return Err(AppError::other(format!("{} is a directory", self.display_relative(abs_path))));
        }
        if st.exists {
            let mut current = self.read_bytes(abs_path, Some(max_total_bytes)).await?;
            current.extend_from_slice(bytes);
            if current.len() as u64 > max_total_bytes {
                return Err(AppError::other(format!("resulting file too large ({} bytes)", current.len())));
            }
            self.write_bytes(abs_path, &current).await?;
            Ok(true)
        } else {
            if bytes.len() as u64 > max_total_bytes {
                return Err(AppError::other(format!("content too large ({} bytes)", bytes.len())));
            }
            self.write_bytes(abs_path, bytes).await?;
            Ok(false)
        }
    }
    async fn list_dir(&self, abs_dir: &str) -> AppResult<Vec<String>>;
    async fn search_workspace(&self, abs_path: &str, query: &str, max_hits: usize) -> AppResult<String>;
    async fn execute_bash(
        &self,
        command: &str,
        cwd: &str,
        wait_ms: u64,
        timeout_secs: u64,
        run_id: &str,
    ) -> AppResult<CommandResult>;
    async fn get_command_status(&self, task_id: &str) -> AppResult<CommandTaskStatus>;
    async fn get_command_tail(
        &self,
        task_id: &str,
        _max_lines: usize,
        _max_bytes: usize,
    ) -> AppResult<CommandTaskStatus> {
        self.get_command_status(task_id).await
    }
    async fn stop_command(&self, task_id: &str) -> AppResult<bool>;
    async fn cancel_run_commands(&self, _run_id: &str) {}
    async fn cleanup_foreground_commands(&self, _run_id: &str) {}
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeaseAcquire {
    Acquired,
    Busy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeaseBeat {
    Alive { cancel_requested: bool },
    Lost,
}

#[async_trait]
pub trait SessionStore: Send + Sync {
    async fn load_snapshot(&self, session_id: &str) -> AppResult<SessionSnapshot>;
    async fn commit_step(&self, session_id: &str, commit: StepCommit) -> AppResult<CommitAck>;
    async fn commit_compaction(&self, session_id: &str, commit: CompactionCommit) -> AppResult<CommitAck>;
    async fn get_history(
        &self,
        session_id: &str,
        limit: usize,
        before_seq: Option<i64>,
    ) -> AppResult<SessionRecordPage>;
    async fn get_entries_after_batch(
        &self,
        session_id: &str,
        after_seq: i64,
        limit: usize,
    ) -> AppResult<Vec<SessionRecord>>;
    async fn latest_seq(&self, session_id: &str) -> AppResult<i64> {
        let page = self.get_history(session_id, 1, None).await?;
        Ok(page.records.last().map(|r| r.seq).unwrap_or(0))
    }
    async fn acquire_run(&self, _session_id: &str, _run_id: &str) -> AppResult<LeaseAcquire> {
        Ok(LeaseAcquire::Acquired)
    }
    async fn heartbeat(&self, _session_id: &str, _run_id: &str) -> AppResult<LeaseBeat> {
        Ok(LeaseBeat::Alive { cancel_requested: false })
    }
    async fn release_run(&self, _session_id: &str, _run_id: &str) -> AppResult<()> {
        Ok(())
    }
    async fn request_cancel(&self, _session_id: &str) -> AppResult<()> {
        Ok(())
    }
    async fn set_session_title(&self, _session_id: &str, _title: &str) -> AppResult<()> {
        Ok(())
    }
}

#[async_trait]
pub trait WebSearchBackend: Send + Sync {
    async fn tavily(&self, req: &TavilyRequest) -> AppResult<TavilyResponse>;
}

#[async_trait]
pub trait SummarizerBackend: Send + Sync {
    async fn summarize(&self, system: &str, prompt: &str, max_tokens: u64) -> AppResult<String>;
}

#[async_trait]
pub trait LlmProvider: Send + Sync {
    fn chat_client(&self) -> AppResult<ChatClient>;
    fn summarizer(&self) -> Arc<dyn SummarizerBackend>;
    fn web_search(&self) -> Arc<dyn WebSearchBackend>;
    fn composio_transport(&self) -> Option<Arc<dyn ComposioTransport>> {
        None
    }
    async fn generate_title(&self, prompt: &str) -> AppResult<String>;
}

#[async_trait]
pub trait BlobStore: Send + Sync {
    async fn load_blobs(&self, refs: &[BlobRef]) -> AppResult<Vec<(BlobRef, Bytes)>>;
}

pub fn normalize_workspace_subpath(root: &str, input: &str) -> AppResult<String> {
    let root_path = Path::new(root.trim_end_matches('/')).clean();
    let trimmed = input.trim();
    let stripped = trimmed.strip_prefix("file://").unwrap_or(trimmed);
    let raw = Path::new(stripped);
    let candidate = if raw.is_absolute() { raw.to_path_buf() } else { root_path.join(raw) }.clean();
    if candidate.strip_prefix(&root_path).is_err() {
        return Err(AppError::PathEscapesWorkspace(trimmed.to_string()));
    }
    Ok(candidate.to_string_lossy().replace('\\', "/"))
}

pub fn display_relative_str(root: &str, path: &str) -> String {
    let prefix = format!("{}/", root.trim_end_matches('/'));
    path.strip_prefix(&prefix).unwrap_or(path).to_string()
}

pub fn window_lines_structured(
    content: &str,
    start: Option<usize>,
    end: Option<usize>,
    max_lines: usize,
    max_chars: usize,
) -> ReadRangeResult {
    if content.is_empty() {
        return ReadRangeResult {
            start_line: 1,
            end_line: 0,
            total_lines: Some(0),
            content: String::new(),
            has_more: false,
            line_truncated: false,
        };
    }
    let from = start.unwrap_or(1).max(1);
    let max_end_by_cap = from.saturating_add(max_lines.max(1)).saturating_sub(1);
    let requested_to = end.map_or(max_end_by_cap, |e| e.max(from).min(max_end_by_cap));

    let mut out = String::new();
    let mut char_count = 0usize;
    let mut total = 0usize;
    let mut first_emitted = 0usize;
    let mut last_emitted = 0usize;
    let mut line_truncated = false;
    let mut stopped_by_char_cap = false;

    for (idx, line) in content.lines().enumerate() {
        let line_no = idx + 1;
        total = line_no;
        if line_no < from || stopped_by_char_cap || line_no > requested_to {
            continue;
        }
        let prefix = format!("{line_no}: ");
        let prefix_chars = prefix.chars().count();
        let added = usize::from(!out.is_empty()) + prefix_chars + line.chars().count();
        if char_count + added > max_chars {
            if out.is_empty() {
                let shown = crate::util::truncate_chars(line, max_chars.saturating_sub(prefix_chars));
                out.push_str(&prefix);
                out.push_str(shown);
                first_emitted = line_no;
                last_emitted = line_no;
                line_truncated = true;
            }
            stopped_by_char_cap = true;
            continue;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&prefix);
        out.push_str(line);
        char_count += added;
        if first_emitted == 0 {
            first_emitted = line_no;
        }
        last_emitted = line_no;
    }

    if first_emitted == 0 {
        return ReadRangeResult {
            start_line: from.min(total.max(1)),
            end_line: total,
            total_lines: Some(total),
            content: String::new(),
            has_more: false,
            line_truncated: false,
        };
    }
    let capped_end = requested_to.min(total);
    ReadRangeResult {
        start_line: first_emitted,
        end_line: last_emitted,
        total_lines: Some(total),
        content: out,
        has_more: line_truncated || stopped_by_char_cap || last_emitted < capped_end || last_emitted < total,
        line_truncated,
    }
}
