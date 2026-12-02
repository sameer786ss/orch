use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use bytes::Bytes;
use dashmap::DashMap;
use futures::StreamExt;
use orch_engine::command::{CommandRegistry, CommandResult, CommandStatus, CommandTaskStatus};
use orch_engine::config as hconfig;
use orch_engine::error::{AppError, AppResult};
use orch_engine::traits::{
    display_relative_str, normalize_workspace_subpath, PathStat, WorkspaceRuntime,
};
use orch_engine::util::{looks_binary, now_ms, truncate_chars};
use orch_protocol::models::{
    CloudDirListing, CloudFileContent, CloudFileEntry, CloudFileListResponse, CloudTreeEntry,
};
use tokio::sync::{mpsc, Mutex, Notify, OwnedSemaphorePermit, Semaphore};
use tokio::task::JoinHandle;

use crate::config::{self, E2bConfig};
use crate::db::Database;
use crate::e2b_client::{
    parse_process_event, ConnectFrame, ConnectFrameDecoder, E2bClient, EnvdProcessEvent,
    SandboxConn,
};
use crate::workspace::{workspace_doc_id, CloudWorkspace};

#[derive(Default)]
pub struct CloudCommandManager {
    registry: CommandRegistry,
}

impl CloudCommandManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn mark_background(&self, task_id: &str) {
        self.registry.mark_background(task_id);
    }

    pub fn get_status(&self, task_id: &str) -> Option<CommandTaskStatus> {
        self.registry.get_status(task_id)
    }

    pub fn get_tail(&self, task_id: &str, max_lines: usize, max_bytes: usize) -> Option<CommandTaskStatus> {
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

    pub fn spawn_task(
        &self,
        lease: Arc<SandboxLease>,
        command_str: &str,
        cwd: &str,
        run_id: &str,
        timeout_secs: u64,
    ) -> (String, Arc<Notify>) {
        let (task_id, handle, done, cancel_token) = self.registry.insert(command_str, run_id, false);
        let cmd_str = command_str.to_string();
        let cwd_str = cwd.to_string();
        let done_signal = done.clone();
        let clamped_timeout = timeout_secs.clamp(1, hconfig::TOOL_EXECUTION_TIMEOUT_SECS);

        tokio::spawn(async move {
            let client = lease.manager.client.clone();
            let conn = lease.conn.clone();
            let deadline = tokio::time::Instant::now() + Duration::from_secs(clamped_timeout);
            let mut envs = HashMap::new();
            envs.insert("CI".to_string(), "1".to_string());
            envs.insert("TERM".to_string(), "dumb".to_string());
            envs.insert("NO_COLOR".to_string(), "1".to_string());

            let stream_res = client
                .start_process_stream(&conn, "/bin/bash", &["-lc", &cmd_str], Some(&cwd_str), Some(envs), None, false)
                .await;

            match stream_res {
                Ok(resp) => {
                    let mut stream = resp.bytes_stream();
                    let mut decoder = ConnectFrameDecoder::default();
                    let mut pid: Option<u64> = None;

                    loop {
                        tokio::select! {
                            biased;
                            _ = cancel_token.cancelled() => {
                                if let Some(p) = pid {
                                    let _ = client.send_signal(&conn, p, "SIGNAL_SIGKILL").await;
                                }
                                handle.set_cancelled();
                                break;
                            }
                            _ = tokio::time::sleep_until(deadline) => {
                                if let Some(p) = pid {
                                    let _ = client.send_signal(&conn, p, "SIGNAL_SIGKILL").await;
                                }
                                handle.set_timed_out(&format!("\ncommand timed out after {clamped_timeout}s\n"));
                                break;
                            }
                            next = stream.next() => match next {
                                None => {
                                    handle.set_failed_if_running("\nprocess stream ended without exit status\n");
                                    break;
                                }
                                Some(Err(err)) => {
                                    handle.set_failed(&format!("\nstream error: {err}\n"));
                                    break;
                                }
                                Some(Ok(chunk)) => {
                                    decoder.push(&chunk);
                                    loop {
                                        match decoder.next_frame() {
                                            Ok(None) => break,
                                            Ok(Some(ConnectFrame::EndStream(Some(err)))) => handle.set_failed_if_running(&format!("\n{err}\n")),
                                            Ok(Some(ConnectFrame::EndStream(None))) => {}
                                            Ok(Some(ConnectFrame::Message(val))) => {
                                                if let Some(ev) = parse_process_event(&val) {
                                                    match ev {
                                                        EnvdProcessEvent::Start { pid: p } => pid = Some(p),
                                                        EnvdProcessEvent::Data { stdout, stderr, .. } => {
                                                            if let Some(o) = stdout { handle.push_stdout(&o); }
                                                            if let Some(e) = stderr { handle.push_stderr(&e); }
                                                        }
                                                        EnvdProcessEvent::End { exit_code } => handle.set_completed(exit_code),
                                                    }
                                                }
                                            }
                                            Err(e) => {
                                                handle.set_failed(&format!("\nframe decode error: {e}\n"));
                                                break;
                                            }
                                        }
                                    }
                                    if !handle.is_running() {
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
                Err(e) => handle.set_failed(&format!("spawn error: {e}")),
            }

            drop(lease);
            done_signal.notify_waiters();
        });

        (task_id, done)
    }
}

#[derive(Default)]
struct ManagedSandbox {
    conn: Option<SandboxConn>,
    repo_ready: bool,
    active_leases: usize,
    idle_pause_task: Option<JoinHandle<()>>,
}

struct LeaseInner {
    manager: SandboxManager,
    doc_id: String,
    user_id: String,
    _permit: OwnedSemaphorePermit,
    _global_permit: OwnedSemaphorePermit,
}

impl Drop for LeaseInner {
    fn drop(&mut self) {
        let manager = self.manager.clone();
        let doc_id = self.doc_id.clone();
        let user_id = self.user_id.clone();
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                manager.release_lease(&doc_id, &user_id).await;
            });
        }
    }
}

#[derive(Clone)]
pub struct SandboxLease {
    pub manager: SandboxManager,
    pub conn: SandboxConn,
    _inner: Arc<LeaseInner>,
}

#[derive(Clone)]
pub struct SandboxManager {
    pub client: E2bClient,
    db: Database,
    pub file_index_cache: moka::future::Cache<String, Arc<Vec<CloudFileEntry>>>,
    slots: Arc<DashMap<String, Arc<Mutex<ManagedSandbox>>>>,
    user_leases: Arc<DashMap<String, Arc<Semaphore>>>,
    global_leases: Arc<Semaphore>,
    pub cmd_mgr: Arc<CloudCommandManager>,
}

impl SandboxManager {
    pub fn new(
        e2b_config: E2bConfig,
        http: reqwest::Client,
        streaming_http: reqwest::Client,
        db: Database,
    ) -> Self {
        let file_index_cache = moka::future::Cache::builder()
            .time_to_live(Duration::from_secs(config::FILE_INDEX_CACHE_TTL_SECS))
            .max_capacity(256)
            .build();
        Self {
            client: E2bClient::new(e2b_config, http, streaming_http),
            db,
            file_index_cache,
            slots: Arc::new(DashMap::new()),
            user_leases: Arc::new(DashMap::new()),
            global_leases: Arc::new(Semaphore::new(config::MAX_SANDBOX_LEASES_TOTAL)),
            cmd_mgr: Arc::new(CloudCommandManager::new()),
        }
    }

    fn slot_for(&self, doc_id: &str) -> Arc<Mutex<ManagedSandbox>> {
        self.slots
            .entry(doc_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(ManagedSandbox::default())))
            .clone()
    }

    fn user_semaphore(&self, user_id: &str) -> Arc<Semaphore> {
        self.user_leases
            .entry(user_id.to_string())
            .or_insert_with(|| Arc::new(Semaphore::new(config::MAX_SANDBOX_LEASES_PER_USER)))
            .clone()
    }

    pub async fn acquire(&self, user_id: &str, workspace: &CloudWorkspace) -> AppResult<SandboxLease> {
        let doc_id = workspace_doc_id(user_id, &workspace.uri);
        let workspace_opt = self.db.get_workspace(&doc_id).await?;
        let mut record = match workspace_opt.filter(|rec| rec.user_id == user_id) {
            Some(rec) => rec,
            None if workspace.is_scratch => {
                self.db
                    .save_workspace(
                        &doc_id,
                        user_id,
                        &workspace.name,
                        &workspace.uri,
                        &workspace.repo_url,
                        &workspace.repo_dir,
                        false,
                    )
                    .await?
            }
            None => {
                return Err(AppError::not_found(
                    "Project not found. Open or create a cloud project first.",
                ));
            }
        };

        let permit = self
            .user_semaphore(user_id)
            .acquire_owned()
            .await
            .map_err(|_| AppError::unavailable("Cloud workspace capacity is unavailable"))?;
        let global_permit = self
            .global_leases
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| AppError::unavailable("Cloud workspace capacity is unavailable"))?;
        let slot = self.slot_for(&doc_id);
        let mut guard = slot.lock().await;

        if let Some(handle) = guard.idle_pause_task.take() {
            handle.abort();
        }

        let mut conn = guard.conn.clone();

        if conn.is_none() && !record.sandbox_id.is_empty() {
            if let Some(resumed) = self.client.connect_sandbox(&record.sandbox_id).await? {
                record.domain = resumed.domain.clone();
                record.envd_access_token = resumed.access_token.clone();
                record.updated_at = now_ms();
                let _ = self.db.upsert_workspace(&record).await;
                conn = Some(resumed);
            }
        }

        if conn.is_none() {
            let created = self.client.create_sandbox(user_id, &workspace.uri).await?;
            record.sandbox_id = created.sandbox_id.clone();
            record.domain = created.domain.clone();
            record.envd_access_token = created.access_token.clone();
            record.updated_at = now_ms();
            self.db.upsert_workspace(&record).await?;
            guard.repo_ready = false;
            conn = Some(created);
        }

        let conn = conn.expect("sandbox connection resolved");
        if !guard.repo_ready {
            self.ensure_workspace_ready(&conn, &record.repo_dir, &record.repo_url).await?;
            guard.repo_ready = true;
            self.file_index_cache.invalidate(&doc_id).await;
        }

        guard.conn = Some(conn.clone());
        guard.active_leases += 1;

        Ok(SandboxLease {
            manager: self.clone(),
            conn,
            _inner: Arc::new(LeaseInner {
                manager: self.clone(),
                doc_id,
                user_id: user_id.to_string(),
                _permit: permit,
                _global_permit: global_permit,
            }),
        })
    }

    pub async fn destroy_workspace(&self, doc_id: &str, stored_sandbox_id: &str) -> AppResult<()> {
        let mut active_sandbox_id = stored_sandbox_id.to_string();
        if let Some((_, slot)) = self.slots.remove(doc_id) {
            let mut guard = slot.lock().await;
            if let Some(handle) = guard.idle_pause_task.take() {
                handle.abort();
            }
            if let Some(conn) = guard.conn.take() {
                active_sandbox_id = conn.sandbox_id;
            }
            guard.repo_ready = false;
        }
        self.file_index_cache.invalidate(doc_id).await;
        if !active_sandbox_id.is_empty() {
            self.client.delete_sandbox(&active_sandbox_id).await?;
        }
        Ok(())
    }

    async fn release_lease(&self, doc_id: &str, user_id: &str) {
        self.user_leases.remove_if(user_id, |_, sem| {
            Arc::strong_count(sem) == 1
                && sem.available_permits() == config::MAX_SANDBOX_LEASES_PER_USER
        });

        let Some(slot) = self.slots.get(doc_id).map(|e| e.value().clone()) else {
            return;
        };
        let mut guard = slot.lock().await;
        guard.active_leases = guard.active_leases.saturating_sub(1);
        if guard.active_leases > 0 {
            return;
        }
        if let Some(prev) = guard.idle_pause_task.take() {
            prev.abort();
        }
        let Some(conn) = guard.conn.clone() else {
            return;
        };
        let manager = self.clone();
        let doc = doc_id.to_string();
        guard.idle_pause_task = Some(tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(config::E2B_IDLE_PAUSE_SECS)).await;
            let Some(slot) = manager.slots.get(&doc).map(|e| e.value().clone()) else {
                return;
            };
            {
                let mut guard = slot.lock().await;
                if guard.active_leases > 0 {
                    return;
                }
                guard.conn = None;
                guard.repo_ready = false;
                guard.idle_pause_task = None;
            }
            if let Err(err) = manager.client.pause_sandbox(&conn.sandbox_id).await {
                tracing::warn!(sandbox_id = %conn.sandbox_id, error = %err, "failed to pause idle workspace");
            }
            let remove_slot = {
                let guard = slot.lock().await;
                guard.active_leases == 0 && guard.conn.is_none() && Arc::strong_count(&slot) == 2
            };
            if remove_slot {
                manager.slots.remove_if(&doc, |_, existing| Arc::ptr_eq(existing, &slot));
            }
        }));
    }

    pub async fn pause_all_active(&self) {
        let slots: Vec<Arc<Mutex<ManagedSandbox>>> = self.slots.iter().map(|e| e.value().clone()).collect();
        let mut conns = Vec::new();
        for slot in slots {
            let mut guard = slot.lock().await;
            if let Some(handle) = guard.idle_pause_task.take() {
                handle.abort();
            }
            if let Some(conn) = guard.conn.take() {
                guard.repo_ready = false;
                conns.push(conn);
            }
        }
        let mut tasks = tokio::task::JoinSet::new();
        for conn in conns {
            let client = self.client.clone();
            tasks.spawn(async move {
                let _ = tokio::time::timeout(Duration::from_secs(15), async {
                    let _ = client.pause_sandbox(&conn.sandbox_id).await;
                })
                .await;
            });
        }
        while tasks.join_next().await.is_some() {}
    }

    async fn ensure_workspace_ready(
        &self,
        conn: &SandboxConn,
        repo_dir: &str,
        repo_url: &str,
    ) -> AppResult<()> {
        let mut envs = HashMap::new();
        envs.insert("REPO_URL".to_string(), repo_url.trim().to_string());
        envs.insert("REPO_DIR".to_string(), repo_dir.to_string());
        envs.insert("WS_ROOT".to_string(), config::WORKSPACE_ROOT.to_string());
        envs.insert("UPLOAD_DIR".to_string(), config::UPLOAD_DIR.to_string());
        envs.insert("GIT_TERMINAL_PROMPT".to_string(), "0".to_string());
        let script = r#"mkdir -p "$WS_ROOT" "$UPLOAD_DIR" "$REPO_DIR" && if [ -n "$REPO_URL" ] && [ ! -d "$REPO_DIR/.git" ]; then git clone --depth 1 "$REPO_URL" "$REPO_DIR"; elif [ ! -d "$REPO_DIR/.git" ]; then git init -q "$REPO_DIR" || true; fi"#;
        let (code, _out, err) = self
            .client
            .run_oneshot(conn, "/bin/bash", &["-c", script], None, Some(envs), 120)
            .await?;
        if code != 0 {
            let detail = err.trim();
            return Err(AppError::bad_request(if detail.is_empty() {
                format!("Failed to initialize workspace directory {repo_dir}")
            } else {
                format!("Failed to initialize workspace directory {repo_dir}: {detail}")
            }));
        }
        Ok(())
    }

    pub async fn list_files(
        &self,
        user_id: &str,
        lease: &SandboxLease,
        cloud_ws: &CloudWorkspace,
        query: Option<&str>,
        limit: usize,
    ) -> AppResult<CloudFileListResponse> {
        let key = workspace_doc_id(user_id, &cloud_ws.uri);
        let lease_cloned = lease.clone();
        let repo_dir = cloud_ws.repo_dir.clone();
        let index = self
            .file_index_cache
            .try_get_with(key, async move {
                let args = ["ls-files", "--cached", "--others", "--exclude-standard"];
                let (code, stdout, stderr) = lease_cloned
                    .manager
                    .client
                    .run_oneshot(&lease_cloned.conn, "git", &args, Some(&repo_dir), None, 30)
                    .await?;
                if code != 0 {
                    return Err(AppError::bad_gateway(format!(
                        "workspace file index failed: {}",
                        stderr.trim()
                    )));
                }
                let mut entries: Vec<CloudFileEntry> = stdout
                    .lines()
                    .map(|line| line.trim_start_matches("./").to_string())
                    .filter(|path| !path.is_empty())
                    .take(hconfig::MAX_INDEXED_FILES)
                    .map(|path| CloudFileEntry {
                        name: path.rsplit('/').next().unwrap_or(&path).to_string(),
                        path,
                    })
                    .collect();
                entries.sort_by(|l, r| {
                    l.path
                        .matches('/')
                        .count()
                        .cmp(&r.path.matches('/').count())
                        .then_with(|| l.path.to_ascii_lowercase().cmp(&r.path.to_ascii_lowercase()))
                });
                Ok::<_, AppError>(Arc::new(entries))
            })
            .await
            .map_err(|err| AppError::other(err.to_string()))?;

        let capped = limit.clamp(1, config::FILE_LIST_MAX_LIMIT);
        let needle = query.unwrap_or_default().trim().to_ascii_lowercase();
        let mut files = Vec::with_capacity(capped.min(index.len()));
        let mut truncated = false;
        for entry in index.iter() {
            if !needle.is_empty() && !entry.path.to_ascii_lowercase().contains(&needle) {
                continue;
            }
            if files.len() >= capped {
                truncated = true;
                break;
            }
            files.push(entry.clone());
        }
        if index.len() >= hconfig::MAX_INDEXED_FILES {
            truncated = true;
        }
        Ok(CloudFileListResponse { files, truncated })
    }

    pub async fn list_tree(
        &self,
        lease: &SandboxLease,
        cloud_ws: &CloudWorkspace,
        subpath: Option<&str>,
    ) -> AppResult<CloudDirListing> {
        let requested = subpath.map(str::trim).filter(|s| !s.is_empty()).unwrap_or(".");
        let target = normalize_workspace_subpath(&cloud_ws.repo_dir, requested)?;
        let raw_entries = self.client.list_dir(&lease.conn, &target, 1).await?;
        let mut entries = Vec::new();
        let mut truncated = false;
        for entry in raw_entries {
            if entry.is_dir && hconfig::SKIP_DIRS.contains(&entry.name.as_str()) {
                continue;
            }
            if entries.len() >= hconfig::MAX_DIR_ENTRIES {
                truncated = true;
                break;
            }
            let full = if target.ends_with('/') {
                format!("{target}{}", entry.name)
            } else {
                format!("{target}/{}", entry.name)
            };
            entries.push(CloudTreeEntry {
                name: entry.name,
                path: display_relative_str(&cloud_ws.repo_dir, &full),
                is_dir: entry.is_dir,
            });
        }
        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
        });
        Ok(CloudDirListing { entries, truncated })
    }

    pub async fn read_text_preview(
        &self,
        lease: &SandboxLease,
        cloud_ws: &CloudWorkspace,
        path: &str,
    ) -> AppResult<CloudFileContent> {
        let abs = normalize_workspace_subpath(&cloud_ws.repo_dir, path)?;
        let rel = display_relative_str(&cloud_ws.repo_dir, &abs);
        let (mut bytes, truncated) = self
            .client
            .read_bytes_prefix(&lease.conn, &abs, config::MAX_TEXT_PREVIEW_BYTES)
            .await?;
        if truncated {
            bytes.truncate(config::MAX_TEXT_PREVIEW_BYTES);
            let valid = match std::str::from_utf8(&bytes) {
                Ok(t) => t.len(),
                Err(e) => e.valid_up_to(),
            };
            bytes.truncate(valid);
        }
        if looks_binary(&bytes) {
            return Err(AppError::bad_request(format!("cannot read binary file as text: {rel}")));
        }
        Ok(CloudFileContent {
            path: rel,
            content: String::from_utf8_lossy(&bytes).into_owned(),
            truncated,
        })
    }

    pub async fn read_binary_preview(
        &self,
        lease: &SandboxLease,
        cloud_ws: &CloudWorkspace,
        path: &str,
    ) -> AppResult<(reqwest::Response, String, u64)> {
        let abs = normalize_workspace_subpath(&cloud_ws.repo_dir, path)?;
        let rel = display_relative_str(&cloud_ws.repo_dir, &abs);
        let stat = self
            .client
            .stat(&lease.conn, &abs)
            .await?
            .ok_or_else(|| AppError::not_found(format!("not found: {abs}")))?;
        if !stat.is_file {
            return Err(AppError::bad_request(format!("not a file: {abs}")));
        }
        if stat.size > config::MAX_BINARY_PREVIEW_BYTES {
            return Err(AppError::bad_request(format!("file too large to preview: {rel}")));
        }
        let resp = self.client.read_bytes_stream(&lease.conn, &abs).await?;
        let mime = mime_guess::from_path(&stat.name)
            .first_or_octet_stream()
            .essence_str()
            .to_string();
        Ok((resp, mime, stat.size))
    }

    pub async fn open_pty(
        &self,
        lease: Arc<SandboxLease>,
        repo_dir: &str,
        cols: u16,
        rows: u16,
    ) -> AppResult<E2bPtySession> {
        let mut envs = HashMap::new();
        envs.insert("TERM".to_string(), "xterm-256color".to_string());
        envs.insert("COLORTERM".to_string(), "truecolor".to_string());
        envs.insert("TERM_PROGRAM".to_string(), "Orch".to_string());

        let resp = self
            .client
            .start_process_stream(
                &lease.conn,
                "/bin/bash",
                &["-l"],
                Some(repo_dir),
                Some(envs),
                Some((cols, rows)),
                true,
            )
            .await?;

        let (out_tx, out_rx) = mpsc::channel::<Bytes>(256);
        let (cmd_tx, mut cmd_rx) = mpsc::channel::<PtyControl>(128);
        let client = self.client.clone();
        let conn = lease.conn.clone();

        tokio::spawn(async move {
            let _lease = lease;
            let mut stream = resp.bytes_stream();
            let mut decoder = ConnectFrameDecoder::default();
            let mut pid: Option<u64> = None;
            let mut pending_inputs: Vec<Vec<u8>> = Vec::new();
            let mut pending_resize: Option<(u16, u16)> = None;
            let mut exited = false;
            let mut keepalive = tokio::time::interval(Duration::from_secs(300));
            keepalive.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            keepalive.tick().await;

            loop {
                tokio::select! {
                    biased;
                    _ = keepalive.tick() => {
                        let _ = client.refresh_sandbox_timeout(&conn.sandbox_id).await;
                    }
                    ctrl = cmd_rx.recv() => match ctrl {
                        Some(PtyControl::Input(bytes)) => {
                            if let Some(p) = pid {
                                if client.send_input_pty(&conn, p, &bytes).await.is_err() {
                                    break;
                                }
                            } else if pending_inputs.len() < 64 {
                                pending_inputs.push(bytes);
                            }
                        }
                        Some(PtyControl::Resize(c, r)) => {
                            if let Some(p) = pid {
                                let _ = client.update_pty(&conn, p, c, r).await;
                            } else {
                                pending_resize = Some((c, r));
                            }
                        }
                        Some(PtyControl::Kill) | None => break,
                    },
                    item = stream.next() => match item {
                        None | Some(Err(_)) => break,
                        Some(Ok(chunk)) => {
                            decoder.push(&chunk);
                            loop {
                                match decoder.next_frame() {
                                    Ok(None) => break,
                                    Ok(Some(ConnectFrame::EndStream(_))) | Err(_) => {
                                        exited = true;
                                        break;
                                    }
                                    Ok(Some(ConnectFrame::Message(val))) => {
                                        if let Some(ev) = parse_process_event(&val) {
                                            match ev {
                                                EnvdProcessEvent::Start { pid: p } => {
                                                    pid = Some(p);
                                                    if let Some((c, r)) = pending_resize.take() {
                                                        let _ = client.update_pty(&conn, p, c, r).await;
                                                    }
                                                    for bytes in pending_inputs.drain(..) {
                                                        let _ = client.send_input_pty(&conn, p, &bytes).await;
                                                    }
                                                }
                                                EnvdProcessEvent::Data { stdout, stderr, pty } => {
                                                    for bytes in [pty, stdout, stderr].into_iter().flatten() {
                                                        if !bytes.is_empty()
                                                            && out_tx.send(Bytes::from(bytes)).await.is_err()
                                                        {
                                                            exited = true;
                                                            break;
                                                        }
                                                    }
                                                }
                                                EnvdProcessEvent::End { .. } => {
                                                    exited = true;
                                                }
                                            }
                                        }
                                    }
                                }
                                if exited {
                                    break;
                                }
                            }
                            if exited {
                                break;
                            }
                        }
                    }
                }
            }
            if let Some(p) = pid {
                let _ = client.send_signal(&conn, p, "SIGNAL_SIGKILL").await;
            }
        });

        Ok(E2bPtySession { output_rx: out_rx, cmd_tx })
    }
}

