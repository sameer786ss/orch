use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use chrono::{DateTime, SecondsFormat, Utc};
use ignore::WalkBuilder;
use ignore::overrides::OverrideBuilder;
use orch_protocol::{
    COMMAND_FOREGROUND_TIMEOUT_MS, DirEntryDto, FileContentResponseDto, FileSearchMatchDto,
    MAX_ATTACHMENT_SOURCE_BYTES, MAX_DIR_ENTRIES, MAX_SEARCH_RESULTS, MAX_TEXT_FILE_BYTES,
    OrchError, OrchResult, SKIP_DIRS, SafeRelPath, classify_viewer_kind,
};
use regex::{Regex, RegexBuilder};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStdin, Command};

use crate::shared::{
    BgCommandRegistry, MAX_VISION_IMAGE_BYTES, apply_exact_replacement, apply_multi_replacements,
    detect_mime_type, is_binary_buffer, is_binary_file, is_vision_mime,
    merge_file_and_content_search, resolve_command_status, slice_text_lines, sort_dir_entries,
};
use crate::types::{
    CommandStatusResult, FileEditSpec, ListDirResult, ReadFileBytesResult, RunCommandResult,
    SearchFilesResult, ViewFileResult, WriteFileResult,
};

const LOCAL_OWNER_KEY: &str = "local";

#[derive(Debug)]
pub struct LocalCommandMeta {
    pid: Option<u32>,
    stdin: Option<ChildStdin>,
    child: Option<Child>,
}

#[derive(Debug, Default)]
pub struct LocalExecRegistry {
    registry: BgCommandRegistry<LocalCommandMeta>,
}

impl LocalExecRegistry {
    #[must_use]
    pub fn new() -> Self {
        Self {
            registry: BgCommandRegistry::new(),
        }
    }

    pub fn kill_all(&self) {
        for entry in self.registry.iter_entries() {
            if !entry.is_exited()
                && let Ok(pid_opt) = entry.with_meta(|m| (m.pid, m.child.take()))
            {
                if let Some(pid) = pid_opt.0 {
                    kill_process_tree(pid, true);
                }
                if let Some(mut child) = pid_opt.1 {
                    let _ = child.start_kill();
                }
            }
        }
        self.registry.clear();
    }
}

#[cfg(unix)]
fn kill_process_tree(pid: u32, force: bool) {
    let sig = if force { "KILL" } else { "TERM" };
    let pgid_arg = format!("-{pid}");
    let _ = std::process::Command::new("kill")
        .args(["-s", sig, "--", &pgid_arg])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(not(unix))]
