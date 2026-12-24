use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use chrono::{DateTime, SecondsFormat, Utc};
use ignore::overrides::OverrideBuilder;
use ignore::{DirEntry, WalkBuilder, WalkState};
use orch_protocol::{
    COMMAND_FOREGROUND_TIMEOUT_MS, DirEntryDto, FileContentResponseDto, FileSearchMatchDto,
    MAX_ATTACHMENT_SOURCE_BYTES, MAX_DIR_ENTRIES, MAX_SEARCH_RESULTS, MAX_TEXT_FILE_BYTES, OrchError,
    OrchResult,
    SKIP_DIRS, SafeRelPath, classify_viewer_kind, is_vision_mime,
};
use regex::{Regex, RegexBuilder};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{ChildStdin, Command};
use tokio::sync::Mutex as AsyncMutex;

use crate::FileWrittenCallback;
use crate::shared::{
    BgCommandRegistry, MAX_VISION_IMAGE_BYTES, apply_exact_replacement, apply_multi_replacements,
    detect_mime_type, exit_code_of, is_binary_buffer, is_binary_file, lock,
    merge_file_and_content_search, resolve_command_status, slice_text_lines, sort_dir_entries,
};
use crate::types::{
    CommandStatusResult, FileEditSpec, ListDirResult, ReadFileBytesResult, RunCommandResult,
    SearchFilesResult, ViewFileResult, WriteFileResult,
};

const LOCAL_OWNER_KEY: &str = "local";
const KILL_GRACE: Duration = Duration::from_secs(2);

#[derive(Debug)]
pub struct LocalCommandMeta {
    pid: Option<u32>,
    stdin: Arc<AsyncMutex<Option<ChildStdin>>>,
}

/// Background commands started by the desktop agent, shared across workspaces.
#[derive(Debug, Default)]
pub struct LocalExecRegistry {
    registry: BgCommandRegistry<LocalCommandMeta>,
}

impl LocalExecRegistry {
    /// Kills every tracked command that is still running (app shutdown).
    pub fn kill_all(&self) {
        for entry in self.registry.drain() {
            if entry.exit_code().is_none()
                && let Some(pid) = entry.with_meta(|m| m.pid)
            {
                kill_process_tree(pid, true);
            }
        }
    }
}

#[cfg(unix)]
fn kill_process_tree(pid: u32, force: bool) {
    let signal = if force { "KILL" } else { "TERM" };
    let _ = std::process::Command::new("kill")
        .args(["-s", signal, "--", &format!("-{pid}")])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(windows)]
fn kill_process_tree(pid: u32, _force: bool) {
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .status();
}

/// Shell used for agent commands: PowerShell on Windows, the user's login shell elsewhere.
#[cfg(windows)]
fn shell_command(command: &str) -> Command {
    let mut c = Command::new("powershell.exe");
    c.args(["-NoLogo", "-NoProfile", "-Command", command]);
    c.creation_flags(CREATE_NO_WINDOW);
    c
}

/// Shell used for agent commands: PowerShell on Windows, the user's login shell elsewhere.
#[cfg(not(windows))]
fn shell_command(command: &str) -> Command {
    let mut c = Command::new(user_shell());
    c.args(["-lc", command]);
    c
}

/// The user's login shell on Unix (`$SHELL`, else the platform default).
#[must_use]
pub fn user_shell() -> String {
    std::env::var("SHELL").unwrap_or_else(|_| {
        if cfg!(target_os = "macos") {
            "/bin/zsh".to_string()
        } else {
            "/bin/bash".to_string()
        }
    })
}

#[must_use]
pub fn local_shell_description() -> String {
    if cfg!(windows) {
        "Windows, commands run in Windows PowerShell (powershell.exe -NoProfile -Command); use PowerShell syntax".to_string()
    } else if cfg!(target_os = "macos") {
        format!("macOS, commands run via `{} -lc`", user_shell())
    } else {
        format!("Linux, commands run via `{} -lc`", user_shell())
    }
}