enum PtyControl {
    Input(Vec<u8>),
    Resize(u16, u16),
    Kill,
}

pub struct E2bPtySession {
    pub output_rx: mpsc::Receiver<Bytes>,
    cmd_tx: mpsc::Sender<PtyControl>,
}

impl E2bPtySession {
    pub async fn write(&self, data: Vec<u8>) -> AppResult<()> {
        self.cmd_tx
            .send(PtyControl::Input(data))
            .await
            .map_err(|_| AppError::other("Terminal session closed"))
    }

    pub async fn resize(&self, cols: u16, rows: u16) -> AppResult<()> {
        self.cmd_tx
            .send(PtyControl::Resize(cols, rows))
            .await
            .map_err(|_| AppError::other("Terminal session closed"))
    }

    pub fn kill(&self) {
        let _ = self.cmd_tx.try_send(PtyControl::Kill);
    }
}

pub struct CloudWorkspaceRuntime {
    pub lease: Arc<SandboxLease>,
    pub repo_dir: String,
    pub workspace_doc_id: String,
}

#[async_trait]
impl WorkspaceRuntime for CloudWorkspaceRuntime {
    fn root(&self) -> Option<String> {
        Some(self.repo_dir.clone())
    }

    fn resolve_in_workspace(&self, input: &str) -> AppResult<String> {
        normalize_workspace_subpath(&self.repo_dir, input)
    }

