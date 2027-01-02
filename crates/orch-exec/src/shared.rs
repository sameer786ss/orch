use std::borrow::Cow;
use std::cmp::Ordering;
use std::fmt::Write as _;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use dashmap::DashMap;
use orch_protocol::{
    AUDIO_EXTENSIONS, AttachmentModality, BINARY_EXTENSIONS, DiffLineKind, DirEntryDto,
    FileDiffLineDto, FileDiffResponseDto, FileSearchMatchDto, IMAGE_VIEWER_EXTENSIONS,
    MARKDOWN_EXTENSIONS, MAX_ATTACHMENT_SOURCE_BYTES, MAX_SEARCH_RESULTS, MAX_TEXT_FILE_BYTES,
    ModelModalitiesDto, OrchError, OrchResult, PDF_EXTENSIONS, SKIP_DIRS, VIDEO_EXTENSIONS,
    canonical_mime_essence, classify_attachment_modality, classify_viewer_kind, code_mime_type,
    file_ext, is_text_extension, new_id,
};
use similar::{ChangeTag, TextDiff};
use tokio::sync::watch;
use url::{Host, Url};

use crate::types::{BgCommandState, CommandStatusResult, FileEditSpec, TextSlice, ViewFileResult};

/// Bytes of command output kept from the start and from the end of the stream.
const OUTPUT_HEAD_BYTES: usize = 8 * 1024;
const OUTPUT_TAIL_BYTES: usize = 24 * 1024;
pub const MAX_VIEW_MEDIA_BYTES: usize = MAX_ATTACHMENT_SOURCE_BYTES;
const MAX_VIEW_LINE_CHARS: usize = 2_000;
const DEFAULT_VIEW_LINES: usize = 400;
const BG_COMMAND_RETENTION: Duration = Duration::from_secs(15 * 60);
const BG_COMMAND_MAX_ENTRIES: usize = 200;
const MAX_COMMAND_WAIT_SECS: u64 = 30;

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_documentation()
        || a == 0
        || (a == 100 && (64..=127).contains(&b))
}

fn is_blocked_ipv6(ip: Ipv6Addr) -> bool {
    let first = ip.segments()[0];
    ip.is_loopback()
        || ip.is_unspecified()
        || (first & 0xfe00) == 0xfc00
        || (first & 0xffc0) == 0xfe80
        || ip.to_ipv4_mapped().is_some_and(is_blocked_ipv4)
}

/// Accepts only credential-free `https://` repository URLs on public hosts.
pub fn validate_git_repo_url(raw_url: &str) -> OrchResult<String> {
    let parsed =
        Url::parse(raw_url.trim()).map_err(|_| OrchError::bad_request("Invalid repository URL"))?;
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
    let blocked = match parsed.host() {
        Some(Host::Ipv4(ip)) => is_blocked_ipv4(ip),
        Some(Host::Ipv6(ip)) => is_blocked_ipv6(ip),
        Some(Host::Domain(domain)) => {
            let d = domain.to_ascii_lowercase();
            d == "localhost"
                || d.ends_with(".localhost")
                || d.ends_with(".local")
                || d.ends_with(".internal")
        }
        None => true,
    };
    if blocked {
        return Err(OrchError::bad_request("Repository URL host is not allowed"));
    }
    Ok(parsed.to_string())
}

/// Maps a finished process to an exit code; signal deaths become `128 + signal`.
#[must_use]
pub fn exit_code_of(status: std::process::ExitStatus) -> i32 {
    if let Some(code) = status.code() {
        return code;
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(signal) = status.signal() {
            return 128 + signal;
        }
    }
    -1
}

/// Keeps the first and last bytes of a command's output and counts what was dropped in between.
#[derive(Debug, Default)]
pub struct OutputBuffer {
    head: String,
    tail: String,
    omitted: usize,
}

