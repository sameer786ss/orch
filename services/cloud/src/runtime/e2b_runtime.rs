use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::io::{self, ErrorKind};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use async_trait::async_trait;
use bytes::Bytes;
use dashmap::DashMap;
use orch_core::config as hconfig;
use orch_core::error::{AppError, AppResult};
use orch_core::traits::RemoteShell;
use orch_core::util::{display_relative, now_ms};
use orch_core::wire::models::{CloudDirListing, CloudTreeEntry};
use rig_tools::process::{Launcher, Process, Spawn};
use rig_tools::workspace::{Contents, Listed, Listing, Root, Stat, Workspace};
use tokio::sync::{mpsc, Mutex, OnceCell, OwnedSemaphorePermit, Semaphore};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::runtime::config::{self, E2bConfig};
use crate::runtime::db::Database;
use crate::runtime::e2b_client::proto::process::{process_event, StartResponse};
use crate::runtime::e2b_client::{decode_process_event, E2bClient, SandboxConn};
use crate::runtime::workspace::{workspace_doc_id, CloudWorkspace};

#[derive(Default)]
struct ManagedSandbox {
    conn: Option<SandboxConn>,
    repo_ready: bool,
    active_leases: usize,
    lease_epoch: u64,
    destroying: bool,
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
    slots: Arc<DashMap<String, Arc<Mutex<ManagedSandbox>>>>,
    user_leases: Arc<DashMap<String, Arc<Semaphore>>>,
    global_leases: Arc<Semaphore>,
}

impl SandboxManager {
    pub fn new(
        e2b_config: E2bConfig,
        http: reqwest::Client,
        streaming_http: reqwest::Client,
        db: Database,
    ) -> Self {
        Self {
            client: E2bClient::new(e2b_config, http, streaming_http),
            db,
            slots: Arc::new(DashMap::new()),
            user_leases: Arc::new(DashMap::new()),
            global_leases: Arc::new(Semaphore::new(config::MAX_SANDBOX_LEASES_TOTAL)),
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

    #[tracing::instrument(
        name = "e2b.acquire_lease",
        skip(self, workspace),
        fields(user_id = %user_id, workspace = %workspace.uri, sandbox_id = tracing::field::Empty)
    )]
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
        if guard.destroying {
            return Err(AppError::conflict("Workspace is being deleted"));
        }

        if let Some(handle) = guard.idle_pause_task.take() {
            handle.abort();
        }

        let mut conn = guard.conn.clone();

        if let Some(ref existing) = conn
            && guard.active_leases == 0
        {
            match self.client.connect_sandbox(&existing.sandbox_id).await? {
                Some(resumed) => {
                    if record.domain != resumed.domain || record.envd_access_token != resumed.access_token {
                        record.domain = resumed.domain.clone();
                        record.envd_access_token = resumed.access_token.clone();
                        record.updated_at = now_ms();
                        let _ = self.db.upsert_workspace(&record).await;
                    }
                    conn = Some(resumed);
                }
                None => {
                    conn = None;
                    guard.conn = None;
                    guard.repo_ready = false;
                }
            }
        }

        if conn.is_none() && !record.sandbox_id.is_empty() {
            if let Some(resumed) = self.client.connect_sandbox(&record.sandbox_id).await? {
                if record.domain != resumed.domain || record.envd_access_token != resumed.access_token {
                    record.domain = resumed.domain.clone();
                    record.envd_access_token = resumed.access_token.clone();
                    record.updated_at = now_ms();
                    let _ = self.db.upsert_workspace(&record).await;
                }
                guard.repo_ready = record.repo_ready;
                conn = Some(resumed);
            }
        }

        if conn.is_none() {
            let created = self.client.create_sandbox(user_id, &workspace.uri).await?;
            record.sandbox_id = created.sandbox_id.clone();
            record.domain = created.domain.clone();
            record.envd_access_token = created.access_token.clone();
            record.repo_ready = false;
            record.updated_at = now_ms();
            if let Err(err) = self.db.upsert_workspace(&record).await {
                let _ = self.client.delete_sandbox(&created.sandbox_id).await;
                return Err(err);
            }
            guard.repo_ready = false;
            conn = Some(created);
        }

        let conn = conn.expect("sandbox connection resolved");
        tracing::Span::current().record("sandbox_id", conn.sandbox_id.as_str());
        sentry::configure_scope(|scope| {
            scope.set_tag("e2b.sandbox_id", &conn.sandbox_id);
        });
        if !guard.repo_ready {
            self.ensure_workspace_ready(&conn, &record.repo_dir, &record.repo_url).await?;
            guard.repo_ready = true;
            if !record.repo_ready {
                record.repo_ready = true;
                record.updated_at = now_ms();
                let _ = self.db.upsert_workspace(&record).await;
            }
        }