pub async fn init_local_git_repo(dir: &Path) -> OrchResult<()> {
    let mut cmd = Command::new("git");
    cmd.args(["init", "-q"])
        .current_dir(dir)
        .stdin(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let status = cmd
        .status()
        .await
        .map_err(|e| OrchError::internal(format!("Failed to run git init: {e}")))?;
    if !status.success() {
        return Err(OrchError::internal("git init exited with non-zero status"));
    }
    Ok(())
}

#[derive(Clone)]
pub struct LocalExecDriver {
    cwd: PathBuf,
    pub workspace_uri: String,
    registry: Arc<LocalExecRegistry>,
    on_file_written: FileWrittenCallback,
}

impl std::fmt::Debug for LocalExecDriver {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LocalExecDriver")
            .field("cwd", &self.cwd)
            .field("workspace_uri", &self.workspace_uri)
            .finish_non_exhaustive()
    }
}

impl LocalExecDriver {
    pub fn new(
        root_dir: &Path,
        workspace_uri: impl Into<String>,
        registry: Arc<LocalExecRegistry>,
        on_file_written: FileWrittenCallback,
    ) -> OrchResult<Self> {
        std::fs::create_dir_all(root_dir).map_err(|e| {
            OrchError::internal(format!(
                "Failed to create workspace directory {}: {e}",
                root_dir.display()
            ))
        })?;
        let cwd = dunce::canonicalize(root_dir).map_err(|e| {
            OrchError::internal(format!(
                "Failed to resolve workspace directory {}: {e}",
                root_dir.display()
            ))
        })?;
        Ok(Self {
            cwd,
            workspace_uri: workspace_uri.into(),
            registry,
            on_file_written,
        })
    }

    #[must_use]
    pub fn cwd(&self) -> &Path {
        &self.cwd
    }

    async fn resolve(&self, raw: &str) -> OrchResult<(PathBuf, SafeRelPath)> {
        let rel = SafeRelPath::parse(&self.cwd, raw)?;
        let full = rel.to_path_buf(&self.cwd);
        assert_no_symlink_escape(&self.cwd, &full).await?;
        Ok((full, rel))
    }

    async fn regular_file_size(full_path: &Path, display: &str) -> OrchResult<usize> {
        let meta = tokio::fs::metadata(full_path)
            .await
            .map_err(|_| OrchError::not_found(format!("File not found: {display}")))?;
        if !meta.is_file() {
            return Err(OrchError::not_found(format!("File not found: {display}")));
        }
        Ok(usize::try_from(meta.len()).unwrap_or(usize::MAX))
    }

    pub async fn view_file(
        &self,
        file_path: &str,
        start_line: Option<usize>,
        end_line: Option<usize>,
        allow_vision: bool,
    ) -> OrchResult<ViewFileResult> {
        let (full_path, rel) = self.resolve(file_path).await?;
        let size_bytes = Self::regular_file_size(&full_path, file_path).await?;
        let bytes = read_bounded(&full_path, MAX_TEXT_FILE_BYTES.max(MAX_VISION_IMAGE_BYTES)).await?;
        let rel_path = rel.as_str().to_string();
        let mime = detect_mime_type(&rel_path, &bytes);

        if allow_vision && is_vision_mime(&mime) && size_bytes <= MAX_VISION_IMAGE_BYTES {
            let data_url = format!("data:{mime};base64,{}", BASE64.encode(&bytes));
            return Ok(ViewFileResult::Image {
                path: rel_path,
                mime,
                data_url,
                size_bytes,
            });
        }

        let text_bytes = &bytes[..bytes.len().min(MAX_TEXT_FILE_BYTES)];
        if is_binary_file(&rel_path, &mime, text_bytes, size_bytes) {
            return Ok(ViewFileResult::Binary {
                viewer_kind: classify_viewer_kind(&rel_path, Some(&mime), true),
                path: rel_path,
                mime,
                size_bytes,
            });
        }

        let slice = slice_text_lines(&String::from_utf8_lossy(text_bytes), start_line, end_line);
        Ok(ViewFileResult::Text {
            path: rel_path,
            content: slice.content,
            start_line: slice.start_line,
            end_line: slice.end_line,
            total_lines: slice.total_lines,
            truncated: slice.truncated || size_bytes > MAX_TEXT_FILE_BYTES,
        })
    }