    fn display_relative(&self, path: &str) -> String {
        display_relative_str(&self.repo_dir, path)
    }

    async fn stat(&self, abs_path: &str) -> AppResult<PathStat> {
        let Some(entry) = self.lease.manager.client.stat(&self.lease.conn, abs_path).await? else {
            return Ok(PathStat::default());
        };
        Ok(PathStat {
            exists: true,
            is_file: entry.is_file,
            is_dir: entry.is_dir,
            size: entry.size,
            mtime_ms: entry.mtime_ms,
        })
    }

    async fn read_bytes(&self, abs_path: &str, max_bytes: Option<u64>) -> AppResult<Vec<u8>> {
        if let Some(limit) = max_bytes {
            let (bytes, truncated) = self
                .lease
                .manager
                .client
                .read_bytes_prefix(&self.lease.conn, abs_path, limit as usize)
                .await?;
            if truncated {
                return Err(AppError::other(format!("file too large (over {limit} bytes): {abs_path}")));
            }
            return Ok(bytes);
        }
        self.lease.manager.client.read_bytes(&self.lease.conn, abs_path).await
    }

    async fn write_bytes(&self, abs_path: &str, bytes: &[u8]) -> AppResult<()> {
        self.lease
            .manager
            .client
            .write_bytes(&self.lease.conn, abs_path, bytes)
            .await?;
        self.lease
            .manager
            .file_index_cache
            .invalidate(&self.workspace_doc_id)
            .await;
        Ok(())
    }

