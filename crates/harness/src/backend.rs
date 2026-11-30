use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use crate::config;
use crate::error::{AppError, AppResult};
use crate::persistence::{CommitAck, CompactionCommit, SessionRecordPage, SessionSnapshot, StepCommit};

pub const OUTPUT_RING_BYTES: usize = 100 * 1024;
const TASK_MAX_AGE: Duration = Duration::from_secs(3600);
const MAX_RETAINED_COMPLETED_TASKS: usize = 32;
const MAX_RETAINED_COMPLETED_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CommandStatus {
    Running,
    Completed,
    Failed,
    Cancelled,
    TimedOut,
}

impl std::fmt::Display for CommandStatus {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Running => "running",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
            Self::TimedOut => "timed_out",
        })
    }
}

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

#[derive(Debug, Clone)]
pub struct CommandResult {
    pub status: CommandStatus,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub background_task_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CommandTaskStatus {
    pub task_id: String,
    pub command: String,
    pub status: CommandStatus,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub elapsed_secs: u64,
}

/// Lazily-allocated bounded ring buffer for command output.
/// Allocates zero capacity until the first byte is pushed.
pub struct RingBuffer {
    data: VecDeque<u8>,
}

impl RingBuffer {
    pub fn new() -> Self {
        Self {
            data: VecDeque::new(),
        }
    }

    pub fn byte_len(&self) -> usize {
        self.data.len()
    }

    pub fn capacity(&self) -> usize {
        self.data.capacity()
    }

    pub fn push(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        if bytes.len() >= OUTPUT_RING_BYTES {
            self.data.clear();
            let slice = &bytes[bytes.len() - OUTPUT_RING_BYTES..];
            self.data.reserve_exact(slice.len().saturating_sub(self.data.capacity()));
            self.data.extend(slice.iter().copied());
            return;
        }
        let excess = self
            .data
            .len()
            .saturating_add(bytes.len())
            .saturating_sub(OUTPUT_RING_BYTES);
        if excess > 0 {
            self.data.drain(..excess);
        }
        self.data.extend(bytes.iter().copied());
    }

    pub fn as_string(&self) -> String {
        if self.data.is_empty() {
            return String::new();
        }
        let (first, second) = self.data.as_slices();
        let mut bytes = Vec::with_capacity(first.len() + second.len());
        bytes.extend_from_slice(first);
        bytes.extend_from_slice(second);
        let mut start = 0;
        while start < bytes.len() && (bytes[start] & 0b1100_0000) == 0b1000_0000 {
            start += 1;
        }
        String::from_utf8_lossy(&bytes[start..]).into_owned()
    }

    /// Extract at most `max_lines` trailing lines and `max_bytes` trailing bytes without cloning
    /// the entire ring buffer.
    pub fn tail(&self, max_lines: usize, max_bytes: usize) -> String {
        let len = self.data.len();
        if len == 0 || max_lines == 0 || max_bytes == 0 {
            return String::new();
        }
        let byte_floor = len.saturating_sub(max_bytes);
        let mut start = len;
        let mut newlines = 0usize;
        // Skip a single trailing '\n' so we count actual lines.
        let mut idx = len;
        if idx > byte_floor && self.data[idx - 1] == b'\n' {
            idx -= 1;
        }
        while idx > byte_floor {
            idx -= 1;
            if self.data[idx] == b'\n' {
                newlines += 1;
                if newlines >= max_lines {
                    start = idx + 1;
                    break;
                }
            }
            start = idx;
        }
        if start < byte_floor {
            start = byte_floor;
        }
        while start < len && (self.data[start] & 0b1100_0000) == 0b1000_0000 {
            start += 1;
        }
        let mut out = Vec::with_capacity(len - start);
        let (first, second) = self.data.as_slices();
        if start < first.len() {
            out.extend_from_slice(&first[start..]);
            out.extend_from_slice(second);
        } else {
            let offset = start - first.len();
            out.extend_from_slice(&second[offset..]);
        }
        String::from_utf8_lossy(&out).into_owned()
    }
}

impl Default for RingBuffer {
    fn default() -> Self {
        Self::new()
    }
}

struct ManagedTask {
    task_id: String,
    run_id: String,
    background: bool,
    command: String,
    status: CommandStatus,
    exit_code: Option<i32>,
    stdout: RingBuffer,
    stderr: RingBuffer,
    started_at: Instant,
    finished_at: Option<Instant>,
    cancel_token: CancellationToken,
}

impl ManagedTask {
    fn request_kill(&mut self) -> bool {
        if self.status != CommandStatus::Running {
            return false;
        }
        self.cancel_token.cancel();
        true
    }

    fn retained_bytes(&self) -> usize {
        self.stdout.byte_len() + self.stderr.byte_len()
    }
}

#[derive(Clone)]
pub struct CommandTaskHandle {
    inner: Arc<Mutex<ManagedTask>>,
}

impl CommandTaskHandle {
    pub fn push_stdout(&self, bytes: &[u8]) {
        self.inner.lock().stdout.push(bytes);
    }

    pub fn push_stderr(&self, bytes: &[u8]) {
        self.inner.lock().stderr.push(bytes);
    }

    pub fn is_running(&self) -> bool {
        self.inner.lock().status == CommandStatus::Running
    }

    pub fn set_completed(&self, code: i32) {
        let mut g = self.inner.lock();
        g.exit_code = Some(code);
        g.status = if code == 0 {
            CommandStatus::Completed
        } else {
            CommandStatus::Failed
        };
        g.finished_at = Some(Instant::now());
    }

    pub fn set_finished_default(&self) {
        let mut g = self.inner.lock();
        if g.status == CommandStatus::Running {
            g.status = CommandStatus::Completed;
            g.exit_code.get_or_insert(0);
            g.finished_at = Some(Instant::now());
        }
    }

    pub fn set_cancelled(&self) {
        let mut g = self.inner.lock();
        g.status = CommandStatus::Cancelled;
        g.finished_at = Some(Instant::now());
    }

    pub fn set_timed_out(&self, message: &str) {
        let mut g = self.inner.lock();
        g.status = CommandStatus::TimedOut;
        g.stderr.push(message.as_bytes());
        g.finished_at = Some(Instant::now());
    }

    pub fn set_failed(&self, message: &str) {
        let mut g = self.inner.lock();
        g.status = CommandStatus::Failed;
        g.stderr.push(message.as_bytes());
        g.finished_at = Some(Instant::now());
    }