impl OutputBuffer {
    pub fn push(&mut self, chunk: &str) {
        let mut rest = chunk;
        if self.head.len() < OUTPUT_HEAD_BYTES {
            let take = rest.floor_char_boundary(OUTPUT_HEAD_BYTES - self.head.len());
            self.head.push_str(&rest[..take]);
            rest = &rest[take..];
        }
        if rest.is_empty() {
            return;
        }
        self.tail.push_str(rest);
        // Trim lazily so the amortized cost per chunk stays constant.
        if self.tail.len() > OUTPUT_TAIL_BYTES * 2 {
            let cut = self.tail.ceil_char_boundary(self.tail.len() - OUTPUT_TAIL_BYTES);
            self.omitted += cut;
            self.tail.drain(..cut);
        }
    }

    #[must_use]
    pub fn render(&self) -> String {
        let mut tail = self.tail.as_str();
        let mut omitted = self.omitted;
        if tail.len() > OUTPUT_TAIL_BYTES {
            let cut = tail.ceil_char_boundary(tail.len() - OUTPUT_TAIL_BYTES);
            omitted += cut;
            tail = &tail[cut..];
        }
        if omitted == 0 {
            return format!("{}{tail}", self.head);
        }
        format!("{}\n...[{omitted} bytes omitted]...\n{tail}", self.head)
    }
}

#[derive(Debug)]
struct CommandInner<M> {
    output: OutputBuffer,
    exit_code: Option<i32>,
    exited_at: Option<Instant>,
    meta: M,
}

/// A command whose output and exit status can be polled after the foreground wait ends.
#[derive(Debug)]
pub struct BgCommandEntry<M> {
    pub id: String,
    pub owner_key: String,
    state: Mutex<CommandInner<M>>,
    done: watch::Sender<bool>,
}

impl<M> BgCommandEntry<M> {
    pub fn append_output(&self, chunk: &str) {
        if !chunk.is_empty() {
            lock(&self.state).output.push(chunk);
        }
    }

    pub fn mark_exited(&self, code: i32) {
        {
            let mut state = lock(&self.state);
            if state.exit_code.is_some() {
                return;
            }
            state.exit_code = Some(code);
            state.exited_at = Some(Instant::now());
        }
        self.done.send_replace(true);
    }

    pub fn with_meta<R>(&self, f: impl FnOnce(&mut M) -> R) -> R {
        f(&mut lock(&self.state).meta)
    }

    #[must_use]
    pub fn exit_code(&self) -> Option<i32> {
        lock(&self.state).exit_code
    }

    #[must_use]
    pub fn output(&self) -> String {
        lock(&self.state).output.render()
    }

    fn exited_before(&self, cutoff: Instant) -> bool {
        lock(&self.state).exited_at.is_some_and(|t| t < cutoff)
    }

    /// Waits up to `dur` for the command to exit; returns its exit code if it did.
    pub async fn wait_exit(&self, dur: Duration) -> Option<i32> {
        let mut rx = self.done.subscribe();
        let _ = tokio::time::timeout(dur, rx.wait_for(|done| *done)).await;
        self.exit_code()
    }
}

#[derive(Debug)]
pub struct BgCommandRegistry<M> {
    entries: DashMap<String, Arc<BgCommandEntry<M>>>,
}

impl<M> Default for BgCommandRegistry<M> {
    fn default() -> Self {
        Self {
            entries: DashMap::new(),
        }
    }
}

impl<M> BgCommandRegistry<M> {
    fn prune(&self) {
        if let Some(cutoff) = Instant::now().checked_sub(BG_COMMAND_RETENTION) {
            self.entries.retain(|_, entry| !entry.exited_before(cutoff));
        }
        if self.entries.len() > BG_COMMAND_MAX_ENTRIES {
            let exited: Vec<String> = self
                .entries
                .iter()
                .filter(|e| e.exit_code().is_some())
                .map(|e| e.key().clone())
                .collect();
            for id in exited {
                if self.entries.len() <= BG_COMMAND_MAX_ENTRIES {
                    break;
                }
                self.entries.remove(&id);
            }
        }
    }