    /// Writes through a temporary sibling and renames, so a crash never leaves a half-written file.
    async fn persist(&self, full_path: &Path, rel: &SafeRelPath, content: &str) -> OrchResult<()> {
        let parent = full_path
            .parent()
            .ok_or_else(|| OrchError::bad_request("Cannot write to the workspace root"))?;
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| OrchError::internal(format!("Failed to create parent directory: {e}")))?;
        assert_no_symlink_escape(&self.cwd, full_path).await?;
        let file_name = full_path
            .file_name()
            .ok_or_else(|| OrchError::bad_request("Cannot write to the workspace root"))?;
        let tmp = parent.join(format!(
            ".{}.orch-{}",
            file_name.to_string_lossy(),
            orch_protocol::new_id("tmp")
        ));
        tokio::fs::write(&tmp, content.as_bytes())
            .await
            .map_err(|e| OrchError::internal(format!("Failed to write {rel}: {e}")))?;
        if let Ok(existing) = tokio::fs::metadata(full_path).await {
            tokio::fs::set_permissions(&tmp, existing.permissions())
                .await
                .map_err(|e| OrchError::internal(format!("Failed to keep permissions of {rel}: {e}")))?;
        }
        if let Err(e) = tokio::fs::rename(&tmp, full_path).await {
            let _ = tokio::fs::remove_file(&tmp).await;
            return Err(OrchError::internal(format!("Failed to write {rel}: {e}")));
        }
        (self.on_file_written)(rel.as_str());
        Ok(())
    }

    pub async fn write_file(&self, file_path: &str, content: &str) -> OrchResult<WriteFileResult> {
        let (full_path, rel) = self.resolve(file_path).await?;
        self.persist(&full_path, &rel, content).await?;
        Ok(WriteFileResult {
            path: rel.as_str().to_string(),
            bytes: content.len(),
        })
    }

    async fn read_text(full_path: &Path, display: &str) -> OrchResult<String> {
        let size = Self::regular_file_size(full_path, display).await?;
        if size > MAX_TEXT_FILE_BYTES {
            return Err(OrchError::bad_request(format!(
                "{display} is larger than {MAX_TEXT_FILE_BYTES} bytes; edit it with run_command instead"
            )));
        }
        let bytes = tokio::fs::read(full_path)
            .await
            .map_err(|e| OrchError::internal(format!("Failed to read {display}: {e}")))?;
        String::from_utf8(bytes)
            .map_err(|_| OrchError::bad_request(format!("{display} is not valid UTF-8 text")))
    }

    pub async fn replace_file_content(
        &self,
        file_path: &str,
        target: &str,
        replacement: &str,
    ) -> OrchResult<String> {
        let (full_path, rel) = self.resolve(file_path).await?;
        let current = Self::read_text(&full_path, file_path).await?;
        let next = apply_exact_replacement(&current, target, replacement, rel.as_str())?;
        self.persist(&full_path, &rel, &next).await?;
        Ok(rel.as_str().to_string())
    }

    pub async fn multi_replace_file_content(
        &self,
        file_path: &str,
        edits: &[FileEditSpec],
    ) -> OrchResult<String> {
        let (full_path, rel) = self.resolve(file_path).await?;
        let current = Self::read_text(&full_path, file_path).await?;
        let next = apply_multi_replacements(&current, edits, rel.as_str())?;
        self.persist(&full_path, &rel, &next).await?;
        Ok(rel.as_str().to_string())
    }

    pub async fn list_dir(
        &self,
        dir: Option<&str>,
        depth: usize,
        max_entries: usize,
    ) -> OrchResult<ListDirResult> {
        let (full_path, _) = self.resolve(dir.unwrap_or(".")).await?;
        if !tokio::fs::metadata(&full_path).await.is_ok_and(|m| m.is_dir()) {
            return Err(OrchError::not_found(format!(
                "Directory not found: {}",
                dir.unwrap_or(".")
            )));
        }
        let root = self.cwd.clone();
        tokio::task::spawn_blocking(move || walk_dir(&root, &full_path, depth, max_entries))
            .await
            .map_err(|e| OrchError::internal(format!("Directory walk failed: {e}")))
    }

    pub async fn search(
        &self,
        query: &str,
        sub_path: Option<&str>,
        is_regex: bool,
        glob: Option<&str>,
    ) -> OrchResult<SearchFilesResult> {
        let needle = query.trim();
        if needle.is_empty() {
            return Err(OrchError::bad_request("Search query must not be empty"));
        }
        let (full_path, _) = self.resolve(sub_path.unwrap_or(".")).await?;
        let pattern = if is_regex {
            needle.to_string()
        } else {
            regex::escape(needle)
        };
        let regex = RegexBuilder::new(&pattern)
            .case_insensitive(true)
            .build()
            .map_err(|e| OrchError::bad_request(format!("Invalid search pattern: {e}")))?;
        let root = self.cwd.clone();
        let glob = glob.map(ToOwned::to_owned);
        tokio::task::spawn_blocking(move || search_sync(&root, &full_path, &regex, glob.as_deref()))
            .await
            .map_err(|e| OrchError::internal(format!("File search failed: {e}")))?
    }

    pub async fn run_command(
        &self,
        command: &str,
        cwd_rel: Option<&str>,
    ) -> OrchResult<RunCommandResult> {
        let (full_cwd, _) = self.resolve(cwd_rel.unwrap_or(".")).await?;
        let (mut reader, writer) = std::io::pipe()
            .map_err(|e| OrchError::internal(format!("Failed to create command pipe: {e}")))?;
        let stderr_writer = writer
            .try_clone()
            .map_err(|e| OrchError::internal(format!("Failed to clone command pipe: {e}")))?;

        let mut cmd = shell_command(command);
        cmd.current_dir(&full_cwd)
            .env("TERM", "xterm-256color")
            .stdin(Stdio::piped())
            .stdout(writer)
            .stderr(stderr_writer);
        #[cfg(unix)]
        cmd.process_group(0);

        let mut child = cmd
            .spawn()
            .map_err(|e| OrchError::internal(format!("Failed to spawn command: {e}")))?;
        // `Command` owns the parent's copies of the pipe writers; drop it so EOF arrives on exit.
        drop(cmd);

        let entry = self.registry.registry.register(
            LOCAL_OWNER_KEY,
            LocalCommandMeta {
                pid: child.id(),
                stdin: Arc::new(AsyncMutex::new(child.stdin.take())),
            },
        );

        let reader_entry = Arc::clone(&entry);
        let reader_task = tokio::task::spawn_blocking(move || {
            let mut buf = [0u8; 8192];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                reader_entry.append_output(&String::from_utf8_lossy(&buf[..n]));
            }
        });

        let wait_entry = Arc::clone(&entry);
        tokio::spawn(async move {
            let code = match child.wait().await {
                Ok(status) => exit_code_of(status),
                Err(err) => {
                    wait_entry.append_output(&format!("\n[failed to wait for process: {err}]\n"));
                    -1
                }
            };
            let _ = reader_task.await;
            wait_entry.mark_exited(code);
        });

        match entry
            .wait_exit(Duration::from_millis(COMMAND_FOREGROUND_TIMEOUT_MS))
            .await
        {
            Some(exit_code) => Ok(RunCommandResult::Exited {
                exit_code,
                output: entry.output(),
            }),
            None => Ok(RunCommandResult::Running {
                command_id: entry.id.clone(),
                output_so_far: entry.output(),
            }),
        }
    }

    pub async fn get_command_status(
        &self,
        command_id: &str,
        wait_secs: u64,
    ) -> OrchResult<CommandStatusResult> {
        let entry = self.registry.registry.get(command_id, LOCAL_OWNER_KEY)?;
        Ok(resolve_command_status(&entry, wait_secs).await)
    }

    pub async fn send_command_input(
        &self,
        command_id: &str,
        input: &str,
        eof: bool,
    ) -> OrchResult<()> {
        let entry = self.registry.registry.get(command_id, LOCAL_OWNER_KEY)?;
        if entry.exit_code().is_some() {
            return Err(OrchError::bad_request(format!(
                "Command {command_id} has already exited"
            )));
        }
        let stdin = entry.with_meta(|m| Arc::clone(&m.stdin));
        let mut slot = stdin.lock().await;
        let pipe = slot.as_mut().ok_or_else(|| {
            OrchError::bad_request(format!("Command {command_id} stdin is closed"))
        })?;
        if !input.is_empty() {
            pipe.write_all(input.as_bytes()).await.map_err(|e| {
                OrchError::internal(format!("Failed to write stdin to {command_id}: {e}"))
            })?;
            pipe.flush()
                .await
                .map_err(|e| OrchError::internal(format!("Failed to flush stdin of {command_id}: {e}")))?;
        }
        if eof {
            *slot = None;
        }
        Ok(())
    }

    pub async fn kill_command(&self, command_id: &str) -> OrchResult<()> {
        let entry = self.registry.registry.get(command_id, LOCAL_OWNER_KEY)?;
        if entry.exit_code().is_some() {
            return Ok(());
        }
        let Some(pid) = entry.with_meta(|m| m.pid) else {
            return Ok(());
        };
        kill_process_tree(pid, false);
        if entry.wait_exit(KILL_GRACE).await.is_none() {
            kill_process_tree(pid, true);
        }
        Ok(())
    }

    pub async fn read_file_bytes(&self, file_path: &str) -> OrchResult<ReadFileBytesResult> {
        let (full_path, rel) = self.resolve(file_path).await?;
        let size = Self::regular_file_size(&full_path, file_path).await?;
        if size > MAX_ATTACHMENT_SOURCE_BYTES {
            return Err(OrchError::payload_too_large(format!(
                "File exceeds max download size of {MAX_ATTACHMENT_SOURCE_BYTES} bytes"
            )));
        }
        let bytes = tokio::fs::read(&full_path)
            .await
            .map_err(|e| OrchError::internal(format!("Failed to read {file_path}: {e}")))?;
        let mime = detect_mime_type(rel.as_str(), &bytes);
        Ok(ReadFileBytesResult { bytes, mime })
    }

    pub async fn read_file_content(&self, file_path: &str) -> OrchResult<FileContentResponseDto> {
        let (full_path, rel) = self.resolve(file_path).await?;
        let size_bytes = Self::regular_file_size(&full_path, file_path).await?;
        let bytes = read_bounded(&full_path, MAX_TEXT_FILE_BYTES).await?;
        let rel_path = rel.as_str().to_string();
        let mime = detect_mime_type(&rel_path, &bytes);
        let binary = is_binary_file(&rel_path, &mime, &bytes, size_bytes);
        Ok(FileContentResponseDto {
            viewer_kind: classify_viewer_kind(&rel_path, Some(&mime), binary),
            content: (!binary).then(|| String::from_utf8_lossy(&bytes).into_owned()),
            truncated: !binary && size_bytes > MAX_TEXT_FILE_BYTES,
            size_bytes: i64::try_from(size_bytes).unwrap_or(i64::MAX),
            path: rel_path,
            mime,
            is_binary: binary,
        })
    }

    /// File-name plus content search for the `/v1/files/search` endpoint.
    pub async fn search_files(&self, query: &str) -> OrchResult<SearchFilesResult> {
        let listed = self.list_dir(None, 8, MAX_DIR_ENTRIES).await?;
        let file_paths: Vec<String> = listed
            .entries
            .into_iter()
            .filter(|e| !e.is_dir)
            .map(|e| e.path)
            .collect();
        let content = self.search(query, None, false, None).await?;
        let (matches, truncated) = merge_file_and_content_search(
            query.trim(),
            &file_paths,
            content.matches,
            content.truncated,
        );
        Ok(SearchFilesResult { matches, truncated })
    }
}