fn kill_process_tree(pid: u32, _force: bool) {
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

fn build_sanitized_env() -> Vec<(String, String)> {
    const BLOCKED: &[&str] = &[
        "SENTRY_DSN",
        "FIREBASE_API_KEY",
        "NODE_OPTIONS",
        "E2B_API_KEY",
        "NVIDIA_API_KEY",
        "GEMINI_API_KEYS",
        "TAVILY_API_KEY",
        "COMPOSIO_API_KEY",
        "ASSEMBLYAI_API_KEY",
        "DATABASE_URL",
        "VAPID_PRIVATE_KEY",
        "ACTION_TOKEN_SECRET",
    ];
    let mut env = vec![("TERM".to_string(), "xterm-256color".to_string())];
    for (k, v) in std::env::vars() {
        let upper = k.to_ascii_uppercase();
        if !BLOCKED.contains(&upper.as_str()) {
            env.push((k, v));
        }
    }
    env
}

pub async fn init_local_git_repo(dir: &Path) -> OrchResult<()> {
    let status = Command::new("git")
        .arg("init")
        .current_dir(dir)
        .status()
        .await
        .map_err(|e| OrchError::internal(format!("Failed to initialize git repo: {e}")))?;
    if !status.success() {
        return Err(OrchError::internal("git init exited with non-zero status"));
    }
    Ok(())
}

pub type FileWrittenCallback = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Clone)]
pub struct LocalExecDriver {
    pub cwd: PathBuf,
    pub workspace_uri: String,
    registry: Arc<LocalExecRegistry>,
    on_file_written: Option<FileWrittenCallback>,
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
        root_dir: impl AsRef<Path>,
        workspace_uri: impl Into<String>,
        registry: Arc<LocalExecRegistry>,
        on_file_written: Option<FileWrittenCallback>,
    ) -> OrchResult<Self> {
        let root = root_dir.as_ref().to_path_buf();
        std::fs::create_dir_all(&root).map_err(|e| {
            OrchError::internal(format!(
                "Failed to create workspace directory {}: {e}",
                root.display()
            ))
        })?;
        let canonical = std::fs::canonicalize(&root).unwrap_or(root);
        Ok(Self {
            cwd: canonical,
            workspace_uri: workspace_uri.into(),
            registry,
            on_file_written,
        })
    }

    async fn resolve_confined_path(&self, raw_rel: &str) -> OrchResult<(PathBuf, String)> {
        let parsed = SafeRelPath::parse(raw_rel)?;
        let full_path = parsed.to_path_buf(&self.cwd);
        assert_no_symlink_escape(&self.cwd, &full_path).await?;
        Ok((full_path, parsed.as_str().to_string()))
    }

    fn emit_file_written(&self, rel_path: &str) {
        if let Some(cb) = &self.on_file_written {
            cb(rel_path);
        }
    }

    pub async fn view_file(
        &self,
        file_path: &str,
        start_line: Option<usize>,
        end_line: Option<usize>,
        allow_vision: bool,
    ) -> OrchResult<ViewFileResult> {
        let (full_path, rel_path) = self.resolve_confined_path(file_path).await?;
        let meta = tokio::fs::metadata(&full_path)
            .await
            .map_err(|_| OrchError::not_found(format!("File not found: {file_path}")))?;
        if !meta.is_file() {
            return Err(OrchError::not_found(format!("File not found: {file_path}")));
        }

        let size_bytes = usize::try_from(meta.len()).unwrap_or(usize::MAX);
        let sample = read_bounded(&full_path, size_bytes.min(8192)).await?;
        let mime = detect_mime_type(&full_path.to_string_lossy(), Some(&sample));

        if allow_vision && is_vision_mime(&mime) && size_bytes <= MAX_VISION_IMAGE_BYTES {
            let all_bytes = tokio::fs::read(&full_path)
                .await
                .map_err(|e| OrchError::internal(format!("Failed to read image: {e}")))?;
            let encoded = BASE64.encode(&all_bytes);
            return Ok(ViewFileResult::Image {
                path: rel_path,
                mime: mime.clone(),
                data_url: format!("data:{mime};base64,{encoded}"),
                size_bytes: all_bytes.len(),
            });
        }

        let bytes = read_bounded(&full_path, MAX_TEXT_FILE_BYTES).await?;
        let binary = is_binary_file(&rel_path, &mime, &bytes, size_bytes);
        if binary {
            return Ok(ViewFileResult::Binary {
                viewer_kind: classify_viewer_kind(&rel_path, Some(&mime), true),
                path: rel_path,
                mime,
                size_bytes,
            });
        }

        let text = String::from_utf8_lossy(&bytes);
        let (content, start, end, total_lines, line_truncated) =
            slice_text_lines(&text, start_line, end_line);
        Ok(ViewFileResult::Text {
            path: rel_path,
            content,
            start_line: start,
            end_line: end,
            total_lines,
            truncated: line_truncated || size_bytes > MAX_TEXT_FILE_BYTES,
        })
    }

    pub async fn write_file(&self, file_path: &str, content: &str) -> OrchResult<WriteFileResult> {
        let (full_path, rel_path) = self.resolve_confined_path(file_path).await?;
        if let Some(parent) = full_path.parent() {
            tokio::fs::create_dir_all(parent).await.map_err(|e| {
                OrchError::internal(format!("Failed to create parent directory: {e}"))
            })?;
        }
        assert_no_symlink_escape(&self.cwd, &full_path).await?;
        tokio::fs::write(&full_path, content.as_bytes())
            .await
            .map_err(|e| OrchError::internal(format!("Failed to write {rel_path}: {e}")))?;
        self.emit_file_written(&rel_path);
        Ok(WriteFileResult {
            path: rel_path,
            bytes: content.len(),
        })
    }

    pub async fn replace_file_content(
        &self,
        file_path: &str,
        target: &str,
        replacement: &str,
    ) -> OrchResult<String> {
        let (full_path, rel_path) = self.resolve_confined_path(file_path).await?;
        let current = tokio::fs::read_to_string(&full_path)
            .await
            .map_err(|_| OrchError::not_found(format!("File not found: {file_path}")))?;
        let next = apply_exact_replacement(&current, target, replacement, &rel_path)?;
        tokio::fs::write(&full_path, next.as_bytes())
            .await
            .map_err(|e| OrchError::internal(format!("Failed to write {rel_path}: {e}")))?;
        self.emit_file_written(&rel_path);
        Ok(rel_path)
    }

    pub async fn multi_replace_file_content(
        &self,
        file_path: &str,
        edits: &[FileEditSpec],
    ) -> OrchResult<String> {
        let (full_path, rel_path) = self.resolve_confined_path(file_path).await?;
        let current = tokio::fs::read_to_string(&full_path)
            .await
            .map_err(|_| OrchError::not_found(format!("File not found: {file_path}")))?;
        let next = apply_multi_replacements(&current, edits, &rel_path)?;
        tokio::fs::write(&full_path, next.as_bytes())
            .await
            .map_err(|e| OrchError::internal(format!("Failed to write {rel_path}: {e}")))?;
        self.emit_file_written(&rel_path);
        Ok(rel_path)
    }

    pub async fn list_dir(&self, dir: Option<&str>, depth: Option<usize>) -> OrchResult<ListDirResult> {
        let raw_dir = dir.unwrap_or(".");
        let (full_path, rel_dir) = self.resolve_confined_path(raw_dir).await?;
        let Ok(meta) = tokio::fs::symlink_metadata(&full_path).await else {
            return Ok(ListDirResult {
                entries: Vec::new(),
                truncated: false,
            });
        };
        if !meta.is_dir() {
            return Ok(ListDirResult {
                entries: Vec::new(),
                truncated: false,
            });
        }

        let max_depth = depth.unwrap_or(if rel_dir != "." { 2 } else { 6 });
        let root_real = self.cwd.clone();

        tokio::task::spawn_blocking(move || {
            let mut entries = Vec::new();
            let mut truncated = false;

            let walker = WalkBuilder::new(&full_path)
                .max_depth(Some(max_depth))
                .hidden(false)
                .git_ignore(true)
                .git_global(false)
                .git_exclude(true)
                .follow_links(false)
                .filter_entry(|ent| {
                    if ent.depth() == 0 {
                        return true;
                    }
                    let name = ent.file_name().to_string_lossy();
                    !SKIP_DIRS.contains(&name.as_ref())
                })
                .build();

            for item in walker {
                let Ok(dent) = item else { continue };
                if dent.depth() == 0 {
                    continue;
                }
                if dent.path_is_symlink() {
                    continue;
                }
                let Ok(rel_os) = dent.path().strip_prefix(&root_real) else {
                    continue;
                };
                let rel = rel_os.to_string_lossy().replace('\\', "/");
                if rel.is_empty() || rel == "." {
                    continue;
                }
                let is_dir = dent.file_type().is_some_and(|ft| ft.is_dir());
                let name = dent.file_name().to_string_lossy().into_owned();
                let md = dent.metadata().ok();
                let size_bytes = if is_dir {
                    None
                } else {
                    md.as_ref().and_then(|m| i64::try_from(m.len()).ok())
                };
                let modified_at = md.and_then(|m| m.modified().ok()).map(|st| {
                    let dt: DateTime<Utc> = st.into();
                    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
                });
                entries.push(DirEntryDto {
                    name,
                    path: rel,
                    is_dir,
                    size_bytes,
                    modified_at,
                });
                if entries.len() >= MAX_DIR_ENTRIES {
                    truncated = true;
                    break;
                }
            }

            sort_dir_entries(&mut entries);
            Ok(ListDirResult { entries, truncated })
        })
        .await
        .map_err(|e| OrchError::internal(format!("Directory walk failed: {e}")))?
    }

    pub async fn search(
        &self,
        query: &str,
        sub_path: Option<&str>,
        is_regex: bool,
        glob: Option<&str>,
    ) -> OrchResult<SearchFilesResult> {
        let needle = query.trim().to_string();
        if needle.is_empty() {
            return Ok(SearchFilesResult {
                matches: Vec::new(),
                truncated: false,
            });
        }
        let (full_path, _) = self.resolve_confined_path(sub_path.unwrap_or(".")).await?;
        if tokio::fs::metadata(&full_path).await.is_err() {
            return Ok(SearchFilesResult {
                matches: Vec::new(),
                truncated: false,
            });
        }

        let pattern_str = if is_regex {
            needle.clone()
        } else {
            regex::escape(&needle)
        };
        let regex = RegexBuilder::new(&pattern_str)
            .case_insensitive(true)
            .build()
            .map_err(|e| OrchError::bad_request(format!("Invalid search pattern: {e}")))?;

        let root_real = self.cwd.clone();
        let glob_owned = glob.map(ToOwned::to_owned);

        tokio::task::spawn_blocking(move || search_sync(&root_real, &full_path, &regex, glob_owned.as_deref()))
            .await
            .map_err(|e| OrchError::internal(format!("File search failed: {e}")))?
    }

    pub async fn run_command(
        &self,
        command: &str,
        cwd_rel: Option<&str>,
        wait_ms: Option<u64>,
    ) -> OrchResult<RunCommandResult> {
        let (full_cwd, _) = self.resolve_confined_path(cwd_rel.unwrap_or(".")).await?;

        let (pipe_reader, pipe_writer) = std::io::pipe()
            .map_err(|e| OrchError::internal(format!("Failed to create command pipe: {e}")))?;
        let stderr_writer = pipe_writer
            .try_clone()
            .map_err(|e| OrchError::internal(format!("Failed to clone command pipe: {e}")))?;

        let mut cmd = if cfg!(windows) {
            let mut c = Command::new("powershell.exe");
            c.args(["-NoProfile", "-Command", command]);
            c
        } else {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string());
            let mut c = Command::new(shell);
            c.args(["-lc", command]);
            c
        };

        cmd.current_dir(&full_cwd)
            .env_clear()
            .envs(build_sanitized_env())
            .stdin(Stdio::piped())
            .stdout(Stdio::from(pipe_writer))
            .stderr(Stdio::from(stderr_writer));

        #[cfg(unix)]
        cmd.process_group(0);

        let mut child = cmd
            .spawn()
            .map_err(|e| OrchError::internal(format!("Failed to spawn command: {e}")))?;

        let pid = child.id();
        let stdin = child.stdin.take();

        let entry = self.registry.registry.register(
            LOCAL_OWNER_KEY,
            LocalCommandMeta {
                pid,
                stdin,
                child: None,
            },
            String::new(),
        );

        let entry_reader = Arc::clone(&entry);
        let reader_handle = tokio::task::spawn_blocking(move || {
            let mut reader = pipe_reader;
            let mut buf = [0u8; 8192];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let text = String::from_utf8_lossy(&buf[..n]);
                entry_reader.append_output(&text);
            }
        });

        let entry_wait = Arc::clone(&entry);
        tokio::spawn(async move {
            let code = match child.wait().await {
                Ok(status) => status.code().unwrap_or(0),
                Err(err) => {
                    entry_wait.append_output(&format!("\n{err}\n"));
                    1
                }
            };
            let _ = reader_handle.await;
            entry_wait.mark_exited(code);
        });

        let wait_dur = Duration::from_millis(wait_ms.unwrap_or(COMMAND_FOREGROUND_TIMEOUT_MS));
        let exited = entry.wait_timeout(wait_dur).await;
        let (_, exit_code, output) = entry.snapshot();

        if exited {
            Ok(RunCommandResult::Exited {
                exit_code: exit_code.unwrap_or(0),
                output,
            })
        } else {
            Ok(RunCommandResult::Running {
                command_id: entry.id.clone(),
                output_so_far: output,
            })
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
        let mut stdin = entry
            .with_meta(|m| m.stdin.take())?
            .ok_or_else(|| {
                OrchError::bad_request(format!("Command {command_id} is not accepting input"))
            })?;

        if !input.is_empty() {
            stdin.write_all(input.as_bytes()).await.map_err(|e| {
                OrchError::internal(format!("Failed to write stdin to {command_id}: {e}"))
            })?;
            let _ = stdin.flush().await;
        }
        if !eof {
            let _ = entry.with_meta(|m| m.stdin = Some(stdin));
        }
        Ok(())
    }

    pub async fn kill_command(&self, command_id: &str) -> OrchResult<()> {
        let entry = self.registry.registry.get(command_id, LOCAL_OWNER_KEY)?;
        if !entry.is_exited()
            && let Some(pid) = entry.with_meta(|m| m.pid)?
        {
            kill_process_tree(pid, false);
            let entry_clone = Arc::clone(&entry);
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(2)).await;
                if !entry_clone.is_exited() {
                    kill_process_tree(pid, true);
                }
            });
        }
        Ok(())
    }

    pub async fn list_files(&self, dir: Option<&str>) -> OrchResult<ListDirResult> {
        let depth = if dir.is_some_and(|d| !d.is_empty() && d != ".") {
            1
        } else {
            8
        };
        self.list_dir(dir, Some(depth)).await
    }

    pub async fn read_file_bytes(&self, file_path: &str) -> OrchResult<ReadFileBytesResult> {
        let (full_path, _) = self.resolve_confined_path(file_path).await?;
        let meta = tokio::fs::metadata(&full_path)
            .await
            .map_err(|_| OrchError::not_found(format!("File not found: {file_path}")))?;
        if !meta.is_file() {
            return Err(OrchError::not_found(format!("File not found: {file_path}")));
        }
        let size = usize::try_from(meta.len()).unwrap_or(usize::MAX);
        if size > MAX_ATTACHMENT_SOURCE_BYTES {
            return Err(OrchError::payload_too_large(format!(
                "File exceeds max download size of {MAX_ATTACHMENT_SOURCE_BYTES} bytes"
            )));
        }
        let bytes = tokio::fs::read(&full_path)
            .await
            .map_err(|e| OrchError::internal(format!("Failed to read {file_path}: {e}")))?;
        let mime = detect_mime_type(&full_path.to_string_lossy(), Some(&bytes));
        Ok(ReadFileBytesResult { bytes, mime })
    }

    pub async fn read_file_content(&self, file_path: &str) -> OrchResult<FileContentResponseDto> {
        let (full_path, rel_path) = self.resolve_confined_path(file_path).await?;
        let meta = tokio::fs::metadata(&full_path)
            .await
            .map_err(|_| OrchError::not_found(format!("File not found: {file_path}")))?;
        if !meta.is_file() {
            return Err(OrchError::not_found(format!("File not found: {file_path}")));
        }
        let size_bytes = usize::try_from(meta.len()).unwrap_or(usize::MAX);
        let bytes = read_bounded(&full_path, MAX_TEXT_FILE_BYTES).await?;
        let truncated = size_bytes > MAX_TEXT_FILE_BYTES;
        let mime = detect_mime_type(&full_path.to_string_lossy(), Some(&bytes));
        let binary = is_binary_file(&rel_path, &mime, &bytes, size_bytes);
        let content = if binary {
            None
        } else {
            Some(String::from_utf8_lossy(&bytes).into_owned())
        };
        Ok(FileContentResponseDto {
            viewer_kind: classify_viewer_kind(&rel_path, Some(&mime), binary),
            path: rel_path,
            mime,
            is_binary: binary,
            content,
            truncated,
            size_bytes: i64::try_from(size_bytes).unwrap_or(i64::MAX),
        })
    }

    pub async fn search_files(&self, query: &str) -> OrchResult<SearchFilesResult> {
        let needle = query.trim();
        if needle.is_empty() {
            return Ok(SearchFilesResult {
                matches: Vec::new(),
                truncated: false,
            });
        }
        let listed = self.list_dir(Some("."), Some(8)).await?;
        let file_paths: Vec<String> = listed
            .entries
            .into_iter()
            .filter(|e| !e.is_dir)
            .map(|e| e.path)
            .collect();
        let content_res = self.search(needle, None, false, None).await?;
        let (matches, truncated) = merge_file_and_content_search(
            needle,
            &file_paths,
            content_res.matches,
            content_res.truncated,
        );
        Ok(SearchFilesResult { matches, truncated })
    }
}

