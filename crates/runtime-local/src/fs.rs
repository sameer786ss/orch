use std::collections::HashSet;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, UNIX_EPOCH};

use async_trait::async_trait;
use encoding_rs::UTF_8;
use grep_regex::RegexMatcherBuilder;
use grep_searcher::sinks::UTF8;
use grep_searcher::{BinaryDetection, SearcherBuilder};
use ignore::{WalkBuilder, WalkState};
use moka::sync::Cache;
use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config as MatcherConfig, Matcher, Utf32Str};
use orch_engine::command::{CommandResult, CommandTaskStatus};
use orch_engine::error::{AppError, AppResult};
use orch_engine::traits::{PathStat, ReadRangeResult, WorkspaceRuntime};
use orch_engine::util::truncate_chars;
use orch_protocol::models::{CloudDirListing, CloudFileContent, CloudFileEntry, CloudTreeEntry};
use parking_lot::Mutex;
use path_clean::PathClean;
use tempfile::NamedTempFile;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::sync::Mutex as AsyncMutex;

use crate::commands::CommandManager;

const MAX_SEARCH_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_LINE_BYTES: usize = 64 * 1024;
const MAX_READ_BYTES: u64 = 20 * 1024 * 1024;
const MAX_INDEX_FILES: usize = 25_000;
const MAX_DIR_ENTRIES: usize = 500;
const MAX_TEXT_PREVIEW_BYTES: usize = 2 * 1024 * 1024;
const MAX_BINARY_PREVIEW_BYTES: usize = 30 * 1024 * 1024;

pub const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".next",
    "dist",
    "build",
    "__pycache__",
    ".venv",
    "venv",
    ".cache",
];

static FILE_LOCKS: OnceLock<Cache<PathBuf, Arc<AsyncMutex<()>>>> = OnceLock::new();

fn file_locks() -> &'static Cache<PathBuf, Arc<AsyncMutex<()>>> {
    FILE_LOCKS.get_or_init(|| {
        Cache::builder()
            .max_capacity(4096)
            .time_to_idle(Duration::from_secs(600))
            .build()
    })
}

pub fn file_lock(path: &Path) -> Arc<AsyncMutex<()>> {
    file_locks().get_with(path.to_path_buf(), || Arc::new(AsyncMutex::new(())))
}

pub fn workspace_walker(root: &Path, respect_gitignore: bool) -> WalkBuilder {
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .git_ignore(respect_gitignore)
        .git_global(respect_gitignore)
        .git_exclude(respect_gitignore)
        .ignore(respect_gitignore)
        .parents(respect_gitignore)
        .require_git(false)
        .filter_entry(|entry| {
            entry.depth() == 0
                || entry
                    .file_name()
                    .to_str()
                    .is_none_or(|name| !SKIP_DIRS.contains(&name))
        });
    builder
}

fn canonicalize_soft(path: &Path) -> PathBuf {
    let cleaned = path.clean();
    if let Ok(canon) = dunce::canonicalize(&cleaned) {
        return canon;
    }
    let mut existing = cleaned.as_path();
    let mut tail = Vec::new();
    while !existing.exists() {
        if let Some(name) = existing.file_name() {
            tail.push(name.to_os_string());
        }
        match existing.parent() {
            Some(parent) if !parent.as_os_str().is_empty() => existing = parent,
            _ => break,
        }
    }
    let mut base = dunce::canonicalize(existing).unwrap_or_else(|_| existing.to_path_buf());
    for part in tail.into_iter().rev() {
        base.push(part);
    }
    base
}

fn path_within_root(candidate: &Path, root: &Path) -> bool {
    let mut cand_comps = candidate.components();
    for root_comp in root.components() {
        match cand_comps.next() {
            Some(c) if c == root_comp => continue,
            _ => return false,
        }
    }
    true
}

