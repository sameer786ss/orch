use std::cmp::Ordering;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use dashmap::DashMap;
use orch_protocol::{
    AUDIO_EXTENSIONS, BINARY_EXTENSIONS, IMAGE_VIEWER_EXTENSIONS, MARKDOWN_EXTENSIONS,
    MAX_SEARCH_RESULTS, OrchError, OrchResult, PDF_EXTENSIONS, SKIP_DIRS, VIDEO_EXTENSIONS,
    VISION_MIME_TYPES, code_mime_type, file_ext, is_text_extension,
    DirEntryDto, FileSearchMatchDto,
};
use tokio::sync::Notify;
use url::Url;
use uuid::Uuid;

use crate::types::{BgCommandState, CommandStatusResult, FileEditSpec};

pub const MAX_COMMAND_OUTPUT_CHARS: usize = 120_000;
pub const MAX_VISION_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const BG_COMMAND_RETENTION: Duration = Duration::from_secs(15 * 60);
const BG_COMMAND_MAX_ENTRIES: usize = 200;

pub fn validate_git_repo_url(raw_url: &str) -> OrchResult<String> {
    let trimmed = raw_url.trim();
    let parsed = Url::parse(trimmed).map_err(|_| OrchError::bad_request("Invalid repository URL"))?;
    if parsed.scheme() != "https" {
        return Err(OrchError::bad_request(
            "Only https:// repository URLs are allowed",
        ));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(OrchError::bad_request(
            "Repository URL must not embed credentials",
        ));
    }
    let Some(host_raw) = parsed.host_str() else {
        return Err(OrchError::bad_request("Repository URL host is not allowed"));
    };
    let host = host_raw.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    let is_ipv6 = host.contains(':');
    let blocked_172 = host
        .strip_prefix("172.")
        .and_then(|rest| rest.split('.').next())
        .and_then(|octet| octet.parse::<u8>().ok())
        .is_some_and(|n| (16..=31).contains(&n));

    if host.is_empty()
        || host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host == "0.0.0.0"
        || host.starts_with("127.")
        || host.starts_with("10.")
        || host.starts_with("192.168.")
        || host.starts_with("169.254.")
        || blocked_172
        || (is_ipv6
            && (host == "::1"
                || host == "::"
                || host.starts_with("fc")
                || host.starts_with("fd")
                || host.starts_with("fe80:")
                || host.starts_with("::ffff:")))
    {
        return Err(OrchError::bad_request("Repository URL host is not allowed"));
    }

    Ok(parsed.to_string())
}

#[derive(Debug)]
struct BgCommandInner<M> {
    output: String,
    exited: bool,
    exited_at: Option<Instant>,
    exit_code: Option<i32>,
    meta: M,
}

#[derive(Debug)]
pub struct BgCommandEntry<M> {
    pub id: String,
    pub owner_key: String,
    inner: Mutex<BgCommandInner<M>>,
    done_notify: Notify,
}

impl<M> BgCommandEntry<M> {
    pub fn append_output(&self, chunk: &str) {
        if chunk.is_empty() {
            return;
        }
        if let Ok(mut guard) = self.inner.lock() {
            guard.output = append_bounded_output(&guard.output, chunk);
        }
    }

    pub fn mark_exited(&self, code: i32) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.exited = true;
            guard.exited_at = Some(Instant::now());
            guard.exit_code = Some(code);
        }
        self.done_notify.notify_waiters();
    }

    pub fn with_meta<R>(&self, f: impl FnOnce(&mut M) -> R) -> OrchResult<R> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| OrchError::internal("Command state lock poisoned"))?;
        Ok(f(&mut guard.meta))
    }

    #[must_use]
    pub fn snapshot(&self) -> (bool, Option<i32>, String) {
        match self.inner.lock() {
            Ok(guard) => (guard.exited, guard.exit_code, guard.output.clone()),
            Err(_) => (true, Some(1), String::new()),
        }
    }

    #[must_use]
    pub fn is_exited(&self) -> bool {
        self.inner.lock().is_ok_and(|g| g.exited)
    }

    #[must_use]
    pub fn exited_before(&self, cutoff: Instant) -> bool {
        self.inner
            .lock()
            .is_ok_and(|g| g.exited && g.exited_at.is_some_and(|t| t < cutoff))
    }

    pub async fn wait_timeout(&self, dur: Duration) -> bool {
        if self.is_exited() {
            return true;
        }
        let notified = self.done_notify.notified();
        if self.is_exited() {
            return true;
        }
        let _ = tokio::time::timeout(dur, notified).await;
        self.is_exited()
    }
}