    pub fn register(&self, owner_key: &str, meta: M) -> Arc<BgCommandEntry<M>> {
        self.prune();
        let (done, _) = watch::channel(false);
        let entry = Arc::new(BgCommandEntry {
            id: new_id("cmd"),
            owner_key: owner_key.to_string(),
            state: Mutex::new(CommandInner {
                output: OutputBuffer::default(),
                exit_code: None,
                exited_at: None,
                meta,
            }),
            done,
        });
        self.entries.insert(entry.id.clone(), Arc::clone(&entry));
        entry
    }

    pub fn get(&self, command_id: &str, owner_key: &str) -> OrchResult<Arc<BgCommandEntry<M>>> {
        self.entries
            .get(command_id)
            .filter(|e| e.owner_key == owner_key)
            .map(|e| Arc::clone(e.value()))
            .ok_or_else(|| OrchError::not_found(format!("Command not found: {command_id}")))
    }

    pub fn retain(&self, mut keep: impl FnMut(&BgCommandEntry<M>) -> bool) {
        self.entries.retain(|_, entry| keep(entry));
    }

    pub fn drain(&self) -> Vec<Arc<BgCommandEntry<M>>> {
        let all: Vec<_> = self.entries.iter().map(|e| Arc::clone(e.value())).collect();
        self.entries.clear();
        all
    }
}

pub async fn resolve_command_status<M>(
    entry: &BgCommandEntry<M>,
    wait_secs: u64,
) -> CommandStatusResult {
    let exit_code = if wait_secs > 0 {
        entry
            .wait_exit(Duration::from_secs(wait_secs.min(MAX_COMMAND_WAIT_SECS)))
            .await
    } else {
        entry.exit_code()
    };
    CommandStatusResult {
        command_id: entry.id.clone(),
        status: if exit_code.is_some() {
            BgCommandState::Exited
        } else {
            BgCommandState::Running
        },
        exit_code,
        output: entry.output(),
    }
}

#[must_use]
pub fn is_binary_buffer(buf: &[u8]) -> bool {
    buf[..buf.len().min(8192)].contains(&0)
}

fn mime_essence(mime_type: &str) -> String {
    mime_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
}

fn is_text_mime_type(essence: &str) -> bool {
    essence.starts_with("text/")
        || essence == "application/sql"
        || essence == "application/graphql"
        || essence == "application/x-ndjson"
        || ["json", "xml", "javascript", "typescript", "svg", "yaml", "toml"]
            .iter()
            .any(|kind| essence.contains(kind))
}

#[must_use]
pub fn detect_mime_type(file_path: &str, sample: &[u8]) -> String {
    let binary = is_binary_buffer(sample);
    if !binary && let Some(code_mime) = code_mime_type(&file_ext(file_path)) {
        return if code_mime.starts_with("text/") {
            format!("{code_mime}; charset=utf-8")
        } else {
            code_mime.to_string()
        };
    }
    if let Some(guessed) = mime_guess::from_path(file_path).first() {
        let essence = guessed.essence_str();
        if !binary || !is_text_mime_type(essence) {
            return essence.to_string();
        }
    }
    if binary {
        "application/octet-stream".to_string()
    } else {
        "text/plain; charset=utf-8".to_string()
    }
}