fn expand_tilde(input: &str) -> PathBuf {
    if input == "~" {
        if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
            return PathBuf::from(home);
        }
    } else if let Some(rest) = input.strip_prefix("~/").or_else(|| input.strip_prefix("~\\")) {
        if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
            return PathBuf::from(home).join(rest);
        }
    }
    PathBuf::from(input)
}

pub fn resolve_path(input: &str, workspace: Option<&Path>) -> AppResult<PathBuf> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return workspace
            .map(canonicalize_soft)
            .ok_or_else(|| AppError::other("Path cannot be empty when no workspace is set"));
    }
    let stripped = trimmed.strip_prefix("file://").unwrap_or(trimmed);
    let expanded = expand_tilde(stripped);
    let candidate = if expanded.is_absolute() {
        expanded
    } else if let Some(ws) = workspace {
        ws.join(expanded)
    } else {
        std::env::current_dir()
            .map_err(|e| AppError::other(format!("Failed to get current dir: {e}")))?
            .join(expanded)
    };
    Ok(canonicalize_soft(&candidate))
}

pub fn resolve_in_workspace(input: &str, workspace: Option<&Path>) -> AppResult<PathBuf> {
    let Some(ws) = workspace else {
        return resolve_path(input, None);
    };
    let root = canonicalize_soft(ws);
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed == "." {
        return Ok(root);
    }
    let stripped = trimmed.strip_prefix("file://").unwrap_or(trimmed);
    let expanded = expand_tilde(stripped);
    if !expanded.is_absolute()
        && expanded
            .components()
            .any(|c| matches!(c, Component::Prefix(_) | Component::RootDir))
    {
        return Err(AppError::PathEscapesWorkspace(trimmed.to_string()));
    }
    let candidate = canonicalize_soft(&if expanded.is_absolute() { expanded } else { root.join(expanded) });
    if !path_within_root(&candidate, &root) {
        return Err(AppError::PathEscapesWorkspace(trimmed.to_string()));
    }
    Ok(candidate)
}

pub fn display_relative(path: &Path, workspace: Option<&Path>) -> String {
    if let Some(ws) = workspace {
        let root = canonicalize_soft(ws);
        if let Ok(rel) = path.strip_prefix(&root) {
            let s = rel.to_string_lossy().replace('\\', "/");
            if !s.is_empty() {
                return s;
            }
        }
    }
    path.to_string_lossy().into_owned()
}

pub fn atomic_write_sync(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(parent)?;
    let existing_perms = std::fs::metadata(path).ok().map(|m| m.permissions());
    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    if let Some(perms) = existing_perms {
        let _ = tmp.as_file().set_permissions(perms);
    }
    tmp.persist(path).map_err(|e| e.error)?;
    Ok(())
}

pub async fn atomic_write(path: &Path, bytes: Vec<u8>) -> AppResult<()> {
    let lock = file_lock(path);
    let _guard = lock.lock().await;
    let target = path.to_path_buf();
    tokio::task::spawn_blocking(move || atomic_write_sync(&target, &bytes))
        .await
        .map_err(|e| AppError::other(format!("Write task failed: {e}")))?
        .map_err(|e| AppError::other(format!("Failed to write {}: {e}", path.display())))
}

pub struct LocalWorkspaceRuntime {
    workspace: Option<PathBuf>,
    commands: CommandManager,
}

impl LocalWorkspaceRuntime {
    pub fn new(workspace: Option<PathBuf>, commands: CommandManager) -> Self {
        Self { workspace: workspace.map(|w| canonicalize_soft(&w)), commands }
    }

    pub fn workspace_path(&self) -> Option<&Path> {
        self.workspace.as_deref()
    }

    fn parse_path(&self, abs_path: &str) -> PathBuf {
        PathBuf::from(abs_path)
    }
}

#[async_trait]
impl WorkspaceRuntime for LocalWorkspaceRuntime {
    fn root(&self) -> Option<String> {
        self.workspace.as_ref().map(|p| p.to_string_lossy().into_owned())
    }