#[derive(Debug)]
pub struct BgCommandRegistry<M> {
    entries: DashMap<String, Arc<BgCommandEntry<M>>>,
}

impl<M> Default for BgCommandRegistry<M> {
    fn default() -> Self {
        Self::new()
    }
}

impl<M> BgCommandRegistry<M> {
    #[must_use]
    pub fn new() -> Self {
        Self {
            entries: DashMap::new(),
        }
    }

    pub fn prune_exited(&self) {
        let now = Instant::now();
        if let Some(cutoff) = now.checked_sub(BG_COMMAND_RETENTION) {
            self.entries.retain(|_, entry| !entry.exited_before(cutoff));
        }
        if self.entries.len() > BG_COMMAND_MAX_ENTRIES {
            let mut exited_ids = Vec::new();
            for item in &self.entries {
                if item.value().is_exited() {
                    exited_ids.push(item.key().clone());
                }
            }
            for id in exited_ids {
                if self.entries.len() <= BG_COMMAND_MAX_ENTRIES {
                    break;
                }
                self.entries.remove(&id);
            }
        }
    }

    pub fn register(
        &self,
        owner_key: impl Into<String>,
        meta: M,
        initial_output: String,
    ) -> Arc<BgCommandEntry<M>> {
        self.prune_exited();
        let id = format!("cmd_{}", Uuid::new_v4().simple());
        let entry = Arc::new(BgCommandEntry {
            id: id.clone(),
            owner_key: owner_key.into(),
            inner: Mutex::new(BgCommandInner {
                output: initial_output,
                exited: false,
                exited_at: None,
                exit_code: None,
                meta,
            }),
            done_notify: Notify::new(),
        });
        self.entries.insert(id, Arc::clone(&entry));
        entry
    }

    pub fn get(&self, command_id: &str, owner_key: &str) -> OrchResult<Arc<BgCommandEntry<M>>> {
        self.prune_exited();
        let Some(entry) = self.entries.get(command_id) else {
            return Err(OrchError::not_found(format!(
                "Command not found: {command_id}"
            )));
        };
        if entry.owner_key != owner_key {
            return Err(OrchError::not_found(format!(
                "Command not found: {command_id}"
            )));
        }
        Ok(Arc::clone(entry.value()))
    }

    pub fn retain(&self, mut keep: impl FnMut(&BgCommandEntry<M>) -> bool) {
        self.entries.retain(|_, entry| keep(entry));
    }

    pub fn iter_entries(&self) -> Vec<Arc<BgCommandEntry<M>>> {
        self.entries.iter().map(|e| Arc::clone(e.value())).collect()
    }

    pub fn clear(&self) {
        self.entries.clear();
    }
}

pub async fn resolve_command_status<M>(
    entry: &BgCommandEntry<M>,
    wait_secs: u64,
) -> CommandStatusResult {
    if !entry.is_exited() && wait_secs > 0 {
        let clamped = wait_secs.min(30);
        entry.wait_timeout(Duration::from_secs(clamped)).await;
    }
    let (exited, exit_code, output) = entry.snapshot();
    CommandStatusResult {
        command_id: entry.id.clone(),
        status: if exited {
            BgCommandState::Exited
        } else {
            BgCommandState::Running
        },
        exit_code,
        output,
    }
}

#[must_use]
pub fn append_bounded_output(current: &str, chunk: &str) -> String {
    let mut next = String::with_capacity(current.len() + chunk.len());
    next.push_str(current);
    next.push_str(chunk);
    if next.len() <= MAX_COMMAND_OUTPUT_CHARS {
        return next;
    }
    let mut start = next.len() - MAX_COMMAND_OUTPUT_CHARS;
    while !next.is_char_boundary(start) {
        start += 1;
    }
    format!("...[truncated earlier output]...\n{}", &next[start..])
}

#[must_use]
pub fn is_binary_buffer(buf: &[u8]) -> bool {
    let sample_len = buf.len().min(8192);
    buf[..sample_len].contains(&0)
}