fn skip_entry(ent: &DirEntry) -> bool {
    ent.depth() > 0
        && ent.file_type().is_some_and(|ft| ft.is_dir())
        && SKIP_DIRS.contains(&ent.file_name().to_string_lossy().as_ref())
}

fn walker(target: &Path) -> WalkBuilder {
    let mut builder = WalkBuilder::new(target);
    builder
        .hidden(false)
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|ent| !skip_entry(ent));
    builder
}

fn rel_of(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?.to_string_lossy().replace('\\', "/");
    (!rel.is_empty()).then_some(rel)
}

fn walk_dir(root: &Path, target: &Path, depth: usize, max_entries: usize) -> ListDirResult {
    let mut entries = Vec::new();
    let mut truncated = false;
    for dent in walker(target).max_depth(Some(depth)).build().flatten() {
        if dent.depth() == 0 || dent.path_is_symlink() {
            continue;
        }
        let Some(path) = rel_of(root, dent.path()) else {
            continue;
        };
        if entries.len() >= max_entries {
            truncated = true;
            break;
        }
        let is_dir = dent.file_type().is_some_and(|ft| ft.is_dir());
        let md = dent.metadata().ok();
        entries.push(DirEntryDto {
            name: dent.file_name().to_string_lossy().into_owned(),
            path,
            is_dir,
            size_bytes: if is_dir {
                None
            } else {
                md.as_ref().and_then(|m| i64::try_from(m.len()).ok())
            },
            modified_at: md.and_then(|m| m.modified().ok()).map(|st| {
                DateTime::<Utc>::from(st).to_rfc3339_opts(SecondsFormat::Millis, true)
            }),
        });
    }
    sort_dir_entries(&mut entries);
    ListDirResult { entries, truncated }
}