fn search_sync(
    root_real: &Path,
    target_path: &Path,
    regex: &Regex,
    glob: Option<&str>,
) -> OrchResult<SearchFilesResult> {
    let mut builder = WalkBuilder::new(target_path);
    builder
        .hidden(false)
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .follow_links(false)
        .filter_entry(|ent| {
            if ent.depth() == 0 {
                return true;
            }
            let name = ent.file_name().to_string_lossy();
            !SKIP_DIRS.contains(&name.as_ref())
        });

    if let Some(g) = glob {
        let mut ov = OverrideBuilder::new(target_path);
        ov.add(g)
            .map_err(|e| OrchError::bad_request(format!("Invalid search glob: {e}")))?;
        let built = ov
            .build()
            .map_err(|e| OrchError::bad_request(format!("Invalid search glob: {e}")))?;
        builder.overrides(built);
    }

    let matches: Arc<Mutex<Vec<FileSearchMatchDto>>> = Arc::new(Mutex::new(Vec::new()));
    let truncated = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let root_owned = root_real.to_path_buf();

    builder.build_parallel().run(|| {
        let matches = Arc::clone(&matches);
        let truncated = Arc::clone(&truncated);
        let root_owned = root_owned.clone();
        Box::new(move |res| {
            if truncated.load(std::sync::atomic::Ordering::Relaxed) {
                return ignore::WalkState::Quit;
            }
            let Ok(dent) = res else {
                return ignore::WalkState::Continue;
            };
            if !dent.file_type().is_some_and(|ft| ft.is_file()) {
                return ignore::WalkState::Continue;
            }
            let Ok(rel_os) = dent.path().strip_prefix(&root_owned) else {
                return ignore::WalkState::Continue;
            };
            let rel = rel_os.to_string_lossy().replace('\\', "/");
            if rel.is_empty() {
                return ignore::WalkState::Continue;
            }
            let Ok(bytes) = std::fs::read(dent.path()) else {
                return ignore::WalkState::Continue;
            };
            if bytes.len() > MAX_TEXT_FILE_BYTES || is_binary_buffer(&bytes) {
                return ignore::WalkState::Continue;
            }
            let text = String::from_utf8_lossy(&bytes);
            let mut per_file_hits = 0usize;
            for (idx, line) in text.lines().enumerate() {
                if regex.is_match(line) {
                    per_file_hits += 1;
                    let snippet: String = line.chars().take(300).collect();
                    if let Ok(mut guard) = matches.lock() {
                        if guard.len() >= MAX_SEARCH_RESULTS {
                            truncated.store(true, std::sync::atomic::Ordering::Relaxed);
                            return ignore::WalkState::Quit;
                        }
                        guard.push(FileSearchMatchDto {
                            path: rel.clone(),
                            line: Some(i64::try_from(idx + 1).unwrap_or(i64::MAX)),
                            text: Some(snippet),
                        });
                        if guard.len() >= MAX_SEARCH_RESULTS {
                            truncated.store(true, std::sync::atomic::Ordering::Relaxed);
                            return ignore::WalkState::Quit;
                        }
                    }
                    if per_file_hits >= 10 {
                        break;
                    }
                }
            }
            ignore::WalkState::Continue
        })
    });

    let mut out = matches
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    out.sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.line.cmp(&b.line)));
    Ok(SearchFilesResult {
        matches: out,
        truncated: truncated.load(std::sync::atomic::Ordering::Relaxed),
    })
}