#[must_use]
pub fn is_text_mime_type(mime_type: &str) -> bool {
    let lower = mime_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    lower.starts_with("text/")
        || lower == "application/sql"
        || lower == "application/graphql"
        || lower == "application/x-ndjson"
        || lower.contains("json")
        || lower.contains("xml")
        || lower.contains("javascript")
        || lower.contains("typescript")
        || lower.contains("svg")
        || lower.contains("yaml")
        || lower.contains("toml")
}

#[must_use]
pub fn is_vision_mime(mime_type: &str) -> bool {
    let lower = mime_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    VISION_MIME_TYPES.contains(&lower.as_str())
}

#[must_use]
pub fn detect_mime_type(file_path: &str, sample: Option<&[u8]>) -> String {
    let sample_is_binary = sample.is_some_and(is_binary_buffer);
    if !sample_is_binary {
        let ext = file_ext(file_path);
        if let Some(code_mime) = code_mime_type(&ext) {
            return if code_mime.starts_with("text/") {
                format!("{code_mime}; charset=utf-8")
            } else {
                code_mime.to_string()
            };
        }
    }
    if let Some(guessed) = mime_guess::from_path(file_path).first() {
        let essence = guessed.essence_str();
        if !sample_is_binary || !is_text_mime_type(essence) {
            return essence.to_string();
        }
    }
    if sample_is_binary {
        "application/octet-stream".to_string()
    } else {
        "text/plain; charset=utf-8".to_string()
    }
}

#[must_use]
pub fn is_binary_file(
    file_path: &str,
    mime_type: &str,
    sample: &[u8],
    size_bytes: usize,
) -> bool {
    if size_bytes == 0 {
        return false;
    }
    if is_binary_buffer(sample) {
        return true;
    }
    let ext = file_ext(file_path);
    let ext_s = ext.as_str();
    if is_text_extension(ext_s) || MARKDOWN_EXTENSIONS.contains(&ext_s) {
        return false;
    }
    if BINARY_EXTENSIONS.contains(&ext_s)
        || VIDEO_EXTENSIONS.contains(&ext_s)
        || AUDIO_EXTENSIONS.contains(&ext_s)
        || PDF_EXTENSIONS.contains(&ext_s)
        || (IMAGE_VIEWER_EXTENSIONS.contains(&ext_s) && ext_s != "svg")
    {
        return true;
    }
    let lower = mime_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if is_text_mime_type(&lower) {
        return false;
    }
    lower.starts_with("image/")
        || lower.starts_with("video/")
        || lower.starts_with("audio/")
        || lower.starts_with("font/")
        || lower == "application/pdf"
        || lower == "application/octet-stream"
}

pub fn sort_dir_entries(entries: &mut [DirEntryDto]) {
    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => Ordering::Less,
        (false, true) => Ordering::Greater,
        _ => a.path.cmp(&b.path),
    });
}

#[must_use]
pub fn slice_text_lines(
    raw_text: &str,
    start_line: Option<usize>,
    end_line: Option<usize>,
) -> (String, usize, usize, usize, bool) {
    let lines: Vec<&str> = raw_text.lines().collect();
    let total_lines = lines.len().max(1);
    let start = start_line.unwrap_or(1).max(1);
    let max_default_lines = 400usize;
    let end = end_line
        .unwrap_or_else(|| start.saturating_add(max_default_lines - 1))
        .min(total_lines);

    if lines.is_empty() {
        return ("1: ".to_string(), 1, 1, 1, false);
    }

    let numbered = if start <= end {
        lines[start - 1..end]
            .iter()
            .enumerate()
            .map(|(idx, line)| format!("{}: {line}", start + idx))
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        String::new()
    };

    (
        numbered,
        start,
        end.max(start),
        total_lines,
        end < total_lines,
    )
}

pub fn apply_exact_replacement(
    source: &str,
    target: &str,
    replacement: &str,
    file_path: &str,
) -> OrchResult<String> {
    if target.is_empty() {
        return Err(OrchError::bad_request(
            "Replacement target must not be empty",
        ));
    }
    let Some(first_idx) = source.find(target) else {
        return Err(OrchError::bad_request(format!(
            "Target text not found in {file_path}"
        )));
    };
    if source[first_idx + target.len()..].contains(target) {
        return Err(OrchError::bad_request(format!(
            "Target text matched multiple locations in {file_path}; include more surrounding context"
        )));
    }
    let mut out = String::with_capacity(source.len() - target.len() + replacement.len());
    out.push_str(&source[..first_idx]);
    out.push_str(replacement);
    out.push_str(&source[first_idx + target.len()..]);
    Ok(out)
}