#[must_use]
pub fn is_binary_file(file_path: &str, mime_type: &str, sample: &[u8], size_bytes: usize) -> bool {
    if size_bytes == 0 {
        return false;
    }
    if is_binary_buffer(sample) {
        return true;
    }
    let ext = file_ext(file_path);
    let ext = ext.as_str();
    if is_text_extension(ext) || MARKDOWN_EXTENSIONS.contains(&ext) {
        return false;
    }
    if BINARY_EXTENSIONS.contains(&ext)
        || VIDEO_EXTENSIONS.contains(&ext)
        || AUDIO_EXTENSIONS.contains(&ext)
        || PDF_EXTENSIONS.contains(&ext)
        || (IMAGE_VIEWER_EXTENSIONS.contains(&ext) && ext != "svg")
    {
        return true;
    }
    let essence = mime_essence(mime_type);
    if is_text_mime_type(&essence) {
        return false;
    }
    ["image/", "video/", "audio/", "font/"]
        .iter()
        .any(|p| essence.starts_with(p))
        || essence == "application/pdf"
        || essence == "application/octet-stream"
}

/// Directories first, then by path, compared per component so nested trees stay grouped.
pub fn sort_dir_entries(entries: &mut [DirEntryDto]) {
    entries.sort_by(|a, b| {
        let mut ac = a.path.split('/');
        let mut bc = b.path.split('/');
        loop {
            match (ac.next(), bc.next()) {
                (Some(x), Some(y)) if x == y => {}
                (Some(x), Some(y)) => {
                    let a_dir = a.is_dir || ac.clone().next().is_some();
                    let b_dir = b.is_dir || bc.clone().next().is_some();
                    return match (a_dir, b_dir) {
                        (true, false) => Ordering::Less,
                        (false, true) => Ordering::Greater,
                        _ => x.cmp(y),
                    };
                }
                (None, Some(_)) => return Ordering::Less,
                (Some(_), None) => return Ordering::Greater,
                (None, None) => return Ordering::Equal,
            }
        }
    });
}

/// Compact listing for the model: one entry per line, directories suffixed with `/`.
#[must_use]
pub fn format_dir_listing(entries: &[DirEntryDto], truncated: bool) -> String {
    let mut out = String::with_capacity(entries.len() * 32);
    for e in entries {
        if e.is_dir {
            let _ = writeln!(out, "{}/", e.path);
        } else if let Some(size) = e.size_bytes {
            let _ = writeln!(out, "{} ({size} B)", e.path);
        } else {
            let _ = writeln!(out, "{}", e.path);
        }
    }
    if truncated {
        out.push_str("...[listing truncated; list a subdirectory for more]\n");
    }
    if out.is_empty() {
        out.push_str("(empty)\n");
    }
    out
}

#[must_use]
pub fn slice_text_lines(raw_text: &str, start_line: Option<usize>, end_line: Option<usize>) -> TextSlice {
    let lines: Vec<&str> = raw_text.lines().collect();
    let total_lines = lines.len();
    let start = start_line.unwrap_or(1).max(1);
    let requested_end = end_line.unwrap_or(start.saturating_add(DEFAULT_VIEW_LINES - 1));
    let end = requested_end.min(total_lines);

    let mut content = String::new();
    if start <= end {
        for (idx, line) in lines[start - 1..end].iter().enumerate() {
            let number = start + idx;
            if line.chars().count() > MAX_VIEW_LINE_CHARS {
                let cut: String = line.chars().take(MAX_VIEW_LINE_CHARS).collect();
                let _ = writeln!(content, "{number}: {cut}...[line truncated]");
            } else {
                let _ = writeln!(content, "{number}: {line}");
            }
        }
    }
    TextSlice {
        content,
        start_line: start,
        end_line: end.max(start.saturating_sub(1)),
        total_lines,
        truncated: end_line.is_none() && end < total_lines,
    }
}