async fn read_bounded(full_path: &Path, max_bytes: usize) -> OrchResult<Vec<u8>> {
    let mut file = tokio::fs::File::open(full_path)
        .await
        .map_err(|e| OrchError::internal(format!("Failed to open file: {e}")))?;
    let mut out = Vec::with_capacity(max_bytes.min(64 * 1024));
    let mut buf = [0u8; 8192];
    while out.len() < max_bytes {
        let to_read = (max_bytes - out.len()).min(buf.len());
        let n = file
            .read(&mut buf[..to_read])
            .await
            .map_err(|e| OrchError::internal(format!("Failed to read file: {e}")))?;
        if n == 0 {
            break;
        }
        out.extend_from_slice(&buf[..n]);
    }
    Ok(out)
}

async fn assert_no_symlink_escape(root_real: &Path, full_path: &Path) -> OrchResult<()> {
    let Ok(rel) = full_path.strip_prefix(root_real) else {
        return Err(OrchError::bad_request("Path escapes workspace root"));
    };
    let mut cursor = root_real.to_path_buf();
    for seg in rel.components() {
        cursor.push(seg);
        let meta = match tokio::fs::symlink_metadata(&cursor).await {
            Ok(m) => m,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => break,
            Err(err) => {
                return Err(OrchError::internal(format!("Failed to stat path: {err}")));
            }
        };
        if meta.file_type().is_symlink() {
            let resolved = tokio::fs::canonicalize(&cursor).await.map_err(|_| {
                OrchError::bad_request("Unable to verify symlink target inside workspace")
            })?;
            if !resolved.starts_with(root_real) {
                return Err(OrchError::bad_request(
                    "Symlink target escapes workspace root",
                ));
            }
        }
    }
    Ok(())
}