pub fn apply_multi_replacements(
    source: &str,
    edits: &[FileEditSpec],
    file_path: &str,
) -> OrchResult<String> {
    if edits.is_empty() {
        return Err(OrchError::bad_request("edits array must not be empty"));
    }
    let mut ranges: Vec<(usize, usize, &str)> = Vec::with_capacity(edits.len());
    for (idx, edit) in edits.iter().enumerate() {
        if edit.target.is_empty() {
            return Err(OrchError::bad_request(format!(
                "Edit #{} target must not be empty",
                idx + 1
            )));
        }
        let Some(start) = source.find(&edit.target) else {
            return Err(OrchError::bad_request(format!(
                "Edit #{} target not found in {file_path}",
                idx + 1
            )));
        };
        if source[start + edit.target.len()..].contains(&edit.target) {
            return Err(OrchError::bad_request(format!(
                "Edit #{} target matched multiple locations in {file_path}",
                idx + 1
            )));
        }
        ranges.push((start, start + edit.target.len(), edit.replacement.as_str()));
    }

    ranges.sort_by_key(|(start, _, _)| *start);
    for pair in ranges.windows(2) {
        if pair[1].0 < pair[0].1 {
            return Err(OrchError::bad_request(format!(
                "Overlapping edits detected in {file_path}"
            )));
        }
    }

    let mut out = String::with_capacity(source.len());
    let mut cursor = 0usize;
    for (start, end, replacement) in ranges {
        out.push_str(&source[cursor..start]);
        out.push_str(replacement);
        cursor = end;
    }
    out.push_str(&source[cursor..]);
    Ok(out)
}

#[must_use]
pub fn build_grep_args(
    query: &str,
    target: &str,
    is_regex: bool,
    glob: Option<&str>,
) -> Vec<String> {
    let mut args = vec![
        "-rnHIi".to_string(),
        if is_regex { "-E" } else { "-F" }.to_string(),
        "-m".to_string(),
        "10".to_string(),
    ];
    for dir in SKIP_DIRS {
        args.push(format!("--exclude-dir={dir}"));
    }
    if let Some(g) = glob {
        args.push(format!("--include={g}"));
    }
    args.push("--".to_string());
    args.push(query.to_string());
    args.push(target.to_string());
    args
}

#[must_use]
pub fn parse_grep_output(
    stdout: &str,
    max_results: usize,
    ignored_paths: &HashSet<String>,
) -> (Vec<FileSearchMatchDto>, bool) {
    let mut matches = Vec::new();
    for raw_line in stdout.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        let mut parts = line.splitn(3, ':');
        let (Some(raw_path), Some(line_str), Some(text_raw)) =
            (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let Ok(line_num) = line_str.parse::<i64>() else {
            continue;
        };
        let rel_path = raw_path.replace('\\', "/");
        let rel_path = rel_path.strip_prefix("./").unwrap_or(&rel_path).to_string();
        if rel_path.is_empty() || ignored_paths.contains(&rel_path) {
            continue;
        }
        let text: String = text_raw.chars().take(300).collect();
        matches.push(FileSearchMatchDto {
            path: rel_path,
            line: Some(line_num),
            text: Some(text),
        });
        if matches.len() >= max_results {
            return (matches, true);
        }
    }
    (matches, false)
}

#[must_use]
pub fn merge_file_and_content_search(
    needle: &str,
    file_paths: &[String],
    content_matches: Vec<FileSearchMatchDto>,
    content_truncated: bool,
) -> (Vec<FileSearchMatchDto>, bool) {
    let lower_needle = needle.to_ascii_lowercase();
    let mut matches = Vec::new();

    for rel in file_paths {
        if rel.to_ascii_lowercase().contains(&lower_needle) {
            matches.push(FileSearchMatchDto {
                path: rel.clone(),
                line: None,
                text: None,
            });
            if matches.len() >= MAX_SEARCH_RESULTS {
                return (matches, true);
            }
        }
    }

    for m in content_matches {
        matches.push(m);
        if matches.len() >= MAX_SEARCH_RESULTS {
            return (matches, true);
        }
    }

    (matches, content_truncated)
}