    async fn list_dir(&self, abs_dir: &str) -> AppResult<Vec<String>> {
        let mut entries = self
            .lease
            .manager
            .client
            .list_dir(&self.lease.conn, abs_dir, 1)
            .await?;
        entries.sort_by(|a, b| a.name.cmp(&b.name));
        let mut lines = Vec::new();
        for entry in entries {
            if entry.is_dir && hconfig::SKIP_DIRS.contains(&entry.name.as_str()) {
                continue;
            }
            if lines.len() >= hconfig::MAX_DIR_ENTRIES {
                lines.push("... (truncated, too many entries)".to_string());
                break;
            }
            lines.push(if entry.is_dir { format!("{}/", entry.name) } else { entry.name });
        }
        Ok(lines)
    }

    async fn search_workspace(&self, abs_path: &str, query: &str, max_hits: usize) -> AppResult<String> {
        let rel_path = abs_path
            .strip_prefix(&format!("{}/", self.repo_dir))
            .or_else(|| abs_path.strip_prefix(&self.repo_dir))
            .unwrap_or(abs_path)
            .trim_start_matches('/');
        let search_target = if rel_path.is_empty() || rel_path == "." { "." } else { rel_path };

        let mut args = vec![
            "-rnIEZ".to_string(),
            "--with-filename".to_string(),
            "--color=never".to_string(),
        ];
        for skipped in hconfig::SKIP_DIRS {
            args.push(format!("--exclude-dir={skipped}"));
        }
        args.push("-e".to_string());
        args.push(query.to_string());
        args.push("--".to_string());
        args.push(search_target.to_string());

        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let (code, stdout, stderr) = self
            .lease
            .manager
            .client
            .run_oneshot(&self.lease.conn, "grep", &arg_refs, Some(&self.repo_dir), None, 60)
            .await?;
        if code != 0 && code != 1 {
            return Err(AppError::other(stderr.trim().to_string()));
        }

        let mut lines = Vec::new();
        let mut total_chars = 0usize;
        let mut truncated = false;
        for raw in stdout.lines() {
            let Some((path, rest)) = raw.split_once('\0').or_else(|| raw.split_once(':')) else { continue };
            let Some((line_number, text)) = rest.split_once(':') else { continue };
            let relative = path
                .strip_prefix("./")
                .unwrap_or(path)
                .strip_prefix(&format!("{}/", self.repo_dir))
                .unwrap_or_else(|| path.strip_prefix("./").unwrap_or(path));
            let trimmed = text.trim();
            let shown = truncate_chars(trimmed, hconfig::MAX_SEARCH_LINE_CHARS);
            let suffix = if shown.len() < trimmed.len() { " …" } else { "" };
            let rendered = format!("{relative}:{line_number}: {shown}{suffix}");
            if lines.len() >= max_hits
                || total_chars + rendered.chars().count() + 1 > hconfig::MAX_SEARCH_OUTPUT_CHARS
            {
                truncated = true;
                break;
            }
            total_chars += rendered.chars().count() + 1;
            lines.push(rendered);
        }
        if lines.is_empty() {
            return Ok(format!("No matches found for pattern: '{query}'"));
        }
        let mut output = lines.join("\n");
        if truncated || lines.len() >= max_hits {
            output.push_str("\n\n[results limited; narrow the pattern or pass path to search a subdirectory]");
        }
        Ok(output)
    }