fn search_sync(
    root: &Path,
    target: &Path,
    regex: &Regex,
    glob: Option<&str>,
) -> OrchResult<SearchFilesResult> {
    let mut builder = walker(target);
    if let Some(g) = glob {
        let mut ov = OverrideBuilder::new(target);
        ov.add(g)
            .map_err(|e| OrchError::bad_request(format!("Invalid search glob: {e}")))?;
        builder.overrides(
            ov.build()
                .map_err(|e| OrchError::bad_request(format!("Invalid search glob: {e}")))?,
        );
    }

    let found: Mutex<Vec<FileSearchMatchDto>> = Mutex::new(Vec::new());
    let stop = AtomicBool::new(false);
    let (matches, truncated) = (&found, &stop);

    builder.build_parallel().run(move || {
        Box::new(move |res| {
            if truncated.load(Ordering::Relaxed) {
                return WalkState::Quit;
            }
            let Ok(dent) = res else {
                return WalkState::Continue;
            };
            if !dent.file_type().is_some_and(|ft| ft.is_file())
                || !dent
                    .metadata()
                    .is_ok_and(|m| m.len() <= MAX_TEXT_FILE_BYTES as u64)
            {
                return WalkState::Continue;
            }
            let Some(rel) = rel_of(root, dent.path()) else {
                return WalkState::Continue;
            };
            let Ok(bytes) = std::fs::read(dent.path()) else {
                return WalkState::Continue;
            };
            if is_binary_buffer(&bytes) {
                return WalkState::Continue;
            }
            let text = String::from_utf8_lossy(&bytes);
            for (idx, line) in text
                .lines()
                .enumerate()
                .filter(|(_, line)| regex.is_match(line))
                .take(10)
            {
                let mut guard = lock(matches);
                if guard.len() >= MAX_SEARCH_RESULTS {
                    truncated.store(true, Ordering::Relaxed);
                    return WalkState::Quit;
                }
                guard.push(FileSearchMatchDto {
                    path: rel.clone(),
                    line: Some(i64::try_from(idx + 1).unwrap_or(i64::MAX)),
                    text: Some(line.chars().take(300).collect()),
                });
            }
            WalkState::Continue
        })
    });

    let mut out = found.into_inner().unwrap_or_else(std::sync::PoisonError::into_inner);
    out.sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.line.cmp(&b.line)));
    Ok(SearchFilesResult {
        matches: out,
        truncated: stop.into_inner(),
    })
}