/// Converts raw bounded workspace bytes into a text, multimodal media (image/PDF), or binary result.
#[must_use]
pub fn build_view_file_result(
    rel_path: String,
    bytes: &[u8],
    size_bytes: usize,
    start_line: Option<usize>,
    end_line: Option<usize>,
    modalities: ModelModalitiesDto,
) -> ViewFileResult {
    let mime = detect_mime_type(&rel_path, bytes);
    let essence = canonical_mime_essence(&mime);
    let tool_modality = match classify_attachment_modality(&rel_path, &essence) {
        Some(AttachmentModality::Image) if modalities.image => Some(AttachmentModality::Image),
        Some(AttachmentModality::File) if modalities.file => Some(AttachmentModality::File),
        _ => None,
    };
    if let Some(modality) = tool_modality
        && size_bytes <= MAX_VIEW_MEDIA_BYTES
        && bytes.len() == size_bytes
    {
        let data_url = format!("data:{essence};base64,{}", BASE64.encode(bytes));
        return ViewFileResult::Media {
            path: rel_path,
            mime: essence,
            modality,
            data_url,
            size_bytes,
        };
    }

    let text_bytes = &bytes[..bytes.len().min(MAX_TEXT_FILE_BYTES)];
    if is_binary_file(&rel_path, &mime, text_bytes, size_bytes) {
        return ViewFileResult::Binary {
            viewer_kind: classify_viewer_kind(&rel_path, Some(&mime), true),
            path: rel_path,
            mime,
            size_bytes,
        };
    }

    let slice = slice_text_lines(&String::from_utf8_lossy(text_bytes), start_line, end_line);
    ViewFileResult::Text {
        path: rel_path,
        content: slice.content,
        start_line: slice.start_line,
        end_line: slice.end_line,
        total_lines: slice.total_lines,
        truncated: slice.truncated || size_bytes > MAX_TEXT_FILE_BYTES,
    }
}

/// Matches the model's `\n` line endings to a CRLF file before an exact replacement.
fn align_line_endings<'a>(source: &str, text: &'a str) -> Cow<'a, str> {
    if source.contains("\r\n") && text.contains('\n') && !text.contains("\r\n") {
        Cow::Owned(text.replace('\n', "\r\n"))
    } else {
        Cow::Borrowed(text)
    }
}

fn locate_unique(source: &str, target: &str, label: &str, file_path: &str) -> OrchResult<usize> {
    if target.is_empty() {
        return Err(OrchError::bad_request(format!("{label} target must not be empty")));
    }
    let start = source
        .find(target)
        .ok_or_else(|| OrchError::bad_request(format!("{label} target not found in {file_path}")))?;
    if source[start + target.len()..].contains(target) {
        return Err(OrchError::bad_request(format!(
            "{label} target matched multiple locations in {file_path}; include more surrounding context"
        )));
    }
    Ok(start)
}

/// Applies non-overlapping edits, each located uniquely in the original source.
pub fn apply_file_edits(
    source: &str,
    edits: &[FileEditSpec],
    file_path: &str,
) -> OrchResult<String> {
    if edits.is_empty() {
        return Err(OrchError::bad_request("edits array must not be empty"));
    }
    let mut ranges: Vec<(usize, usize, Cow<'_, str>)> = Vec::with_capacity(edits.len());
    for (idx, edit) in edits.iter().enumerate() {
        let label = if edits.len() == 1 {
            "Replacement".to_string()
        } else {
            format!("Edit #{}", idx + 1)
        };
        let target = align_line_endings(source, &edit.target);
        let start = locate_unique(source, &target, &label, file_path)?;
        ranges.push((
            start,
            start + target.len(),
            align_line_endings(source, &edit.replacement),
        ));
    }
    ranges.sort_by_key(|(start, _, _)| *start);
    if ranges.windows(2).any(|pair| pair[1].0 < pair[0].1) {
        return Err(OrchError::bad_request(format!(
            "Overlapping edits detected in {file_path}"
        )));
    }
    let mut out = String::with_capacity(source.len());
    let mut cursor = 0usize;
    for (start, end, replacement) in &ranges {
        out.push_str(&source[cursor..*start]);
        out.push_str(replacement);
        cursor = *end;
    }
    out.push_str(&source[cursor..]);
    Ok(out)
}

#[must_use]
pub fn compute_line_stats(before: &str, after: &str) -> (u32, u32) {
    let diff = TextDiff::from_lines(before, after);
    let mut added: u32 = 0;
    let mut removed: u32 = 0;
    for change in diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Insert => added = added.saturating_add(1),
            ChangeTag::Delete => removed = removed.saturating_add(1),
            ChangeTag::Equal => {}
        }
    }
    (added, removed)
}