    async fn execute_bash(
        &self,
        command: &str,
        cwd: &str,
        wait_ms: u64,
        timeout_secs: u64,
        run_id: &str,
    ) -> AppResult<CommandResult> {
        let cmd_mgr = &self.lease.manager.cmd_mgr;
        let (task_id, done) = cmd_mgr.spawn_task(self.lease.clone(), command, cwd, run_id, timeout_secs);
        let notified = done.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        let finished = if cmd_mgr.get_status(&task_id).is_some_and(|s| s.status != CommandStatus::Running) {
            true
        } else {
            tokio::time::timeout(Duration::from_millis(wait_ms), notified).await.is_ok()
        };
        if !finished {
            cmd_mgr.mark_background(&task_id);
            let partial = cmd_mgr.get_status(&task_id);
            return Ok(CommandResult {
                status: CommandStatus::Running,
                exit_code: None,
                stdout: partial.as_ref().map(|s| s.stdout.clone()).unwrap_or_default(),
                stderr: partial.as_ref().map(|s| s.stderr.clone()).unwrap_or_default(),
                background_task_id: Some(task_id),
            });
        }
        let status = cmd_mgr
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
        self.lease
            .manager
            .cmd_mgr
            .get_status(task_id)
            .ok_or_else(|| AppError::other(format!("task_id '{task_id}' not found")))
    }

    async fn get_command_tail(
        &self,
        task_id: &str,
        max_lines: usize,
        max_bytes: usize,
    ) -> AppResult<CommandTaskStatus> {
        self.lease
            .manager
            .cmd_mgr
            .get_tail(task_id, max_lines, max_bytes)
            .ok_or_else(|| AppError::other(format!("task_id '{task_id}' not found")))
    }

    async fn stop_command(&self, task_id: &str) -> AppResult<bool> {
        Ok(self.lease.manager.cmd_mgr.kill_task(task_id))
    }

    async fn cancel_run_commands(&self, run_id: &str) {
        self.lease.manager.cmd_mgr.kill_for_run(run_id);
    }

    async fn cleanup_foreground_commands(&self, run_id: &str) {
        self.lease.manager.cmd_mgr.kill_foreground_for_run(run_id);
    }
}