    fn resolve_in_workspace(&self, input: &str) -> AppResult<String> {
        resolve_in_workspace(input, self.workspace.as_deref()).map(|p| p.to_string_lossy().into_owned())
    }

    fn display_relative(&self, path: &str) -> String {
        display_relative(Path::new(path), self.workspace.as_deref())
    }

    async fn stat(&self, abs_path: &str) -> AppResult<PathStat> {
        let path = self.parse_path(abs_path);
        match tokio::fs::metadata(&path).await {
            Ok(meta) => {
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
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(PathStat::default()),
            Err(e) => Err(AppError::other(format!("Failed to stat {abs_path}: {e}"))),
        }
    }

    async fn read_bytes(&self, abs_path: &str, max_bytes: Option<u64>) -> AppResult<Vec<u8>> {
        let path = self.parse_path(abs_path);
        let limit = max_bytes.unwrap_or(MAX_READ_BYTES);
        let meta = tokio::fs::metadata(&path)
            .await
            .map_err(|e| AppError::other(format!("Failed to read {abs_path}: {e}")))?;
        if meta.len() > limit {
            return Err(AppError::other(format!(
                "File {} is too large ({} bytes, limit {} bytes)",
                self.display_relative(abs_path),
                meta.len(),
                limit
            )));
        }
        tokio::fs::read(&path)
            .await
            .map_err(|e| AppError::other(format!("Failed to read {abs_path}: {e}")))
    }

    async fn read_range(
        &self,
        abs_path: &str,
        start_line: Option<usize>,
        end_line: Option<usize>,
        max_lines: usize,
        max_chars: usize,
    ) -> AppResult<ReadRangeResult> {
        let path = self.parse_path(abs_path);
        let display = self.display_relative(abs_path);
        let file = tokio::fs::File::open(&path)
            .await
            .map_err(|e| AppError::other(format!("Failed to open {display}: {e}")))?;
        let meta = file.metadata().await.ok();
        let file_size = meta.map(|m| m.len()).unwrap_or(0);
        if file_size > MAX_READ_BYTES {
            return Err(AppError::other(format!(
                "{display} is too large ({file_size} bytes, limit {MAX_READ_BYTES} bytes)"
            )));
        }

        let mut reader = BufReader::new(file);
        let mut sniff = vec![0u8; 4096];
        let sniff_len = reader
            .read(&mut sniff)
            .await
            .map_err(|e| AppError::other(format!("Failed to read {display}: {e}")))?;
        if sniff_len == 0 {
            return Ok(ReadRangeResult {
                start_line: 1,
                end_line: 0,
                total_lines: Some(0),
                content: String::new(),
                has_more: false,
                line_truncated: false,
            });
        }
        if orch_engine::util::looks_binary(&sniff[..sniff_len]) {
            return Err(AppError::other(format!(
                "{display} is a binary file ({file_size} bytes) and cannot be read as text"
            )));
        }

        let file = tokio::fs::File::open(&path)
            .await
            .map_err(|e| AppError::other(format!("Failed to reopen {display}: {e}")))?;
        let mut reader = BufReader::new(file);

        let from = start_line.unwrap_or(1).max(1);
        let max_end_by_cap = from.saturating_add(max_lines.max(1)).saturating_sub(1);
        let requested_to = end_line.map_or(max_end_by_cap, |e| e.max(from).min(max_end_by_cap));

        let mut out = String::new();
        let mut char_count = 0usize;
        let mut line_no = 0usize;
        let mut first_emitted = 0usize;
        let mut last_emitted = 0usize;
        let mut line_truncated = false;
        let mut buf = Vec::new();
        let mut has_more = false;

        loop {
            buf.clear();
            let n = reader
                .read_until(b'\n', &mut buf)
                .await
                .map_err(|e| AppError::other(format!("Failed to read {display}: {e}")))?;
            if n == 0 {
                break;
            }
            line_no += 1;
            if line_no < from {
                continue;
            }
            if line_no > requested_to {
                has_more = true;
                break;
            }
            if buf.ends_with(b"\n") {
                buf.pop();
            }
            if buf.ends_with(b"\r") {
                buf.pop();
            }
            let raw_truncated = buf.len() > MAX_LINE_BYTES;
            let slice = if raw_truncated { &buf[..MAX_LINE_BYTES] } else { &buf[..] };
            let line = String::from_utf8_lossy(slice);
            let prefix = format!("{line_no}: ");
            let prefix_chars = prefix.chars().count();
            let added = usize::from(!out.is_empty()) + prefix_chars + line.chars().count();
            if char_count + added > max_chars {
                if out.is_empty() {
                    let shown = truncate_chars(&line, max_chars.saturating_sub(prefix_chars));
                    out.push_str(&prefix);
                    out.push_str(shown);
                    first_emitted = line_no;
                    last_emitted = line_no;
                    line_truncated = true;
                }
                has_more = true;
                break;
            }
            if raw_truncated {
                line_truncated = true;
            }
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str(&prefix);
            out.push_str(&line);
            char_count += added;
            if first_emitted == 0 {
                first_emitted = line_no;
            }
            last_emitted = line_no;
        }

        Ok(ReadRangeResult {
            start_line: if first_emitted == 0 { from.min(line_no.max(1)) } else { first_emitted },
            end_line: if first_emitted == 0 { line_no } else { last_emitted },
            total_lines: if has_more { None } else { Some(line_no) },
            content: out,
            has_more: has_more || line_truncated,
            line_truncated,
        })
    }

    async fn write_bytes(&self, abs_path: &str, bytes: &[u8]) -> AppResult<()> {
        let path = self.parse_path(abs_path);
        atomic_write(&path, bytes.to_vec()).await
    }

    async fn list_dir(&self, abs_dir: &str) -> AppResult<Vec<String>> {
        let dir = self.parse_path(abs_dir);
        let mut rd = tokio::fs::read_dir(&dir)
            .await
            .map_err(|e| AppError::other(format!("Failed to list {abs_dir}: {e}")))?;
        let mut entries = Vec::new();
        while let Some(entry) = rd
            .next_entry()
            .await
            .map_err(|e| AppError::other(format!("Failed to read dir entry: {e}")))?
        {
            let name = entry.file_name().to_string_lossy().into_owned();
            let is_dir = entry.file_type().await.map(|ft| ft.is_dir()).unwrap_or(false);
            entries.push(if is_dir { format!("{name}/") } else { name });
        }
        entries.sort();
        Ok(entries)
    }

    async fn search_workspace(&self, abs_path: &str, query: &str, max_hits: usize) -> AppResult<String> {
        let search_root = self.parse_path(abs_path);
        let workspace = self.workspace.clone();
        let query = query.to_string();
        let limit = max_hits.max(1);
        tokio::task::spawn_blocking(move || search_text_sync(&search_root, workspace.as_deref(), &query, limit))
            .await
            .map_err(|e| AppError::other(format!("Search task failed: {e}")))?
    }

    async fn execute_bash(
        &self,
        command: &str,
        cwd: &str,
        wait_ms: u64,
        timeout_secs: u64,
        run_id: &str,
    ) -> AppResult<CommandResult> {
        let cwd_path = self.parse_path(cwd);
        self.commands
            .execute(command, &cwd_path, wait_ms, timeout_secs, run_id)
            .await
    }

    async fn get_command_status(&self, task_id: &str) -> AppResult<CommandTaskStatus> {
        self.commands
            .get_status(task_id)
            .ok_or_else(|| AppError::other(format!("Unknown task_id: {task_id}")))
    }

    async fn get_command_tail(
        &self,
        task_id: &str,
        max_lines: usize,
        max_bytes: usize,
    ) -> AppResult<CommandTaskStatus> {
        self.commands
            .get_tail(task_id, max_lines, max_bytes)
            .ok_or_else(|| AppError::other(format!("Unknown task_id: {task_id}")))
    }

    async fn stop_command(&self, task_id: &str) -> AppResult<bool> {
        Ok(self.commands.kill_task(task_id))
    }

    async fn cancel_run_commands(&self, run_id: &str) {
        self.commands.kill_for_run(run_id);
    }

    async fn cleanup_foreground_commands(&self, run_id: &str) {
        self.commands.kill_foreground_for_run(run_id);
    }
}

fn search_text_sync(
    root: &Path,
    workspace: Option<&Path>,
    query: &str,
    max_hits: usize,
) -> AppResult<String> {
    let matcher = RegexMatcherBuilder::new()
        .case_smart(true)
        .build(query)
        .or_else(|_| RegexMatcherBuilder::new().fixed_strings(true).case_smart(true).build(query))
        .map_err(|e| AppError::other(format!("Invalid search pattern: {e}")))?;

    let hits: Arc<Mutex<Vec<(String, u64, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let truncated = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let cap = max_hits.saturating_add(1);

    let walker = workspace_walker(root, true).build_parallel();
    walker.run(|| {
        let matcher = matcher.clone();
        let hits = Arc::clone(&hits);
        let truncated = Arc::clone(&truncated);
        let mut searcher = SearcherBuilder::new()
            .binary_detection(BinaryDetection::quit(0))
            .line_number(true)
            .build();
        Box::new(move |entry| {
            if truncated.load(std::sync::atomic::Ordering::Relaxed) {
                return WalkState::Quit;
            }
            let Ok(entry) = entry else {
                return WalkState::Continue;
            };
            if !entry.file_type().is_some_and(|ft| ft.is_file()) {
                return WalkState::Continue;
            }
            if entry.metadata().is_ok_and(|m| m.len() > MAX_SEARCH_FILE_BYTES) {
                return WalkState::Continue;
            }
            let rel = display_relative(entry.path(), workspace);
            let mut local_hits = Vec::new();
            let _ = searcher.search_path(
                &matcher,
                entry.path(),
                UTF8(|line_no, line| {
                    let trimmed = line.trim_end_matches(['\r', '\n']);
                    let clipped = truncate_chars(trimmed, 300).to_string();
                    local_hits.push((rel.clone(), line_no, clipped));
                    Ok(local_hits.len() < cap)
                }),
            );
            if !local_hits.is_empty() {
                let mut g = hits.lock();
                g.extend(local_hits);
                if g.len() > max_hits {
                    truncated.store(true, std::sync::atomic::Ordering::Relaxed);
                    return WalkState::Quit;
                }
            }
            WalkState::Continue
        })
    });

    let mut all = Arc::try_unwrap(hits).map(|m| m.into_inner()).unwrap_or_else(|a| a.lock().clone());
    all.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let was_truncated = all.len() > max_hits || truncated.load(std::sync::atomic::Ordering::Relaxed);
    all.truncate(max_hits);
    if all.is_empty() {
        return Ok("No matches found.".to_string());
    }
    let mut out = all
        .into_iter()
        .map(|(f, l, line)| format!("{f}:{l}: {line}"))
        .collect::<Vec<_>>()
        .join("\n");
    if was_truncated {
        out.push_str(&format!("\n... (truncated at {max_hits} matches)"));
    }
    Ok(out)
}

#[derive(Clone, Default)]
pub struct FileIndex {
    pub files: Vec<CloudFileEntry>,
    pub truncated: bool,
}

pub fn build_file_index(workspace: &Path) -> FileIndex {
    let root = canonicalize_soft(workspace);
    let mut files = Vec::new();
    let mut truncated = false;
    let mut seen = HashSet::new();
    for entry in workspace_walker(&root, true).build().flatten() {
        if !entry.file_type().is_some_and(|ft| ft.is_file()) {
            continue;
        }
        if files.len() >= MAX_INDEX_FILES {
            truncated = true;
            break;
        }
        let rel = display_relative(entry.path(), Some(&root));
        if seen.insert(rel.clone()) {
            let name = entry
                .path()
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| rel.clone());
            files.push(CloudFileEntry { path: rel, name });
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    FileIndex { files, truncated }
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

pub async fn list_workspace_dir(workspace: &Path, subpath: Option<&str>) -> AppResult<CloudDirListing> {
    let dir = resolve_in_workspace(subpath.unwrap_or(""), Some(workspace))?;
    let root = canonicalize_soft(workspace);
    let mut rd = tokio::fs::read_dir(&dir)
        .await
        .map_err(|e| AppError::not_found(format!("Failed to open directory: {e}")))?;
    let mut entries = Vec::new();
    let mut truncated = false;
    while let Some(entry) = rd
        .next_entry()
        .await
        .map_err(|e| AppError::other(format!("Failed to read dir: {e}")))?
    {
        let name = entry.file_name().to_string_lossy().into_owned();
        if SKIP_DIRS.contains(&name.as_str()) {
            continue;
        }
        let is_dir = entry.file_type().await.map(|ft| ft.is_dir()).unwrap_or(false);
        let rel = display_relative(&entry.path(), Some(&root));
        entries.push(CloudTreeEntry { name, path: rel, is_dir });
        if entries.len() >= MAX_DIR_ENTRIES {
            truncated = true;
            break;
        }
    }
    entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(CloudDirListing { entries, truncated })
}

pub async fn read_text_preview(workspace: &Path, path: &str) -> AppResult<CloudFileContent> {
    let resolved = resolve_in_workspace(path, Some(workspace))?;
    let rel = display_relative(&resolved, Some(workspace));
    let mut file = tokio::fs::File::open(&resolved)
        .await
        .map_err(|e| AppError::not_found(format!("Failed to open {rel}: {e}")))?;
    let meta = file
        .metadata()
        .await
        .map_err(|e| AppError::other(format!("Failed to stat {rel}: {e}")))?;
    if !meta.is_file() {
        return Err(AppError::bad_request(format!("{rel} is not a file")));
    }
    let truncated = meta.len() as usize > MAX_TEXT_PREVIEW_BYTES;
    let mut buf = Vec::with_capacity((meta.len() as usize).min(MAX_TEXT_PREVIEW_BYTES));
    (&mut file)
        .take(MAX_TEXT_PREVIEW_BYTES as u64)
        .read_to_end(&mut buf)
        .await
        .map_err(|e| AppError::other(format!("Failed to read {rel}: {e}")))?;
    if orch_engine::util::looks_binary(&buf) {
        return Err(AppError::bad_request(format!("{rel} is a binary file")));
    }
    let (decoded, _, _) = UTF_8.decode(&buf);
    Ok(CloudFileContent {
        path: rel,
        content: decoded.into_owned(),
        truncated,
    })
}

pub async fn read_binary_preview(workspace: &Path, path: &str) -> AppResult<(Vec<u8>, String)> {
    let resolved = resolve_in_workspace(path, Some(workspace))?;
    let rel = display_relative(&resolved, Some(workspace));
    let meta = tokio::fs::metadata(&resolved)
        .await
        .map_err(|e| AppError::not_found(format!("Failed to stat {rel}: {e}")))?;
    if !meta.is_file() {
        return Err(AppError::bad_request(format!("{rel} is not a file")));
    }
    if meta.len() as usize > MAX_BINARY_PREVIEW_BYTES {
        return Err(AppError::bad_request(format!(
            "{rel} exceeds {} MB preview limit",
            MAX_BINARY_PREVIEW_BYTES / (1024 * 1024)
        )));
    }
    let bytes = tokio::fs::read(&resolved)
        .await
        .map_err(|e| AppError::other(format!("Failed to read {rel}: {e}")))?;
    let mime = mime_guess::from_path(&resolved)
        .first_or_octet_stream()
        .essence_str()
        .to_string();
    Ok((bytes, mime))
}