        guard.conn = Some(conn.clone());
        guard.active_leases += 1;
        guard.lease_epoch = guard.lease_epoch.wrapping_add(1);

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

    #[tracing::instrument(name = "e2b.destroy_workspace", skip(self), fields(doc_id = %doc_id, sandbox_id = %stored_sandbox_id))]
    pub async fn destroy_workspace(&self, doc_id: &str, stored_sandbox_id: &str) -> AppResult<()> {
        let slot = self.slot_for(doc_id);
        let mut guard = slot.lock().await;
        guard.destroying = true;
        if let Some(handle) = guard.idle_pause_task.take() {
            handle.abort();
        }
        let mut active_sandbox_id = stored_sandbox_id.to_string();
        if let Some(conn) = guard.conn.take() {
            active_sandbox_id = conn.sandbox_id;
        }
        guard.repo_ready = false;
        let res = if !active_sandbox_id.is_empty() {
            self.client.delete_sandbox(&active_sandbox_id).await
        } else {
            Ok(())
        };
        drop(guard);
        self.slots.remove_if(doc_id, |_, s| Arc::ptr_eq(s, &slot));
        res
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
        if guard.destroying || guard.active_leases > 0 || guard.conn.is_none() {
            return;
        }
        if let Some(prev) = guard.idle_pause_task.take() {
            prev.abort();
        }
        let scheduled_epoch = guard.lease_epoch;
        let manager = self.clone();
        let doc = doc_id.to_string();
        guard.idle_pause_task = Some(tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(config::E2B_IDLE_PAUSE_SECS)).await;
            let Some(slot) = manager.slots.get(&doc).map(|e| e.value().clone()) else {
                return;
            };
            let mut guard = slot.lock().await;
            if guard.destroying || guard.active_leases > 0 || guard.lease_epoch != scheduled_epoch {
                return;
            }
            guard.idle_pause_task = None;
            let Some(conn) = guard.conn.take() else {
                return;
            };
            guard.repo_ready = false;
            if let Err(err) = manager.client.pause_sandbox(&conn.sandbox_id).await {
                tracing::warn!(sandbox_id = %conn.sandbox_id, error = %err, "failed to pause idle workspace");
            }
            let remove_slot =
                guard.active_leases == 0 && guard.conn.is_none() && Arc::strong_count(&slot) == 2;
            drop(guard);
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

    pub async fn list_tree(
        &self,
        lease: &SandboxLease,
        cloud_ws: &CloudWorkspace,
        subpath: Option<&str>,
    ) -> AppResult<CloudDirListing> {
        let base = PathBuf::from(&cloud_ws.repo_dir);
        let root = Root {
            workspace: Arc::new(E2bWorkspace {
                target: SandboxTarget::Ready(Arc::new(lease.clone())),
                repo_dir: cloud_ws.repo_dir.clone(),
                rt: tokio::runtime::Handle::current(),
            }),
            base: Some(base.clone()),
            confine: true,
        };
        let requested = subpath.map(str::trim).filter(|s| !s.is_empty()).unwrap_or(".");
        let target_path = root.place(requested).map_err(|e| AppError::bad_request(e.to_string()))?;
        let target = target_path.to_string_lossy().into_owned();
        let raw_entries = self.client.list_dir(&lease.conn, &target, 1).await?;
        let mut entries = Vec::new();
        let mut truncated = false;
        for entry in raw_entries {
            if entry.is_symlink || (entry.is_dir && hconfig::SKIP_DIRS.contains(&entry.name.as_str())) {
                continue;
            }
            if entries.len() >= hconfig::MAX_DIR_ENTRIES {
                truncated = true;
                break;
            }
            let full = target_path.join(&entry.name);
            entries.push(CloudTreeEntry {
                name: entry.name,
                path: display_relative(&base, &full),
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

        let mut stream = self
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
        let kill_token = CancellationToken::new();
        let kill_watch = kill_token.clone();
        let client = self.client.clone();
        let conn = lease.conn.clone();

        tokio::spawn(async move {
            let _lease = lease;
            let mut pid: Option<u32> = None;
            let mut pending_inputs: Vec<Vec<u8>> = Vec::new();
            let mut pending_resize: Option<(u16, u16)> = None;
            let mut exited = false;

            loop {
                tokio::select! {
                    biased;
                    _ = kill_watch.cancelled() => break,
                    ctrl = cmd_rx.recv() => match ctrl {
                        Some(PtyControl::Input(bytes)) => {
                            if let Some(p) = pid {
                                if client.send_input_pty(&conn, p, bytes).await.is_err() {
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
                        None => break,
                    },
                    item = stream.message() => match item {
                        Ok(None) | Err(_) => break,
                        Ok(Some(StartResponse { event: Some(ev) })) => {
                            if let Some(ev) = decode_process_event(ev) {
                                match ev {
                                    process_event::Event::Start(s) => {
                                        let p = s.pid;
                                        pid = Some(p);
                                        if let Some((c, r)) = pending_resize.take() {
                                            let _ = client.update_pty(&conn, p, c, r).await;
                                        }
                                        for bytes in pending_inputs.drain(..) {
                                            let _ = client.send_input_pty(&conn, p, bytes).await;
                                        }
                                    }
                                    process_event::Event::Data(d) => {
                                        let chunk = match d.output {
                                            Some(process_event::data_event::Output::Pty(b))
                                            | Some(process_event::data_event::Output::Stdout(b))
                                            | Some(process_event::data_event::Output::Stderr(b)) => b,
                                            None => Vec::new(),
                                        };
                                        if !chunk.is_empty() && out_tx.send(Bytes::from(chunk)).await.is_err() {
                                            exited = true;
                                        }
                                    }
                                    process_event::Event::End(_) => {
                                        exited = true;
                                    }
                                    process_event::Event::Keepalive(_) => {}
                                }
                            }
                            if exited {
                                break;
                            }
                        }
                        Ok(Some(_)) => {}
                    }
                }
            }
            if let Some(p) = pid {
                let _ = client.kill_process(&conn, p).await;
            }
        });

        Ok(E2bPtySession { output_rx: out_rx, cmd_tx, kill_token })
    }
}

enum PtyControl {
    Input(Vec<u8>),
    Resize(u16, u16),
}

pub struct E2bPtySession {
    pub output_rx: mpsc::Receiver<Bytes>,
    cmd_tx: mpsc::Sender<PtyControl>,
    kill_token: CancellationToken,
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
        self.kill_token.cancel();
    }
}

fn clean_posix_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::RootDir => out.push(Path::new("/")),
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::Normal(p) => out.push(p),
        }
    }
    if out.as_os_str().is_empty() {
        PathBuf::from(".")
    } else {
        out
    }
}

fn app_to_io(err: AppError) -> io::Error {
    match err {
        AppError::NotFound(m) => io::Error::new(ErrorKind::NotFound, m),
        AppError::PathEscapesWorkspace(m) | AppError::Forbidden(m) => {
            io::Error::new(ErrorKind::PermissionDenied, m)
        }
        AppError::BadRequest(m) => io::Error::new(ErrorKind::InvalidInput, m),
        other => io::Error::other(other.to_string()),
    }
}

fn glob_matches(pattern: &str, path: &Path) -> bool {
    let pat = pattern.trim();
    if pat.is_empty() {
        return true;
    }
    let hay = if pat.contains('/') {
        path.to_string_lossy()
    } else {
        path.file_name().map(|n| n.to_string_lossy()).unwrap_or_default()
    };
    wildcard_match(pat.as_bytes(), hay.as_bytes())
}

fn wildcard_match(pat: &[u8], text: &[u8]) -> bool {
    let (mut p, mut t) = (0usize, 0usize);
    let (mut star, mut match_t) = (None, 0usize);
    while t < text.len() {
        if p < pat.len() && (pat[p] == b'?' || pat[p] == text[t]) {
            p += 1;
            t += 1;
        } else if p < pat.len() && pat[p] == b'*' {
            star = Some(p);
            match_t = t;
            p += 1;
        } else if let Some(sp) = star {
            p = sp + 1;
            match_t += 1;
            t = match_t;
        } else {
            return false;
        }
    }
    while p < pat.len() && pat[p] == b'*' {
        p += 1;
    }
    p == pat.len()
}

#[derive(Clone)]
pub struct StagedUpload {
    pub path: String,
    pub bytes: Bytes,
}

#[derive(Clone)]
pub struct LazySandbox {
    manager: SandboxManager,
    user_id: String,
    workspace: CloudWorkspace,
    staged_uploads: Arc<[StagedUpload]>,
    lease: Arc<OnceCell<Arc<SandboxLease>>>,
}

impl LazySandbox {
    pub fn new(
        manager: SandboxManager,
        user_id: String,
        workspace: CloudWorkspace,
        staged_uploads: Vec<StagedUpload>,
    ) -> Self {
        Self {
            manager,
            user_id,
            workspace,
            staged_uploads: staged_uploads.into(),
            lease: Arc::new(OnceCell::new()),
        }
    }

    pub async fn lease(&self) -> AppResult<&Arc<SandboxLease>> {
        self.lease
            .get_or_try_init(|| async {
                let lease = Arc::new(self.manager.acquire(&self.user_id, &self.workspace).await?);
                if !self.staged_uploads.is_empty() {
                    let client = &lease.manager.client;
                    let conn = &lease.conn;
                    futures::future::try_join_all(self.staged_uploads.iter().map(|item| {
                        let path = item.path.as_str();
                        let bytes = item.bytes.as_ref();
                        async move { client.write_bytes(conn, path, bytes).await }
                    }))
                    .await?;
                }
                Ok(lease)
            })
            .await
    }
}

#[derive(Clone)]
pub enum SandboxTarget {
    Ready(Arc<SandboxLease>),
    Lazy(Arc<LazySandbox>),
}

impl SandboxTarget {
    pub async fn lease(&self) -> AppResult<&Arc<SandboxLease>> {
        match self {
            Self::Ready(lease) => Ok(lease),
            Self::Lazy(lazy) => lazy.lease().await,
        }
    }
}

#[derive(Clone)]
pub struct E2bWorkspace {
    pub target: SandboxTarget,
    pub repo_dir: String,
    pub rt: tokio::runtime::Handle,
}

impl E2bWorkspace {
    fn with_lease<T, F, Fut>(&self, f: F) -> io::Result<T>
    where
        F: FnOnce(Arc<SandboxLease>) -> Fut,
        Fut: std::future::Future<Output = AppResult<T>>,
    {
        self.rt.block_on(async {
            let lease = self.target.lease().await.map_err(app_to_io)?;
            f(lease.clone()).await.map_err(app_to_io)
        })
    }
}

impl std::fmt::Debug for E2bWorkspace {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("E2bWorkspace")
            .field("repo_dir", &self.repo_dir)
            .finish()
    }
}

impl Workspace for E2bWorkspace {
    fn stat(&self, path: &Path) -> io::Result<Stat> {
        let abs = clean_posix_path(path).to_string_lossy().into_owned();
        let entry = self.with_lease(|lease| async move { lease.manager.client.stat(&lease.conn, &abs).await })?;
        Ok(match entry {
            None => Stat::Missing,
            Some(e) if e.is_file => Stat::File {
                size: e.size,
                read_only: false,
                modified: e
                    .mtime_ms
                    .and_then(|ms| u64::try_from(ms).ok())
                    .map(|ms| UNIX_EPOCH + Duration::from_millis(ms)),
            },
            Some(e) if e.is_dir => Stat::Dir,
            Some(_) => Stat::Other,
        })
    }

    fn read(&self, path: &Path, limit: u64) -> io::Result<Contents> {
        let abs = clean_posix_path(path).to_string_lossy().into_owned();
        let cap = usize::try_from(limit).unwrap_or(usize::MAX);
        self.rt.block_on(async {
            let lease = self.target.lease().await.map_err(app_to_io)?;
            let st = lease
                .manager
                .client
                .stat(&lease.conn, &abs)
                .await
                .map_err(app_to_io)?
                .ok_or_else(|| io::Error::new(ErrorKind::NotFound, format!("{abs}: not found")))?;
            if !st.is_file {
                return Err(io::Error::new(
                    ErrorKind::InvalidInput,
                    format!("{abs}: not a regular file"),
                ));
            }
            let (mut bytes, _) = lease
                .manager
                .client
                .read_bytes_prefix(&lease.conn, &abs, cap)
                .await
                .map_err(app_to_io)?;
            bytes.truncate(cap);
            Ok(Contents { bytes, size: st.size })
        })
    }

    fn write(&self, path: &Path, bytes: &[u8]) -> io::Result<()> {
        let abs = clean_posix_path(path).to_string_lossy().into_owned();
        self.with_lease(|lease| async move {
            lease.manager.client.write_bytes(&lease.conn, &abs, bytes).await
        })
    }

    fn remove(&self, path: &Path) -> io::Result<()> {
        let abs = clean_posix_path(path).to_string_lossy().into_owned();
        self.with_lease(|lease| async move { lease.manager.client.remove(&lease.conn, &abs).await })
    }

    fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
        let src = clean_posix_path(from).to_string_lossy().into_owned();
        let dst = clean_posix_path(to).to_string_lossy().into_owned();
        self.with_lease(|lease| async move {
            lease.manager.client.move_file(&lease.conn, &src, &dst).await
        })
    }

    fn canonical(&self, path: &Path) -> PathBuf {
        let joined = if path.is_absolute() {
            path.to_path_buf()
        } else {
            Path::new(&self.repo_dir).join(path)
        };
        clean_posix_path(&joined)
    }

    fn files(&self, root: &Path, glob: Option<&str>, listing: Listing) -> io::Result<Listed> {
        let root_clean = self.canonical(root);
        let root_str = root_clean.to_string_lossy().into_owned();
        match self.stat(&root_clean)? {
            Stat::Missing => {
                return Err(io::Error::new(
                    ErrorKind::NotFound,
                    format!("{root_str}: not found"),
                ));
            }
            Stat::File { .. } => {
                let keep = glob.is_none_or(|g| glob_matches(g, &root_clean));
                return Ok(Listed {
                    files: if keep { vec![root_clean] } else { Vec::new() },
                    failed: Vec::new(),
                });
            }
            Stat::Dir | Stat::Other => {}
        }

        let script = match listing {
            Listing::All => {
                "find . -name .git -prune -o -type f -print0"
            }
            Listing::Hidden => {
                "if [ -d .git ]; then git ls-files -z --cached --others --exclude-standard; else find . \\( -name .git -o -name node_modules -o -name target -o -name dist -o -name build -o -name .next -o -name .nuxt -o -name .venv -o -name venv -o -name __pycache__ -o -name .cache -o -name .turbo \\) -prune -o -type f -print0; fi"
            }
            Listing::Visible => {
                "if [ -d .git ]; then git ls-files -z --cached --others --exclude-standard; else find . \\( -name '.*' ! -name '.' -o -name node_modules -o -name target -o -name dist -o -name build -o -name venv -o -name __pycache__ -o -name coverage \\) -prune -o -type f -print0; fi"
            }
        };
        let (code, stdout, stderr) = self.with_lease(|lease| async move {
            lease
                .manager
                .client
                .run_oneshot(
                    &lease.conn,
                    "/bin/bash",
                    &["-c", script],
                    Some(&root_str),
                    None,
                    30,
                )
                .await
        })?;
        if code != 0 {
            return Err(io::Error::other(stderr.trim().to_string()));
        }
        let mut files = Vec::new();
        for raw in stdout.split('\0') {
            let trimmed = raw.trim_start_matches("./");
            if trimmed.is_empty() {
                continue;
            }
            let rel = Path::new(trimmed);
            if !listing.keeps(rel, false) {
                continue;
            }
            if matches!(listing, Listing::Visible)
                && rel
                    .components()
                    .any(|c| c.as_os_str().to_str().is_some_and(|s| hconfig::SKIP_DIRS.contains(&s)))
            {
                continue;
            }
            if glob.is_some_and(|g| !glob_matches(g, rel)) {
                continue;
            }
            files.push(root_clean.join(rel));
        }
        Ok(Listed {
            files,
            failed: Vec::new(),
        })
    }

    fn spawn(
        &self,
        _launcher: &Launcher,
        _dir: Option<&Path>,
        _program: &OsStr,
        _args: &[OsString],
        _how: Spawn,
    ) -> io::Result<Process> {
        Err(io::Error::new(
            ErrorKind::Unsupported,
            "remote execution uses RemoteShell",
        ))
    }
}

pub struct E2bRemoteShell {
    pub target: SandboxTarget,
    pub default_cwd: String,
}

#[async_trait]
impl RemoteShell for E2bRemoteShell {
    async fn run(&self, command: &str, cwd: Option<&str>, timeout_secs: Option<u64>) -> AppResult<(i32, String)> {
        let lease = self.target.lease().await?;
        let dir = cwd.unwrap_or(&self.default_cwd);
        let mut envs = HashMap::new();
        envs.insert("CI".to_string(), "1".to_string());
        envs.insert("TERM".to_string(), "dumb".to_string());
        envs.insert("NO_COLOR".to_string(), "1".to_string());
        let timeout = timeout_secs.unwrap_or(hconfig::TOOL_EXECUTION_TIMEOUT_SECS);
        let (code, stdout, stderr) = lease
            .manager
            .client
            .run_oneshot(
                &lease.conn,
                "sh",
                &["-c", command],
                Some(dir),
                Some(envs),
                timeout,
            )
            .await?;
        let mut combined = stdout;
        if !stderr.is_empty() {
            if !combined.is_empty() && !combined.ends_with('\n') {
                combined.push('\n');
            }
            combined.push_str(&stderr);
        }
        Ok((code, combined))
    }
}