async fn read_bounded(full_path: &Path, max_bytes: usize) -> OrchResult<Vec<u8>> {
    let file = tokio::fs::File::open(full_path)
        .await
        .map_err(|e| OrchError::internal(format!("Failed to open file: {e}")))?;
    let mut out = Vec::with_capacity(max_bytes.min(64 * 1024));
    file.take(u64::try_from(max_bytes).unwrap_or(u64::MAX))
        .read_to_end(&mut out)
        .await
        .map_err(|e| OrchError::internal(format!("Failed to read file: {e}")))?;
    Ok(out)
}

async fn assert_no_symlink_escape(root: &Path, full_path: &Path) -> OrchResult<()> {
    let rel = full_path
        .strip_prefix(root)
        .map_err(|_| OrchError::bad_request("Path escapes workspace root"))?;
    let mut cursor = root.to_path_buf();
    for seg in rel.components() {
        cursor.push(seg);
        let meta = match tokio::fs::symlink_metadata(&cursor).await {
            Ok(m) => m,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => break,
            Err(err) => return Err(OrchError::internal(format!("Failed to stat path: {err}"))),
        };
        if meta.file_type().is_symlink() {
            let resolved = tokio::fs::canonicalize(&cursor).await.map_err(|_| {
                OrchError::bad_request("Unable to verify symlink target inside workspace")
            })?;
            let resolved = dunce::simplified(&resolved);
            if !resolved.starts_with(root) {
                return Err(OrchError::bad_request("Symlink target escapes workspace root"));
            }
        }
    }
    Ok(())
}