    pub fn set_failed_if_running(&self, message: &str) {
        let mut g = self.inner.lock();
        if g.status == CommandStatus::Running {
            g.status = CommandStatus::Failed;
            g.stderr.push(message.as_bytes());
            g.finished_at = Some(Instant::now());
        }
    }
}

#[derive(Clone, Default)]
pub struct CommandRegistry {
    tasks: Arc<Mutex<HashMap<String, Arc<Mutex<ManagedTask>>>>>,
}

impl CommandRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn insert(
        &self,
        command: &str,
        run_id: &str,
        background: bool,
    ) -> (String, CommandTaskHandle, Arc<Notify>, CancellationToken) {
        self.prune_old_tasks();
        let task_id = format!("task-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
        let done = Arc::new(Notify::new());
        let cancel_token = CancellationToken::new();
        let inner = Arc::new(Mutex::new(ManagedTask {
            task_id: task_id.clone(),
            run_id: run_id.to_string(),
            background,
            command: command.to_string(),
            status: CommandStatus::Running,
            exit_code: None,
            stdout: RingBuffer::new(),
            stderr: RingBuffer::new(),
            started_at: Instant::now(),
            finished_at: None,
            cancel_token: cancel_token.clone(),
        }));
        self.tasks.lock().insert(task_id.clone(), inner.clone());
        (task_id, CommandTaskHandle { inner }, done, cancel_token)
    }

    pub fn mark_background(&self, task_id: &str) {
        let task = self.tasks.lock().get(task_id).cloned();
        if let Some(task) = task {
            task.lock().background = true;
        }
    }

    pub fn get_status(&self, task_id: &str) -> Option<CommandTaskStatus> {
        let task = self.tasks.lock().get(task_id).cloned()?;
        let g = task.lock();
        Some(CommandTaskStatus {
            task_id: g.task_id.clone(),
            command: g.command.clone(),
            status: g.status,
            exit_code: g.exit_code,
            stdout: g.stdout.as_string(),
            stderr: g.stderr.as_string(),
            elapsed_secs: g.started_at.elapsed().as_secs(),
        })
    }

    pub fn get_tail(
        &self,
        task_id: &str,
        max_lines: usize,
        max_bytes: usize,
    ) -> Option<CommandTaskStatus> {
        let task = self.tasks.lock().get(task_id).cloned()?;
        let g = task.lock();
        Some(CommandTaskStatus {
            task_id: g.task_id.clone(),
            command: g.command.clone(),
            status: g.status,
            exit_code: g.exit_code,
            stdout: g.stdout.tail(max_lines, max_bytes),
            stderr: g.stderr.tail(max_lines, max_bytes),
            elapsed_secs: g.started_at.elapsed().as_secs(),
        })
    }

    pub fn kill_task(&self, task_id: &str) -> bool {
        let task = self.tasks.lock().get(task_id).cloned();
        match task {
            Some(t) => t.lock().request_kill(),
            None => false,
        }
    }

    pub fn kill_for_run(&self, run_id: &str) {
        self.kill_matching(|task| task.run_id == run_id);
    }

    pub fn kill_foreground_for_run(&self, run_id: &str) {
        self.kill_matching(|task| task.run_id == run_id && !task.background);
    }

    pub fn kill_all(&self) {
        self.kill_matching(|_| true);
    }

    fn kill_matching(&self, predicate: impl Fn(&ManagedTask) -> bool) {
        let list: Vec<_> = self.tasks.lock().values().cloned().collect();
        for task in list {
            let mut g = task.lock();
            if predicate(&g) {
                g.request_kill();
            }
        }
    }

    pub fn prune_old_tasks(&self) {
        let mut guard = self.tasks.lock();
        let now = Instant::now();
        // 1. Drop expired completed tasks based on completion timestamp.
        guard.retain(|_, task| {
            let g = task.lock();
            if g.status == CommandStatus::Running {
                return true;
            }
            let finished = g.finished_at.unwrap_or(g.started_at);
            now.saturating_duration_since(finished) < TASK_MAX_AGE
        });

        // 2. Enforce max completed task count and retained byte budget (oldest finished first).
        let mut completed: Vec<(String, Instant, usize)> = guard
            .iter()
            .filter_map(|(id, task)| {
                let g = task.lock();
                if g.status == CommandStatus::Running {
                    return None;
                }
                let ts = g.finished_at.unwrap_or(g.started_at);
                Some((id.clone(), ts, g.retained_bytes()))
            })
            .collect();

        let mut total_bytes: usize = completed.iter().map(|(_, _, b)| *b).sum();
        if completed.len() > MAX_RETAINED_COMPLETED_TASKS
            || total_bytes > MAX_RETAINED_COMPLETED_BYTES
        {
            completed.sort_by_key(|(_, ts, _)| *ts);
            let mut remaining = completed.len();
            for (id, _, bytes) in completed {
                if remaining <= MAX_RETAINED_COMPLETED_TASKS
                    && total_bytes <= MAX_RETAINED_COMPLETED_BYTES
                {
                    break;
                }
                guard.remove(&id);
                remaining = remaining.saturating_sub(1);
                total_bytes = total_bytes.saturating_sub(bytes);
            }
        }
    }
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
pub trait WorkspaceOps: Send + Sync {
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
        let bytes = self
            .read_bytes(abs_path, Some(config::FILE_SIZE_LIMIT))
            .await?;
        if crate::util::looks_binary(&bytes) {
            return Err(AppError::other(format!(
                "{} is a binary file ({} bytes) and cannot be read as text",
                self.display_relative(abs_path),
                bytes.len()
            )));
        }
        let text = String::from_utf8_lossy(&bytes);
        Ok(window_lines_structured(
            &text,
            start_line,
            end_line,
            max_lines,
            max_chars,
        ))
    }
    async fn write_bytes(&self, abs_path: &str, bytes: &[u8]) -> AppResult<()>;
    async fn create_file_if_absent(&self, abs_path: &str, bytes: &[u8]) -> AppResult<()> {
        let st = self.stat(abs_path).await?;
        if st.exists {
            return Err(AppError::conflict(format!(
                "file already exists: {}",
                self.display_relative(abs_path)
            )));
        }
        self.write_bytes(abs_path, bytes).await
    }
    async fn append_file(
        &self,
        abs_path: &str,
        bytes: &[u8],
        max_total_bytes: u64,
    ) -> AppResult<bool> {
        let st = self.stat(abs_path).await?;
        if st.exists && st.is_dir {
            return Err(AppError::other(format!(
                "{} is a directory",
                self.display_relative(abs_path)
            )));
        }
        if st.exists {
            let mut current = self.read_bytes(abs_path, Some(max_total_bytes)).await?;
            current.extend_from_slice(bytes);
            if current.len() as u64 > max_total_bytes {
                return Err(AppError::other(format!(
                    "resulting file too large ({} bytes)",
                    current.len()
                )));
            }
            self.write_bytes(abs_path, &current).await?;
            Ok(true)
        } else {
            if bytes.len() as u64 > max_total_bytes {
                return Err(AppError::other(format!(
                    "content too large ({} bytes)",
                    bytes.len()
                )));
            }
            self.write_bytes(abs_path, bytes).await?;
            Ok(false)
        }
    }
    async fn compare_and_replace(
        &self,
        abs_path: &str,
        expected_sha256: &str,
        new_bytes: &[u8],
    ) -> AppResult<()> {
        let current = self
            .read_bytes(abs_path, Some(config::FILE_SIZE_LIMIT))
            .await?;
        if crate::util::sha256_hex(&current) != expected_sha256 {
            return Err(AppError::conflict(format!(
                "file {} changed on disk since it was read; re-read before retrying",
                self.display_relative(abs_path)
            )));
        }
        self.write_bytes(abs_path, new_bytes).await
    }
    async fn list_dir(&self, abs_dir: &str) -> AppResult<Vec<String>>;
    async fn search_workspace(
        &self,
        abs_path: &str,
        query: &str,
        max_hits: usize,
    ) -> AppResult<String>;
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

#[async_trait]
pub trait SessionStore: Send + Sync {
    async fn load_snapshot(&self, session_id: &str) -> AppResult<SessionSnapshot>;
    async fn commit_step(&self, session_id: &str, commit: StepCommit) -> AppResult<CommitAck>;
    async fn commit_compaction(
        &self,
        session_id: &str,
        commit: CompactionCommit,
    ) -> AppResult<CommitAck>;
    async fn get_history(
        &self,
        session_id: &str,
        limit: usize,
        before_seq: Option<i64>,
    ) -> AppResult<SessionRecordPage>;
}

#[async_trait]
pub trait WebSearchBackend: Send + Sync {
    async fn tavily(&self, req: &TavilyRequest) -> AppResult<TavilyResponse>;
}

#[async_trait]
pub trait SummarizerBackend: Send + Sync {
    async fn summarize(&self, system: &str, prompt: &str, max_tokens: u64) -> AppResult<String>;
}

pub fn normalize_workspace_subpath(root: &str, input: &str) -> AppResult<String> {
    use path_clean::PathClean;
    use std::path::Path;

    let root_path = Path::new(root.trim_end_matches('/')).clean();
    let trimmed = input.trim();
    let stripped = trimmed.strip_prefix("file://").unwrap_or(trimmed);
    let raw = Path::new(stripped);
    let candidate = if raw.is_absolute() {
        raw.to_path_buf()
    } else {
        root_path.join(raw)
    }
    .clean();

    if candidate.strip_prefix(&root_path).is_err() {
        return Err(AppError::PathEscapesWorkspace(trimmed.to_string()));
    }
    Ok(candidate.to_string_lossy().replace('\\', "/"))
}

pub fn display_relative_str(root: &str, path: &str) -> String {
    let clean_root = root.trim_end_matches('/');
    let prefix = format!("{clean_root}/");
    path.strip_prefix(&prefix).unwrap_or(path).to_string()
}

/// Pure streaming-friendly line windowing that never allocates a full `Vec<&str>` of all lines
/// and safely handles single lines exceeding `max_chars` (returning a bounded prefix + continuation
/// notice instead of empty `1-0` output).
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
    let requested_to = match end {
        Some(e) => e.max(from).min(max_end_by_cap),
        None => max_end_by_cap,
    };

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
        let line_chars = line.chars().count();
        let sep = usize::from(!out.is_empty());
        let added = sep + prefix_chars + line_chars;

        if char_count + added > max_chars {
            if out.is_empty() {
                // Single line exceeds max_chars: return bounded prefix instead of empty 1-0!
                let budget = max_chars.saturating_sub(prefix_chars);
                let shown = crate::util::truncate_chars(line, budget);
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
        // Start line was beyond EOF.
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
    let has_more =
        line_truncated || stopped_by_char_cap || last_emitted < capped_end || last_emitted < total;

    ReadRangeResult {
        start_line: first_emitted,
        end_line: last_emitted,
        total_lines: Some(total),
        content: out,
        has_more,
        line_truncated,
    }
}

#[cfg(feature = "local-fs")]
pub mod local_fs {
    use std::collections::HashMap;
    use std::io::{BufRead, BufReader};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{Arc, LazyLock};
    use std::time::{Duration, UNIX_EPOCH};

    use async_trait::async_trait;
    use ignore::{WalkBuilder, WalkState};
    use parking_lot::Mutex;
    use path_clean::PathClean;
    use process_wrap::tokio::CommandWrap;
    use process_wrap::tokio::KillOnDrop;
    #[cfg(unix)]
    use process_wrap::tokio::ProcessGroup;
    #[cfg(windows)]
    use process_wrap::tokio::{CreationFlags, JobObject};
    use tokio::io::AsyncReadExt;
    use tokio::sync::Notify;
    #[cfg(windows)]
    use windows::Win32::System::Threading::PROCESS_CREATION_FLAGS;

    use super::{
        CommandRegistry, CommandResult, CommandStatus, CommandTaskHandle, CommandTaskStatus,
        PathStat, ReadRangeResult, WorkspaceOps,
    };
    use crate::config;
    use crate::error::{AppError, AppResult};

    pub mod fs_util {
        use super::*;

        pub fn workspace_walker(root: &Path) -> WalkBuilder {
            let mut builder = WalkBuilder::new(root);
            builder
                .git_ignore(true)
                .git_global(false)
                .git_exclude(true)
                .hidden(false)
                .follow_links(false)
                .filter_entry(|entry| {
                    if entry.depth() == 0 {
                        return true;
                    }
                    if !entry.file_type().is_some_and(|t| t.is_dir()) {
                        return true;
                    }
                    let name = entry.file_name().to_string_lossy();
                    !config::SKIP_DIRS.contains(&name.as_ref())
                });
            builder
        }

        pub fn resolve_path(root: Option<&Path>, input: &str) -> AppResult<PathBuf> {
            let stripped = input
                .trim()
                .strip_prefix("file://")
                .unwrap_or(input.trim());
            let raw = Path::new(stripped);
            let (root, candidate) = match root {
                Some(root) => {
                    let canonical_root =
                        dunce::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
                    let candidate = if raw.is_absolute() {
                        raw.to_path_buf()
                    } else {
                        canonical_root.join(raw)
                    };
                    (Some(canonical_root), candidate.clean())
                }
                None => (None, raw.to_path_buf().clean()),
            };

            let Some(root) = root else {
                return Ok(candidate);
            };
            if candidate.strip_prefix(&root).is_err() {
                return Err(AppError::PathEscapesWorkspace(stripped.to_string()));
            }

            let mut existing = candidate.as_path();
            while !existing.exists() {
                existing = existing
                    .parent()
                    .ok_or_else(|| AppError::PathEscapesWorkspace(stripped.to_string()))?;
            }
            let canonical_existing = dunce::canonicalize(existing)?;
            if canonical_existing.strip_prefix(&root).is_err() {
                return Err(AppError::PathEscapesWorkspace(stripped.to_string()));
            }
            Ok(candidate)
        }

        pub fn resolve_in_workspace(root: &Path, input: &str) -> AppResult<PathBuf> {
            resolve_path(Some(root), input)
        }

        pub fn resolve_existing_file(root: &Path, input: &str) -> AppResult<PathBuf> {
            let resolved = resolve_in_workspace(root, input)?;
            let metadata = std::fs::metadata(&resolved)?;
            if !metadata.is_file() {
                return Err(AppError::Other(format!("not a file: {input}")));
            }
            Ok(resolved)
        }

        pub use crate::util::display_relative;

        pub fn file_lock(path: &Path) -> Arc<tokio::sync::Mutex<()>> {
            static LOCKS: LazyLock<Mutex<HashMap<PathBuf, Arc<tokio::sync::Mutex<()>>>>> =
                LazyLock::new(|| Mutex::new(HashMap::new()));
            let mut guard = LOCKS.lock();
            guard.retain(|_, lock| Arc::strong_count(lock) > 1);
            guard
                .entry(path.to_path_buf())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
                .clone()
        }

        pub fn atomic_write_sync(path: &Path, bytes: &[u8]) -> AppResult<()> {
            use std::io::Write;
            let target = dunce::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
            let existing = std::fs::metadata(&target).ok();

            let parent = target
                .parent()
                .ok_or_else(|| AppError::other("target path has no parent directory"))?;
            std::fs::create_dir_all(parent)?;

            // Always stage and fsync in a sibling temp file first, even for hard-linked targets,
            // so we never truncate an existing file on partial write or disk-full errors.
            let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
            tmp.write_all(bytes)?;
            tmp.as_file().sync_all()?;
            match existing {
                Some(ref meta) => tmp.as_file().set_permissions(meta.permissions())?,
                None => {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        tmp.as_file()
                            .set_permissions(std::fs::Permissions::from_mode(0o644))?;
                    }
                }
            }

            // Atomic replace via rename (breaks hard-links safely instead of mutating linked inodes).
            tmp.persist(&target).map_err(|e| AppError::Io(e.error))?;
            Ok(())
        }

        pub async fn atomic_write(path: &Path, content: &[u8]) -> AppResult<()> {
            let requested = path.to_path_buf();
            let bytes = content.to_vec();
            tokio::task::spawn_blocking(move || atomic_write_sync(&requested, &bytes))
                .await
                .map_err(|e| AppError::other(format!("atomic write join failed: {e}")))?
        }
    }

    const PIPE_DRAIN_GRACE: Duration = Duration::from_millis(750);

    #[derive(Clone, Default)]
    pub struct CommandManager {
        registry: CommandRegistry,
    }

    impl CommandManager {
        pub fn new() -> Self {
            Self::default()
        }

        pub fn mark_background(&self, task_id: &str) {
            self.registry.mark_background(task_id);
        }

        pub fn spawn_task(
            &self,
            command_str: &str,
            cwd: &Path,
            run_id: &str,
            background: bool,
            timeout_secs: u64,
        ) -> (String, Arc<Notify>) {
            let (task_id, handle, done, cancel_token) =
                self.registry.insert(command_str, run_id, background);

            let cmd_str = command_str.to_string();
            let cwd_buf = cwd.to_path_buf();
            let done_signal = done.clone();
            let clamped_timeout = timeout_secs.clamp(1, config::TOOL_EXECUTION_TIMEOUT_SECS);

            tokio::spawn(async move {
                let mut cmd = {
                    #[cfg(target_os = "windows")]
                    {
                        CommandWrap::with_new("powershell.exe", |command| {
                            command.args([
                                "-NoLogo",
                                "-NoProfile",
                                "-NonInteractive",
                                "-WindowStyle",
                                "Hidden",
                                "-Command",
                                &cmd_str,
                            ]);
                        })
                    }

                    #[cfg(not(target_os = "windows"))]
                    {
                        CommandWrap::with_new("/bin/sh", |command| {
                            command.args(["-c", &cmd_str]);
                            if let Some(path) = crate::util::login_shell_path() {
                                command.env("PATH", path);
                            }
                        })
                    }
                };

                cmd.command_mut()
                    .current_dir(&cwd_buf)
                    .env("CI", "1")
                    .env("TERM", "dumb")
                    .env("NO_COLOR", "1")
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::piped())
                    .stderr(std::process::Stdio::piped());
                cmd.wrap(KillOnDrop);
                #[cfg(unix)]
                cmd.wrap(ProcessGroup::leader());
                #[cfg(windows)]
                {
                    cmd.wrap(CreationFlags(PROCESS_CREATION_FLAGS(0x08000000)));
                    cmd.wrap(JobObject);
                }

                let spawn_result = cmd.spawn();

                match spawn_result {
                    Ok(mut child) => {
                        if cancel_token.is_cancelled() {
                            let _ = child.start_kill();
                        }

                        let stdout_task = child.stdout().take().map(|out| {
                            let h = handle.clone();
                            tokio::spawn(async move { pump(out, h, StreamKind::Stdout).await })
                        });
                        let stderr_task = child.stderr().take().map(|err| {
                            let h = handle.clone();
                            tokio::spawn(async move { pump(err, h, StreamKind::Stderr).await })
                        });

                        let deadline =
                            tokio::time::Instant::now() + Duration::from_secs(clamped_timeout);

                        enum TerminalOutcome {
                            Cancelled,
                            TimedOut,
                            Completed(i32),
                            DefaultDone,
                            Failed(String),
                        }

                        let outcome = tokio::select! {
                            biased;
                            _ = cancel_token.cancelled() => {
                                let _ = child.start_kill();
                                if tokio::time::timeout(PIPE_DRAIN_GRACE, child.wait()).await.is_err() {
                                    let _ = child.start_kill();
                                    let _ = tokio::time::timeout(PIPE_DRAIN_GRACE, child.wait()).await;
                                }
                                TerminalOutcome::Cancelled
                            }
                            _ = tokio::time::sleep_until(deadline) => {
                                let _ = child.start_kill();
                                if tokio::time::timeout(PIPE_DRAIN_GRACE, child.wait()).await.is_err() {
                                    let _ = child.start_kill();
                                    let _ = tokio::time::timeout(PIPE_DRAIN_GRACE, child.wait()).await;
                                }
                                TerminalOutcome::TimedOut
                            }
                            wait_result = child.wait() => {
                                if cancel_token.is_cancelled() {
                                    TerminalOutcome::Cancelled
                                } else {
                                    match wait_result {
                                        Ok(status) => match status.code() {
                                            Some(code) => TerminalOutcome::Completed(code),
                                            None if status.success() => TerminalOutcome::DefaultDone,
                                            None => TerminalOutcome::Failed("\nprocess terminated by signal\n".to_string()),
                                        },
                                        Err(e) => TerminalOutcome::Failed(format!("\nprocess wait error: {e}\n")),
                                    }
                                }
                            }
                        };

                        // Always join stdout & stderr pumps BEFORE marking terminal status so no
                        // trailing stderr bytes are lost after `done_signal` wakes the caller.
                        let stdout_abort = stdout_task.as_ref().map(|h| h.abort_handle());
                        let stderr_abort = stderr_task.as_ref().map(|h| h.abort_handle());
                        let drain = async {
                            if let Some(task) = stdout_task {
                                let _ = task.await;
                            }
                            if let Some(task) = stderr_task {
                                let _ = task.await;
                            }
                        };
                        if tokio::time::timeout(PIPE_DRAIN_GRACE, drain).await.is_err() {
                            if let Some(a) = stdout_abort {
                                a.abort();
                            }
                            if let Some(a) = stderr_abort {
                                a.abort();
                            }
                        }

                        match outcome {
                            TerminalOutcome::Cancelled => handle.set_cancelled(),
                            TerminalOutcome::TimedOut => handle.set_timed_out(&format!(
                                "\ncommand timed out after {clamped_timeout}s\n"
                            )),
                            TerminalOutcome::Completed(code) => handle.set_completed(code),
                            TerminalOutcome::DefaultDone => handle.set_finished_default(),
                            TerminalOutcome::Failed(msg) => handle.set_failed(&msg),
                        }
                    }
                    Err(e) => {
                        handle.set_failed(&format!("spawn error: {e}"));
                    }
                }

                done_signal.notify_one();
            });

            (task_id, done)
        }

        pub fn get_status(&self, task_id: &str) -> Option<CommandTaskStatus> {
            self.registry.get_status(task_id)
        }

        pub fn get_tail(
            &self,
            task_id: &str,
            max_lines: usize,
            max_bytes: usize,
        ) -> Option<CommandTaskStatus> {
            self.registry.get_tail(task_id, max_lines, max_bytes)
        }

        pub fn kill_task(&self, task_id: &str) -> bool {
            self.registry.kill_task(task_id)
        }

        pub fn kill_for_run(&self, run_id: &str) {
            self.registry.kill_for_run(run_id);
        }

        pub fn kill_foreground_for_run(&self, run_id: &str) {
            self.registry.kill_foreground_for_run(run_id);
        }

        pub fn kill_all(&self) {
            self.registry.kill_all();
        }
    }

    #[derive(Clone, Copy)]
    enum StreamKind {
        Stdout,
        Stderr,
    }

    async fn pump<R>(mut reader: R, handle: CommandTaskHandle, kind: StreamKind)
    where
        R: tokio::io::AsyncRead + Unpin,
    {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf).await {
                Ok(0) => break,
                Ok(n) => match kind {
                    StreamKind::Stdout => handle.push_stdout(&buf[..n]),
                    StreamKind::Stderr => handle.push_stderr(&buf[..n]),
                },
                Err(_) => break,
            }
        }
    }

    pub struct LocalWorkspaceOps {
        pub workspace: Option<PathBuf>,
        pub command_manager: CommandManager,
    }

    impl LocalWorkspaceOps {
        fn require_root(&self) -> AppResult<PathBuf> {
            self.workspace.clone().ok_or(AppError::NoWorkspace)
        }
    }

    #[async_trait]
    impl WorkspaceOps for LocalWorkspaceOps {
        fn root(&self) -> Option<String> {
            self.workspace
                .as_ref()
                .map(|p| p.to_string_lossy().replace('\\', "/"))
        }

        fn resolve_in_workspace(&self, input: &str) -> AppResult<String> {
            let resolved = fs_util::resolve_path(self.workspace.as_deref(), input)?;
            Ok(resolved.to_string_lossy().replace('\\', "/"))
        }

        fn display_relative(&self, path: &str) -> String {
            match &self.workspace {
                Some(root) => fs_util::display_relative(root, Path::new(path)),
                None => path.replace('\\', "/"),
            }
        }

        async fn stat(&self, abs_path: &str) -> AppResult<PathStat> {
            let path = fs_util::resolve_in_workspace(&self.require_root()?, abs_path)?;
            let meta = match tokio::fs::metadata(&path).await {
                Ok(m) => m,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    return Ok(PathStat::default())
                }
                Err(e) => return Err(AppError::Io(e)),
            };
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64);
            Ok(PathStat {
                exists: true,
                is_file: meta.is_file(),
                is_dir: meta.is_dir(),
                size: meta.len(),
                mtime_ms,
            })
        }

        async fn read_bytes(&self, abs_path: &str, max_bytes: Option<u64>) -> AppResult<Vec<u8>> {
            let path = fs_util::resolve_in_workspace(&self.require_root()?, abs_path)?;
            let meta = tokio::fs::metadata(&path).await?;
            if !meta.is_file() {
                return Err(AppError::other(format!("not a file: {abs_path}")));
            }
            if let Some(limit) = max_bytes
                && meta.len() > limit
            {
                return Err(AppError::other(format!(
                    "file too large ({} bytes, limit {} bytes): {abs_path}",
                    meta.len(),
                    limit
                )));
            }
            Ok(tokio::fs::read(&path).await?)
        }

        async fn read_range(
            &self,
            abs_path: &str,
            start_line: Option<usize>,
            end_line: Option<usize>,
            max_lines: usize,
            max_chars: usize,
        ) -> AppResult<ReadRangeResult> {
            let path = fs_util::resolve_in_workspace(&self.require_root()?, abs_path)?;
            let rel = self.display_relative(abs_path);
            tokio::task::spawn_blocking(move || {
                use std::io::Read;
                let meta = std::fs::metadata(&path)?;
                if !meta.is_file() {
                    return Err(AppError::other(format!("not a file: {rel}")));
                }
                if meta.len() == 0 {
                    return Ok(ReadRangeResult {
                        start_line: 1,
                        end_line: 0,
                        total_lines: Some(0),
                        content: String::new(),
                        has_more: false,
                        line_truncated: false,
                    });
                }

                // Sniff binary on the first 8 KiB without reading the entire file into memory.
                {
                    let mut sniff_file = std::fs::File::open(&path)?;
                    let mut head = vec![0u8; (meta.len() as usize).min(8192)];
                    let n = sniff_file.read(&mut head)?;
                    if crate::util::looks_binary(&head[..n]) {
                        return Err(AppError::other(format!(
                            "{rel} is a binary file ({} bytes) and cannot be read as text",
                            meta.len()
                        )));
                    }
                }

                let file = std::fs::File::open(&path)?;
                let mut reader = BufReader::with_capacity(64 * 1024, file);
                let from = start_line.unwrap_or(1).max(1);
                let max_end = from.saturating_add(max_lines.max(1)).saturating_sub(1);
                let requested_to = match end_line {
                    Some(e) => e.max(from).min(max_end),
                    None => max_end,
                };

                let mut out = String::new();
                let mut char_count = 0usize;
                let mut line_no = 0usize;
                let mut first_emitted = 0usize;
                let mut last_emitted = 0usize;
                let mut line_truncated = false;
                let mut stopped_by_char_cap = false;
                let mut has_more = false;
                let mut raw = Vec::new();
                // Cap per-line buffer read to avoid unbounded RAM on a single 100 MB line.
                let single_line_byte_cap = (max_chars.saturating_mul(4)).max(64 * 1024);

                loop {
                    raw.clear();
                    let n = read_until_capped(&mut reader, b'\n', single_line_byte_cap, &mut raw)?;
                    if n == 0 {
                        break;
                    }
                    let hit_line_byte_cap = !raw.ends_with(b"\n") && raw.len() >= single_line_byte_cap;
                    if hit_line_byte_cap {
                        // Drain remainder of this overlong line without buffering it in RAM.
                        discard_until_newline(&mut reader)?;
                    }
                    line_no += 1;

                    if line_no < from {
                        continue;
                    }
                    if stopped_by_char_cap || line_no > requested_to {
                        has_more = true;
                        // Keep counting total lines cheaply only if file is <= 10 MiB.
                        if meta.len() > config::FILE_SIZE_LIMIT {
                            return Ok(ReadRangeResult {
                                start_line: first_emitted.max(from),
                                end_line: last_emitted,
                                total_lines: None,
                                content: out,
                                has_more: true,
                                line_truncated,
                            });
                        }
                        continue;
                    }

                    // Strip trailing \n and optional \r
                    if raw.last() == Some(&b'\n') {
                        raw.pop();
                    }
                    if raw.last() == Some(&b'\r') {
                        raw.pop();
                    }
                    let line_str = String::from_utf8_lossy(&raw);
                    let prefix = format!("{line_no}: ");
                    let prefix_chars = prefix.chars().count();
                    let line_chars = line_str.chars().count();
                    let sep = usize::from(!out.is_empty());
                    let added = sep + prefix_chars + line_chars;

                    if char_count + added > max_chars || hit_line_byte_cap {
                        if out.is_empty() {
                            let budget = max_chars.saturating_sub(prefix_chars);
                            let shown = crate::util::truncate_chars(&line_str, budget);
                            out.push_str(&prefix);
                            out.push_str(shown);
                            first_emitted = line_no;
                            last_emitted = line_no;
                            line_truncated = true;
                            has_more = true;
                            stopped_by_char_cap = true;
                        } else if char_count + added > max_chars {
                            stopped_by_char_cap = true;
                            has_more = true;
                        } else {
                            // Line fit char cap after byte cap: still mark truncated.
                            out.push('\n');
                            out.push_str(&prefix);
                            out.push_str(&line_str);
                            last_emitted = line_no;
                            line_truncated = true;
                            has_more = true;
                            stopped_by_char_cap = true;
                        }
                        continue;
                    }

                    if !out.is_empty() {
                        out.push('\n');
                    }
                    out.push_str(&prefix);
                    out.push_str(&line_str);
                    char_count += added;
                    if first_emitted == 0 {
                        first_emitted = line_no;
                    }
                    last_emitted = line_no;
                }

                if first_emitted == 0 {
                    return Ok(ReadRangeResult {
                        start_line: from.min(line_no.max(1)),
                        end_line: line_no,
                        total_lines: Some(line_no),
                        content: String::new(),
                        has_more: false,
                        line_truncated: false,
                    });
                }

                let capped_end = requested_to.min(line_no);
                has_more = has_more || last_emitted < capped_end || last_emitted < line_no;

                Ok(ReadRangeResult {
                    start_line: first_emitted,
                    end_line: last_emitted,
                    total_lines: Some(line_no),
                    content: out,
                    has_more,
                    line_truncated,
                })
            })
            .await
            .map_err(|e| AppError::other(format!("read_range join failed: {e}")))?
        }

        async fn write_bytes(&self, abs_path: &str, bytes: &[u8]) -> AppResult<()> {
            let path = fs_util::resolve_in_workspace(&self.require_root()?, abs_path)?;
            let lock = fs_util::file_lock(&path);
            let _guard = lock.lock().await;
            fs_util::atomic_write(&path, bytes).await
        }

        async fn create_file_if_absent(&self, abs_path: &str, bytes: &[u8]) -> AppResult<()> {
            let path = fs_util::resolve_in_workspace(&self.require_root()?, abs_path)?;
            let lock = fs_util::file_lock(&path);
            let _guard = lock.lock().await;
            let bytes = bytes.to_vec();
            tokio::task::spawn_blocking(move || -> AppResult<()> {
                if let Some(parent) = path.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                if path.exists() {
                    return Err(AppError::conflict(format!(
                        "file already exists: {}",
                        path.display()
                    )));
                }
                fs_util::atomic_write_sync(&path, &bytes)
            })
            .await
            .map_err(|e| AppError::other(format!("create_file_if_absent join failed: {e}")))?
        }

        async fn append_file(
            &self,
            abs_path: &str,
            bytes: &[u8],
            max_total_bytes: u64,
        ) -> AppResult<bool> {
            let path = fs_util::resolve_in_workspace(&self.require_root()?, abs_path)?;
            let lock = fs_util::file_lock(&path);
            let _guard = lock.lock().await;
            let append_bytes = bytes.to_vec();
            tokio::task::spawn_blocking(move || -> AppResult<bool> {
                match std::fs::metadata(&path) {
                    Ok(meta) => {
                        if meta.is_dir() {
                            return Err(AppError::other(format!(
                                "{} is a directory",
                                path.display()
                            )));
                        }
                        if meta.len().saturating_add(append_bytes.len() as u64) > max_total_bytes {
                            return Err(AppError::other(format!(
                                "resulting file too large ({} bytes)",
                                meta.len().saturating_add(append_bytes.len() as u64)
                            )));
                        }
                        let mut current = std::fs::read(&path)?;
                        current.extend_from_slice(&append_bytes);
                        fs_util::atomic_write_sync(&path, &current)?;
                        Ok(true)
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                        if append_bytes.len() as u64 > max_total_bytes {
                            return Err(AppError::other(format!(
                                "content too large ({} bytes)",
                                append_bytes.len()
                            )));
                        }
                        fs_util::atomic_write_sync(&path, &append_bytes)?;
                        Ok(false)
                    }
                    Err(e) => Err(AppError::Io(e)),
                }
            })
            .await
            .map_err(|e| AppError::other(format!("append_file join failed: {e}")))?
        }

        async fn compare_and_replace(
            &self,
            abs_path: &str,
            expected_sha256: &str,
            new_bytes: &[u8],
        ) -> AppResult<()> {
            let path = fs_util::resolve_in_workspace(&self.require_root()?, abs_path)?;
            let lock = fs_util::file_lock(&path);
            let _guard = lock.lock().await;
            let expected = expected_sha256.to_string();
            let replacement = new_bytes.to_vec();
            let rel = self.display_relative(abs_path);
            tokio::task::spawn_blocking(move || -> AppResult<()> {
                let current = std::fs::read(&path)?;
                if crate::util::sha256_hex(&current) != expected {
                    return Err(AppError::conflict(format!(
                        "file {rel} was modified concurrently; re-read before editing"
                    )));
                }
                fs_util::atomic_write_sync(&path, &replacement)
            })
            .await
            .map_err(|e| AppError::other(format!("compare_and_replace join failed: {e}")))?
        }

        async fn list_dir(&self, abs_dir: &str) -> AppResult<Vec<String>> {
            let resolved = fs_util::resolve_in_workspace(&self.require_root()?, abs_dir)?;
            tokio::task::spawn_blocking(move || {
                if !resolved.exists() {
                    return Err(AppError::other(format!(
                        "path {} does not exist",
                        crate::tools::file_uri_str(&resolved.to_string_lossy())
                    )));
                }
                if !resolved.is_dir() {
                    return Err(AppError::other(format!(
                        "path {} is not a directory",
                        crate::tools::file_uri_str(&resolved.to_string_lossy())
                    )));
                }
                let entries = std::fs::read_dir(&resolved)
                    .map_err(|e| AppError::other(format!("Failed to read directory: {e}")))?;

                // Bound directory traversal directly during iteration to avoid unbounded memory
                // on huge directories.
                let mut lines: Vec<String> = Vec::with_capacity(256);
                let mut truncated = false;
                for entry in entries.filter_map(Result::ok) {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
                    if is_dir && config::SKIP_DIRS.contains(&name.as_str()) {
                        continue;
                    }
                    if lines.len() >= config::MAX_DIR_ENTRIES {
                        truncated = true;
                        break;
                    }
                    if is_dir {
                        lines.push(format!("{name}/"));
                    } else {
                        lines.push(name);
                    }
                }
                lines.sort();
                if truncated {
                    lines.push("... (truncated, too many entries)".to_string());
                }
                Ok(lines)
            })
            .await
            .map_err(|e| AppError::other(format!("list_dir task failed: {e}")))?
        }

        async fn search_workspace(
            &self,
            abs_path: &str,
            query: &str,
            max_hits: usize,
        ) -> AppResult<String> {
            let root = self.require_root()?;
            let search_path = fs_util::resolve_in_workspace(&root, abs_path)?;
            let query = query.to_string();
            tokio::task::spawn_blocking(move || search_text(&root, &search_path, &query, max_hits))
                .await
                .map_err(|e| AppError::other(format!("search task failed: {e}")))?
        }

        async fn execute_bash(
            &self,
            command: &str,
            cwd: &str,
            wait_ms: u64,
            timeout_secs: u64,
            run_id: &str,
        ) -> AppResult<CommandResult> {
            let root = self.require_root()?;
            let cwd_path = fs_util::resolve_in_workspace(&root, cwd)?;
            if !cwd_path.is_dir() {
                return Err(AppError::other(format!(
                    "cwd is not a directory: {}",
                    cwd_path.display()
                )));
            }
            let (task_id, done) = self.command_manager.spawn_task(
                command,
                &cwd_path,
                run_id,
                false,
                timeout_secs,
            );
            let notified = done.notified();
            tokio::pin!(notified);
            if tokio::time::timeout(Duration::from_millis(wait_ms), notified)
                .await
                .is_err()
            {
                self.command_manager.mark_background(&task_id);
                let partial = self.command_manager.get_status(&task_id);
                return Ok(CommandResult {
                    status: CommandStatus::Running,
                    exit_code: None,
                    stdout: partial.as_ref().map(|s| s.stdout.clone()).unwrap_or_default(),
                    stderr: partial.as_ref().map(|s| s.stderr.clone()).unwrap_or_default(),
                    background_task_id: Some(task_id),
                });
            }
            let status = self
                .command_manager
                .get_status(&task_id)
                .ok_or_else(|| AppError::other("command task disappeared unexpectedly"))?;
            Ok(CommandResult {
                status: status.status,
                exit_code: status.exit_code,
                stdout: status.stdout,
                stderr: status.stderr,
                background_task_id: None,
            })
        }

        async fn get_command_status(&self, task_id: &str) -> AppResult<CommandTaskStatus> {
            self.command_manager
                .get_status(task_id)
                .ok_or_else(|| AppError::other(format!("task_id '{task_id}' not found")))
        }

        async fn get_command_tail(
            &self,
            task_id: &str,
            max_lines: usize,
            max_bytes: usize,
        ) -> AppResult<CommandTaskStatus> {
            self.command_manager
                .get_tail(task_id, max_lines, max_bytes)
                .ok_or_else(|| AppError::other(format!("task_id '{task_id}' not found")))
        }

        async fn stop_command(&self, task_id: &str) -> AppResult<bool> {
            Ok(self.command_manager.kill_task(task_id))
        }

        async fn cancel_run_commands(&self, run_id: &str) {
            self.command_manager.kill_for_run(run_id);
        }

        async fn cleanup_foreground_commands(&self, run_id: &str) {
            self.command_manager.kill_foreground_for_run(run_id);
        }
    }

    fn read_until_capped<R: BufRead>(
        reader: &mut R,
        delim: u8,
        cap: usize,
        buf: &mut Vec<u8>,
    ) -> std::io::Result<usize> {
        let mut total = 0usize;
        while total < cap {
            let available = reader.fill_buf()?;
            if available.is_empty() {
                break;
            }
            let remaining = cap - total;
            let search_len = available.len().min(remaining);
            if let Some(pos) = available[..search_len].iter().position(|&b| b == delim) {
                let take = pos + 1;
                buf.extend_from_slice(&available[..take]);
                reader.consume(take);
                total += take;
                break;
            }
            buf.extend_from_slice(&available[..search_len]);
            reader.consume(search_len);
            total += search_len;
        }
        Ok(total)
    }

    fn discard_until_newline<R: BufRead>(reader: &mut R) -> std::io::Result<()> {
        loop {
            let available = reader.fill_buf()?;
            if available.is_empty() {
                break;
            }
            if let Some(pos) = available.iter().position(|&b| b == b'\n') {
                reader.consume(pos + 1);
                break;
            }
            let n = available.len();
            reader.consume(n);
        }
        Ok(())
    }

    /// Parallel workspace search with thread-local hit accumulation and deterministic post-merge
    /// sorting (no lock contention per matching line).
    fn search_text(
        root: &Path,
        search_path: &Path,
        query: &str,
        max_hits: usize,
    ) -> AppResult<String> {
        let matcher = grep_regex::RegexMatcherBuilder::new()
            .case_insensitive(true)
            .build(query)
            .map_err(|e| AppError::other(format!("invalid search pattern: {e}")))?;

        let shared_batches: Arc<Mutex<Vec<Vec<(String, u64, String)>>>> =
            Arc::new(Mutex::new(Vec::new()));
        let hit_count = Arc::new(AtomicUsize::new(0));
        let char_count = Arc::new(AtomicUsize::new(0));
        let truncated = Arc::new(AtomicBool::new(false));
        let matcher = Arc::new(matcher);

        struct WorkerFlush {
            local: Vec<(String, u64, String)>,
            shared: Arc<Mutex<Vec<Vec<(String, u64, String)>>>>,
        }
        impl Drop for WorkerFlush {
            fn drop(&mut self) {
                if !self.local.is_empty() {
                    self.shared.lock().push(std::mem::take(&mut self.local));
                }
            }
        }

        fs_util::workspace_walker(search_path)
            .build_parallel()
            .run(|| {
                let matcher = matcher.clone();
                let hit_count = hit_count.clone();
                let char_count = char_count.clone();
                let truncated = truncated.clone();
                let mut flush = WorkerFlush {
                    local: Vec::new(),
                    shared: shared_batches.clone(),
                };
                let mut searcher = grep_searcher::SearcherBuilder::new()
                    .binary_detection(grep_searcher::BinaryDetection::quit(b'\x00'))
                    .line_number(true)
                    .build();

                Box::new(move |entry| {
                    if hit_count.load(Ordering::Relaxed) >= max_hits
                        || char_count.load(Ordering::Relaxed) >= config::MAX_SEARCH_OUTPUT_CHARS
                    {
                        truncated.store(true, Ordering::Relaxed);
                        return WalkState::Quit;
                    }
                    let Ok(entry) = entry else {
                        return WalkState::Continue;
                    };
                    if !entry.file_type().map(|ft| ft.is_file()).unwrap_or(false)
                        || entry
                            .metadata()
                            .map(|metadata| metadata.len() > config::MAX_SEARCHABLE_FILE_BYTES)
                            .unwrap_or(true)
                    {
                        return WalkState::Continue;
                    }

                    let file_path = entry.path().to_path_buf();
                    let rel_path = fs_util::display_relative(root, &file_path);
                    let mut file_hits: Vec<(String, u64, String)> = Vec::new();
                    let hit_ref = hit_count.clone();
                    let char_ref = char_count.clone();
                    let trunc_ref = truncated.clone();

                    let sink = grep_searcher::sinks::UTF8(|line_num, line| {
                        let prev_hits = hit_ref.fetch_add(1, Ordering::Relaxed);
                        if prev_hits >= max_hits {
                            trunc_ref.store(true, Ordering::Relaxed);
                            return Ok(false);
                        }
                        let trimmed = line.trim();
                        let shown =
                            crate::util::truncate_chars(trimmed, config::MAX_SEARCH_LINE_CHARS);
                        let suffix = if shown.len() < trimmed.len() {
                            " …"
                        } else {
                            ""
                        };
                        let output = format!("{rel_path}:{line_num}: {shown}{suffix}");
                        let added = output.chars().count() + 1;
                        let prev_chars = char_ref.fetch_add(added, Ordering::Relaxed);
                        if prev_chars + added > config::MAX_SEARCH_OUTPUT_CHARS {
                            trunc_ref.store(true, Ordering::Relaxed);
                            return Ok(false);
                        }
                        file_hits.push((rel_path.clone(), line_num, output));
                        let keep_going = prev_hits + 1 < max_hits
                            && prev_chars + added < config::MAX_SEARCH_OUTPUT_CHARS;
                        if !keep_going {
                            trunc_ref.store(true, Ordering::Relaxed);
                        }
                        Ok(keep_going)
                    });
                    let _ = searcher.search_path(matcher.as_ref(), &file_path, sink);
                    if !file_hits.is_empty() {
                        flush.local.extend(file_hits);
                    }
                    WalkState::Continue
                })
            });

        let mut results: Vec<(String, u64, String)> = shared_batches
            .lock()
            .drain(..)
            .flatten()
            .collect();
        results.sort_by(|left, right| left.0.cmp(&right.0).then(left.1.cmp(&right.1)));
        if results.len() > max_hits {
            results.truncate(max_hits);
            truncated.store(true, Ordering::Relaxed);
        }
        if results.is_empty() {
            Ok(format!("No matches found for pattern: '{query}'"))
        } else {
            let result_count = results.len();
            let mut out = results
                .into_iter()
                .map(|(_, _, line)| line)
                .collect::<Vec<_>>()
                .join("\n");
            if truncated.load(Ordering::Relaxed) || result_count >= max_hits {
                out.push_str("\n\n[results limited; narrow the pattern or pass path to search a subdirectory]");
            }
            Ok(out)
        }
    }
}