#[must_use]
pub fn compute_inline_diff(path: &str, before: &str, after: &str) -> FileDiffResponseDto {
    let diff = TextDiff::from_lines(before, after);
    let mut lines_added: u32 = 0;
    let mut lines_removed: u32 = 0;
    let mut lines = Vec::new();

    for change in diff.iter_all_changes() {
        let kind = match change.tag() {
            ChangeTag::Equal => DiffLineKind::Context,
            ChangeTag::Insert => {
                lines_added = lines_added.saturating_add(1);
                DiffLineKind::Added
            }
            ChangeTag::Delete => {
                lines_removed = lines_removed.saturating_add(1);
                DiffLineKind::Removed
            }
        };
        let old_line = change.old_index().and_then(|i| u32::try_from(i + 1).ok());
        let new_line = change.new_index().and_then(|i| u32::try_from(i + 1).ok());
        let content = change.value().trim_end_matches(['\r', '\n']).to_string();
        lines.push(FileDiffLineDto {
            kind,
            old_line,
            new_line,
            content,
        });
    }

    FileDiffResponseDto {
        path: path.to_string(),
        lines_added,
        lines_removed,
        lines,
    }
}

/// `grep` arguments for a case-insensitive recursive search that skips build/VCS directories.
#[must_use]
pub fn build_grep_args(query: &str, target: &str, is_regex: bool, glob: Option<&str>) -> Vec<String> {
    let mut args = vec![
        "-rnHIis".to_string(),
        if is_regex { "-E" } else { "-F" }.to_string(),
        "-m".to_string(),
        "10".to_string(),
    ];
    args.extend(SKIP_DIRS.iter().map(|dir| format!("--exclude-dir={dir}")));
    if let Some(g) = glob {
        args.push(format!("--include={g}"));
    }
    args.push("--".to_string());
    args.push(query.to_string());
    args.push(target.to_string());
    args
}

#[must_use]
pub fn parse_grep_output(stdout: &str, max_results: usize) -> (Vec<FileSearchMatchDto>, bool) {
    let mut matches = Vec::new();
    for raw_line in stdout.lines() {
        let line = raw_line.trim_end_matches('\r');
        let mut parts = line.splitn(3, ':');
        let (Some(raw_path), Some(line_str), Some(text)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let Ok(line_num) = line_str.parse::<i64>() else {
            continue;
        };
        let path = raw_path.strip_prefix("./").unwrap_or(raw_path);
        if path.is_empty() {
            continue;
        }
        if matches.len() >= max_results {
            return (matches, true);
        }
        matches.push(FileSearchMatchDto {
            path: path.to_string(),
            line: Some(line_num),
            text: Some(text.chars().take(300).collect()),
        });
    }
    (matches, false)
}

/// File-name matches first, then content matches, capped at `MAX_SEARCH_RESULTS`.
#[must_use]
pub fn merge_file_and_content_search(
    needle: &str,
    file_paths: &[String],
    content_matches: Vec<FileSearchMatchDto>,
    content_truncated: bool,
) -> (Vec<FileSearchMatchDto>, bool) {
    let lower_needle = needle.to_ascii_lowercase();
    let name_matches = file_paths
        .iter()
        .filter(|rel| rel.to_ascii_lowercase().contains(&lower_needle))
        .map(|rel| FileSearchMatchDto {
            path: rel.clone(),
            line: None,
            text: None,
        });
    let mut matches: Vec<FileSearchMatchDto> = name_matches.chain(content_matches).collect();
    let truncated = content_truncated || matches.len() > MAX_SEARCH_RESULTS;
    matches.truncate(MAX_SEARCH_RESULTS);
    (matches, truncated)
}
