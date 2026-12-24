use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use bytes::{Buf, BufMut, Bytes, BytesMut};
use chrono::{DateTime, SecondsFormat, Utc};
use dashmap::DashMap;
use dashmap::mapref::entry::Entry;
use futures_util::FutureExt;
use futures_util::future::{BoxFuture, Shared};
use futures_util::stream::{BoxStream, StreamExt};
use orch_protocol::{
    CLOUD_DEFAULT_WORKSPACE, COMMAND_FOREGROUND_TIMEOUT_MS, DirEntryDto, E2B_IDLE_PAUSE_SECS,
    E2B_SANDBOX_SAFETY_TIMEOUT_SECS, FileContentResponseDto, MAX_ATTACHMENT_SOURCE_BYTES,
    MAX_DIR_ENTRIES, MAX_SEARCH_RESULTS, MAX_TEXT_FILE_BYTES, OrchError, OrchResult, SKIP_DIRS,
    classify_viewer_kind, is_vision_mime,
};
use orch_storage::{Storage, UpsertWorkspaceInput};
use reqwest::header::{CONTENT_TYPE, HeaderMap, HeaderValue};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};

use crate::FileWrittenCallback;
use crate::shared::{
    BgCommandRegistry, MAX_VISION_IMAGE_BYTES, apply_exact_replacement, apply_multi_replacements,
    build_grep_args, detect_mime_type, is_binary_file, merge_file_and_content_search,
    parse_grep_output, resolve_command_status, slice_text_lines, sort_dir_entries,
    validate_git_repo_url,
};
use crate::types::{
    CommandStatusResult, FileEditSpec, ListDirResult, ReadFileBytesResult, RunCommandResult,
    SearchFilesResult, ViewFileResult, WriteFileResult,
};

pub const SANDBOX_USER: &str = "user";
pub const E2B_WORKSPACE_ROOT: &str = "/home/user/workspace";
const E2B_API_BASE: &str = "https://api.e2b.app";
const ENVD_PORT: u16 = 49983;
const SWEEP_INTERVAL: Duration = Duration::from_secs(10);
const TIMEOUT_BUMP_INTERVAL_MS: u64 = 30_000;
const KILL_GRACE: Duration = Duration::from_secs(2);
const MAX_SYNC_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
const API_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone)]
pub struct CloudE2bConfig {
    pub api_key: String,
    pub template_id: String,
    pub max_leases_per_user: usize,
    pub max_leases_total: usize,
}

/// Connection details for one running E2B sandbox and its envd daemon.
#[derive(Debug, Clone)]
pub struct E2bSandboxHandle {
    pub sandbox_id: String,
    domain: String,
    envd_access_token: Option<String>,
    http: reqwest::Client,
    api_key: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiSandboxResponse {
    #[serde(alias = "sandboxID")]
    sandbox_id: String,
    sandbox_domain: Option<String>,
    envd_access_token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ConnectEnvelope {
    event: Option<ConnectEvent>,
}

#[derive(Debug, Deserialize)]
struct ConnectEvent {
    start: Option<ConnectStart>,
    data: Option<ConnectData>,
    end: Option<ConnectEnd>,
}

#[derive(Debug, Deserialize)]
struct ConnectStart {
    pid: u32,
}

#[derive(Debug, Deserialize)]
struct ConnectData {
    stdout: Option<String>,
    stderr: Option<String>,
    pty: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConnectEnd {
    #[serde(default)]
    exit_code: i32,
    #[serde(default)]
    exited: bool,
    status: Option<String>,
    error: Option<String>,
}

#[derive(Debug)]
enum ProcessEvent {
    Start(u32),
    Stdout(Vec<u8>),
    Stderr(Vec<u8>),
    Pty(Vec<u8>),
    End { exit_code: i32, message: Option<String> },
}

fn parse_process_event(payload: &[u8]) -> OrchResult<Vec<ProcessEvent>> {
    let envelope: ConnectEnvelope = serde_json::from_slice(payload)
        .map_err(|e| OrchError::upstream(format!("Invalid E2B process event: {e}")))?;
    let Some(event) = envelope.event else {
        return Ok(Vec::new());
    };
    let decode = |b64: String| {
        BASE64
            .decode(b64)
            .map_err(|e| OrchError::upstream(format!("Invalid E2B process output: {e}")))
    };
    let mut out = Vec::new();
    if let Some(start) = event.start {
        out.push(ProcessEvent::Start(start.pid));
    }
    if let Some(data) = event.data {
        if let Some(b64) = data.stdout {
            out.push(ProcessEvent::Stdout(decode(b64)?));
        }
        if let Some(b64) = data.stderr {
            out.push(ProcessEvent::Stderr(decode(b64)?));
        }
        if let Some(b64) = data.pty {
            out.push(ProcessEvent::Pty(decode(b64)?));
        }
    }
    if let Some(end) = event.end {
        // proto3 JSON omits `exited` when false: the process was killed by a signal.
        let exit_code = if end.exited { end.exit_code } else { -1 };
        let message = end.error.or_else(|| (!end.exited).then_some(end.status).flatten());
        out.push(ProcessEvent::End { exit_code, message });
    }
    Ok(out)
}

fn encode_connect_frame(payload: &Value) -> OrchResult<Vec<u8>> {
    let json_bytes = serde_json::to_vec(payload)
        .map_err(|e| OrchError::internal(format!("Failed to serialize Connect frame: {e}")))?;
    let len = u32::try_from(json_bytes.len())
        .map_err(|_| OrchError::payload_too_large("Connect payload exceeds u32 max"))?;
    let mut out = BytesMut::with_capacity(5 + json_bytes.len());
    out.put_u8(0);
    out.put_u32(len);
    out.put_slice(&json_bytes);
    Ok(out.to_vec())
}

/// Server-streaming Connect response from envd, decoded into process events.
struct ProcessStream {
    body: BoxStream<'static, reqwest::Result<Bytes>>,
    buf: BytesMut,
}

impl ProcessStream {
    /// Next batch of events, or `None` when the stream ended.
    async fn next(&mut self) -> Option<OrchResult<Vec<ProcessEvent>>> {
        loop {
            match self.decode_frames() {
                Ok(events) if !events.is_empty() => return Some(Ok(events)),
                Ok(_) => {}
                Err(err) => return Some(Err(err)),
            }
            match self.body.next().await? {
                Ok(chunk) => self.buf.extend_from_slice(&chunk),
                Err(e) => return Some(Err(OrchError::upstream(format!("E2B stream error: {e}")))),
            }
        }
    }

    fn decode_frames(&mut self) -> OrchResult<Vec<ProcessEvent>> {
        let mut out = Vec::new();
        while self.buf.len() >= 5 {
            let flags = self.buf[0];
            let len = u32::from_be_bytes([self.buf[1], self.buf[2], self.buf[3], self.buf[4]]) as usize;
            if self.buf.len() < 5 + len {
                break;
            }
            self.buf.advance(5);
            let payload = self.buf.split_to(len);
            if flags & 0b10 != 0 {
                if let Ok(trailer) = serde_json::from_slice::<Value>(&payload)
                    && let Some(err) = trailer.get("error")
                {
                    return Err(OrchError::upstream(format!("E2B Connect error: {err}")));
                }
                continue;
            }
            out.extend(parse_process_event(&payload)?);
        }
        Ok(out)
    }
}

/// Output of a short-lived command, each stream capped at `MAX_SYNC_OUTPUT_BYTES`.
#[derive(Debug, Clone)]
pub struct E2bCommandOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

fn push_capped(target: &mut Vec<u8>, bytes: &[u8]) {
    let room = MAX_SYNC_OUTPUT_BYTES.saturating_sub(target.len());
    target.extend_from_slice(&bytes[..bytes.len().min(room)]);
}

#[derive(Debug)]
pub struct E2bPtySession {
    pub pid: u32,
    pub output_rx: mpsc::Receiver<Vec<u8>>,
    pub exit_rx: oneshot::Receiver<i32>,
    sandbox: E2bSandboxHandle,
}

impl E2bPtySession {
    pub async fn send_input(&self, data: &[u8]) -> OrchResult<()> {
        self.sandbox.send_input(self.pid, data, true).await
    }

    pub async fn resize(&self, cols: u16, rows: u16) -> OrchResult<()> {
        self.sandbox.resize_pty(self.pid, cols, rows).await
    }

    pub async fn kill(&self) -> OrchResult<()> {
        self.sandbox.signal(self.pid, "SIGNAL_SIGKILL").await
    }
}

fn shell_quote(arg: &str) -> String {
    format!("'{}'", arg.replace('\'', "'\\''"))
}

async fn expect_success(resp: reqwest::Response, what: &str) -> OrchResult<reqwest::Response> {
    if resp.status().is_success() {
        return Ok(resp);
    }
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    Err(OrchError::upstream(format!("{what} HTTP {status}: {body}")))
}

impl E2bSandboxHandle {
    fn from_api(info: ApiSandboxResponse, http: &reqwest::Client, api_key: &str) -> Self {
        Self {
            sandbox_id: info.sandbox_id,
            domain: info.sandbox_domain.unwrap_or_else(|| "e2b.app".to_string()),
            envd_access_token: info.envd_access_token,
            http: http.clone(),
            api_key: api_key.to_string(),
        }
    }

    fn envd_url(&self, path: &str) -> String {
        format!("https://{ENVD_PORT}-{}.{}{path}", self.sandbox_id, self.domain)
    }

    fn envd_headers(&self, content_type: &'static str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
        h.insert("Connect-Protocol-Version", HeaderValue::from_static("1"));
        if let Some(tok) = &self.envd_access_token
            && let Ok(v) = HeaderValue::from_str(tok)
        {
            h.insert("X-Access-Token", v);
        }
        h
    }

    async fn envd_rpc(&self, method: &str, body: Value) -> OrchResult<Value> {
        let resp = self
            .http
            .post(self.envd_url(&format!("/process.Process/{method}")))
            .headers(self.envd_headers("application/json"))
            .timeout(API_TIMEOUT)
            .json(&body)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B {method} failed: {e}")))?;
        expect_success(resp, &format!("E2B {method}"))
            .await?
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid E2B {method} response: {e}")))
    }

    async fn api_post(&self, path: &str, body: Option<Value>, what: &str) -> OrchResult<reqwest::StatusCode> {
        let mut req = self
            .http
            .post(format!("{E2B_API_BASE}/sandboxes/{}{path}", self.sandbox_id))
            .header("X-API-Key", &self.api_key)
            .timeout(API_TIMEOUT);
        if let Some(b) = body {
            req = req.json(&b);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("{what} failed: {e}")))?;
        Ok(resp.status())
    }

    pub async fn set_timeout(&self, timeout_secs: u64) -> OrchResult<()> {
        let status = self
            .api_post("/timeout", Some(json!({ "timeout": timeout_secs })), "E2B timeout update")
            .await?;
        if !status.is_success() {
            return Err(OrchError::upstream(format!("E2B timeout update HTTP {status}")));
        }
        Ok(())
    }

    pub async fn pause(&self) -> OrchResult<()> {
        let status = self.api_post("/pause", None, "E2B pause").await?;
        // 409: already paused.
        if !status.is_success() && status != reqwest::StatusCode::CONFLICT {
            return Err(OrchError::upstream(format!("E2B pause HTTP {status}")));
        }
        Ok(())
    }

    pub async fn kill(&self) -> OrchResult<()> {
        kill_sandbox_by_id(&self.http, &self.api_key, &self.sandbox_id).await
    }

    /// `Some((is_dir, size))` for an existing path, `None` when it does not exist.
    pub async fn stat_path(&self, path: &str) -> OrchResult<Option<(bool, usize)>> {
        let resp = self
            .http
            .post(self.envd_url("/filesystem.Filesystem/Stat"))
            .headers(self.envd_headers("application/json"))
            .timeout(API_TIMEOUT)
            .json(&json!({ "path": path }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B stat failed: {e}")))?;
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let body: Value = expect_success(resp, "E2B stat")
            .await?
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid E2B stat response: {e}")))?;
        let entry = body.get("entry").unwrap_or(&body);
        let is_dir = entry
            .get("type")
            .and_then(Value::as_str)
            .is_some_and(|t| t.eq_ignore_ascii_case("FILE_TYPE_DIRECTORY"));
        let size = entry
            .get("size")
            .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()))
            .and_then(|n| usize::try_from(n).ok())
            .unwrap_or(0);
        Ok(Some((is_dir, size)))
    }

    /// Reads at most `max_bytes` of a file. Returns the bytes and the total file size.
    pub async fn read_file_bounded(&self, path: &str, max_bytes: usize) -> OrchResult<(Vec<u8>, usize)> {
        let (is_dir, total_size) = self
            .stat_path(path)
            .await?
            .ok_or_else(|| OrchError::not_found(format!("File not found: {path}")))?;
        if is_dir {
            return Err(OrchError::bad_request(format!("Path is a directory: {path}")));
        }
        let resp = self
            .http
            .get(self.envd_url("/files"))
            .headers(self.envd_headers("application/octet-stream"))
            .query(&[("path", path), ("username", SANDBOX_USER)])
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B file read failed: {e}")))?;
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            return Err(OrchError::not_found(format!("File not found: {path}")));
        }
        let mut stream = expect_success(resp, "E2B file read").await?.bytes_stream();
        let mut out = Vec::with_capacity(total_size.min(max_bytes));
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| OrchError::upstream(format!("E2B file read error: {e}")))?;
            let room = max_bytes - out.len();
            out.extend_from_slice(&chunk[..chunk.len().min(room)]);
            if out.len() >= max_bytes {
                break;
            }
        }
        Ok((out, total_size))
    }

    pub async fn write_file_bytes(&self, path: &str, content: &[u8]) -> OrchResult<()> {
        let boundary = format!("orch-{}", orch_protocol::new_id("b"));
        let mut body = Vec::with_capacity(content.len() + 256);
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"file\"\r\nContent-Type: application/octet-stream\r\n\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(content);
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

        let mut headers = self.envd_headers("application/octet-stream");
        let ct = HeaderValue::from_str(&format!("multipart/form-data; boundary={boundary}"))
            .map_err(|e| OrchError::internal(format!("Invalid multipart boundary: {e}")))?;
        headers.insert(CONTENT_TYPE, ct);
        let resp = self
            .http
            .post(self.envd_url("/files"))
            .headers(headers)
            .query(&[("path", path), ("username", SANDBOX_USER)])
            .body(body)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B file write failed: {e}")))?;
        expect_success(resp, "E2B file write").await?;
        Ok(())
    }

    async fn start_process(
        &self,
        payload: Value,
        timeout: Option<Duration>,
    ) -> OrchResult<(u32, Vec<ProcessEvent>, ProcessStream)> {
        let mut req = self
            .http
            .post(self.envd_url("/process.Process/Start"))
            .headers(self.envd_headers("application/connect+json"))
            .body(encode_connect_frame(&payload)?);
        if let Some(t) = timeout {
            req = req.timeout(t);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B process start failed: {e}")))?;
        let resp = expect_success(resp, "E2B process start").await?;
        let mut stream = ProcessStream {
            body: resp.bytes_stream().boxed(),
            buf: BytesMut::new(),
        };
        let mut early = Vec::new();
        while let Some(batch) = stream.next().await {
            let events = batch?;
            let pid = events.iter().find_map(|e| match e {
                ProcessEvent::Start(pid) => Some(*pid),
                _ => None,
            });
            early.extend(
                events
                    .into_iter()
                    .filter(|e| !matches!(e, ProcessEvent::Start(_))),
            );
            if let Some(pid) = pid {
                return Ok((pid, early, stream));
            }
        }
        Err(OrchError::upstream("E2B process ended before reporting a PID"))
    }

    fn process_payload(command: &str, cwd: &str, pty: Option<(u16, u16)>) -> Value {
        let mut payload = json!({
            "process": {
                "cmd": "/bin/bash",
                "args": if pty.is_some() { json!(["-l"]) } else { json!(["-l", "-c", command]) },
                "cwd": cwd,
                "envs": { "TERM": "xterm-256color" }
            },
            "stdin": true
        });
        if let (Some((cols, rows)), Some(obj)) = (pty, payload.as_object_mut()) {
            obj.insert("pty".to_string(), json!({ "size": { "cols": cols, "rows": rows } }));
        }
        payload
    }

    /// Runs a short command to completion.
    pub async fn run_command_sync(&self, command: &str, cwd: &str, timeout: Duration) -> OrchResult<E2bCommandOutput> {
        let (_, early, mut stream) = self
            .start_process(Self::process_payload(command, cwd, None), Some(timeout))
            .await?;
        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        let mut exit = None;
        let mut apply = |event: ProcessEvent| match event {
            ProcessEvent::Stdout(b) => push_capped(&mut stdout, &b),
            ProcessEvent::Stderr(b) => push_capped(&mut stderr, &b),
            ProcessEvent::End { exit_code, message } => {
                if let Some(m) = message {
                    push_capped(&mut stderr, m.as_bytes());
                }
                exit = Some(exit_code);
            }
            ProcessEvent::Start(_) | ProcessEvent::Pty(_) => {}
        };
        early.into_iter().for_each(&mut apply);
        while let Some(batch) = stream.next().await {
            batch?.into_iter().for_each(&mut apply);
        }
        let exit_code = exit.ok_or_else(|| OrchError::upstream("E2B command stream ended without an exit status"))?;
        Ok(E2bCommandOutput {
            exit_code,
            stdout: String::from_utf8_lossy(&stdout).into_owned(),
            stderr: String::from_utf8_lossy(&stderr).into_owned(),
        })
    }

    async fn start_background_command(
        &self,
        command: &str,
        cwd: &str,
        entry: Arc<crate::shared::BgCommandEntry<E2bCommandMeta>>,
    ) -> OrchResult<()> {
        let (pid, early, mut stream) = self
            .start_process(Self::process_payload(command, cwd, None), None)
            .await?;
        entry.with_meta(|m| m.pid = pid);
        let apply = move |entry: &crate::shared::BgCommandEntry<E2bCommandMeta>, event: ProcessEvent| match event {
            ProcessEvent::Stdout(b) | ProcessEvent::Stderr(b) => {
                entry.append_output(&String::from_utf8_lossy(&b));
            }
            ProcessEvent::End { exit_code, message } => {
                if let Some(m) = message {
                    entry.append_output(&format!("\n[{m}]\n"));
                }
                entry.mark_exited(exit_code);
            }
            ProcessEvent::Start(_) | ProcessEvent::Pty(_) => {}
        };
        for event in early {
            apply(&entry, event);
        }
        tokio::spawn(async move {
            while let Some(batch) = stream.next().await {
                match batch {
                    Ok(events) => events.into_iter().for_each(|e| apply(&entry, e)),
                    Err(err) => {
                        entry.append_output(&format!("\n[{err}]\n"));
                        break;
                    }
                }
            }
            // Stream closed without an end event (connection lost or sandbox paused).
            entry.mark_exited(-1);
        });
        Ok(())
    }

    pub async fn create_pty(&self, cols: u16, rows: u16, cwd: &str) -> OrchResult<E2bPtySession> {
        let (pid, early, mut stream) = self
            .start_process(Self::process_payload("", cwd, Some((cols, rows))), None)
            .await?;
        let (output_tx, output_rx) = mpsc::channel::<Vec<u8>>(256);
        let (exit_tx, exit_rx) = oneshot::channel::<i32>();
        tokio::spawn(async move {
            let mut exit_code = -1;
            let mut pending: Vec<ProcessEvent> = early;
            'outer: loop {
                for event in pending.drain(..) {
                    match event {
                        ProcessEvent::Pty(bytes) => {
                            if output_tx.send(bytes).await.is_err() {
                                return;
                            }
                        }
                        ProcessEvent::End { exit_code: code, .. } => {
                            exit_code = code;
                            break 'outer;
                        }
                        ProcessEvent::Start(_) | ProcessEvent::Stdout(_) | ProcessEvent::Stderr(_) => {}
                    }
                }
                match stream.next().await {
                    Some(Ok(events)) => pending = events,
                    Some(Err(_)) | None => break,
                }
            }
            let _ = exit_tx.send(exit_code);
        });
        Ok(E2bPtySession {
            pid,
            output_rx,
            exit_rx,
            sandbox: self.clone(),
        })
    }

    pub async fn send_input(&self, pid: u32, data: &[u8], is_pty: bool) -> OrchResult<()> {
        let encoded = BASE64.encode(data);
        let input = if is_pty {
            json!({ "pty": encoded })
        } else {
            json!({ "stdin": encoded })
        };
        self.envd_rpc("SendInput", json!({ "process": { "pid": pid }, "input": input }))
            .await
            .map(|_| ())
    }

    pub async fn close_stdin(&self, pid: u32) -> OrchResult<()> {
        self.envd_rpc("CloseStdin", json!({ "process": { "pid": pid } }))
            .await
            .map(|_| ())
    }

    pub async fn resize_pty(&self, pid: u32, cols: u16, rows: u16) -> OrchResult<()> {
        self.envd_rpc(
            "Update",
            json!({ "process": { "pid": pid }, "pty": { "size": { "cols": cols, "rows": rows } } }),
        )
        .await
        .map(|_| ())
    }

    pub async fn signal(&self, pid: u32, signal: &str) -> OrchResult<()> {
        self.envd_rpc("SendSignal", json!({ "process": { "pid": pid }, "signal": signal }))
            .await
            .map(|_| ())
    }
}

async fn kill_sandbox_by_id(http: &reqwest::Client, api_key: &str, sandbox_id: &str) -> OrchResult<()> {
    let resp = http
        .delete(format!("{E2B_API_BASE}/sandboxes/{sandbox_id}"))
        .header("X-API-Key", api_key)
        .timeout(API_TIMEOUT)
        .send()
        .await
        .map_err(|e| OrchError::upstream(format!("E2B kill failed: {e}")))?;
    if !resp.status().is_success() && resp.status() != reqwest::StatusCode::NOT_FOUND {
        return Err(OrchError::upstream(format!("E2B kill HTTP {}", resp.status())));
    }
    Ok(())
}

#[derive(Debug)]
struct SandboxLease {
    user_id: String,
    sandbox: E2bSandboxHandle,
    last_used_ms: AtomicU64,
    last_bump_ms: AtomicU64,
}

impl SandboxLease {
    /// Records activity; returns `true` when the sandbox timeout should be extended.
    fn touch(&self, now_ms: u64) -> bool {
        self.last_used_ms.store(now_ms, Ordering::Relaxed);
        let prev = self.last_bump_ms.load(Ordering::Relaxed);
        now_ms.saturating_sub(prev) >= TIMEOUT_BUMP_INTERVAL_MS
            && self
                .last_bump_ms
                .compare_exchange(prev, now_ms, Ordering::Relaxed, Ordering::Relaxed)
                .is_ok()
    }
}

#[derive(Debug)]
pub struct E2bCommandMeta {
    sandbox: E2bSandboxHandle,
    pid: u32,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

fn lease_key(user_id: &str, workspace_uri: &str) -> String {
    format!("{user_id}::{workspace_uri}")
}

type ProvisionFuture = Shared<BoxFuture<'static, OrchResult<E2bSandboxHandle>>>;

/// Owns E2B sandboxes per (user, workspace): provisioning, idle pausing, capacity and pins.
pub struct CloudE2bManager {
    config: CloudE2bConfig,
    http: reqwest::Client,
    storage: Storage,
    leases: DashMap<String, Arc<SandboxLease>>,
    inflight: DashMap<String, ProvisionFuture>,
    pins: DashMap<String, usize>,
    bg_registry: BgCommandRegistry<E2bCommandMeta>,
    sweep_stop: AtomicBool,
}

impl std::fmt::Debug for CloudE2bManager {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CloudE2bManager")
            .field("template", &self.config.template_id)
            .finish_non_exhaustive()
    }
}

/// Keeps a workspace's sandbox running while held (active run or open terminal).
pub struct SandboxPin {
    manager: Arc<CloudE2bManager>,
    key: String,
}

impl Drop for SandboxPin {
    fn drop(&mut self) {
        if let Entry::Occupied(mut e) = self.manager.pins.entry(self.key.clone()) {
            if *e.get() <= 1 {
                e.remove();
            } else {
                *e.get_mut() -= 1;
            }
        }
    }
}

impl CloudE2bManager {
    pub fn new(config: CloudE2bConfig, storage: Storage) -> OrchResult<Arc<Self>> {
        let http = reqwest::Client::builder()
            .pool_max_idle_per_host(32)
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| OrchError::internal(format!("Failed to build E2B HTTP client: {e}")))?;
        let manager = Arc::new(Self {
            config,
            http,
            storage,
            leases: DashMap::new(),
            inflight: DashMap::new(),
            pins: DashMap::new(),
            bg_registry: BgCommandRegistry::default(),
            sweep_stop: AtomicBool::new(false),
        });
        let sweeper = Arc::clone(&manager);
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(SWEEP_INTERVAL);
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                interval.tick().await;
                if sweeper.sweep_stop.load(Ordering::Relaxed) {
                    break;
                }
                sweeper.pause_idle_leases().await;
            }
        });
        Ok(manager)
    }

    #[must_use]
    pub fn pin(self: &Arc<Self>, user_id: &str, workspace_uri: &str) -> SandboxPin {
        let key = lease_key(user_id, workspace_uri);
        *self.pins.entry(key.clone()).or_insert(0) += 1;
        SandboxPin {
            manager: Arc::clone(self),
            key,
        }
    }

    fn is_pinned(&self, key: &str) -> bool {
        self.pins.contains_key(key)
    }

    fn touch(&self, lease: &SandboxLease) {
        if lease.touch(now_epoch_ms()) {
            let sandbox = lease.sandbox.clone();
            tokio::spawn(async move {
                if let Err(err) = sandbox.set_timeout(E2B_SANDBOX_SAFETY_TIMEOUT_SECS).await {
                    tracing::warn!(error = %err, sandbox_id = sandbox.sandbox_id, "E2B timeout bump failed");
                }
            });
        }
    }

    /// Forgets a lease after envd errors so the next call reconnects or recreates the sandbox.
    fn invalidate(&self, user_id: &str, workspace_uri: &str, sandbox_id: &str) {
        self.leases
            .remove_if(&lease_key(user_id, workspace_uri), |_, l| l.sandbox.sandbox_id == sandbox_id);
    }

    /// Returns the workspace's sandbox, resuming or creating it once even under concurrent callers.
    pub async fn sandbox_for(
        self: &Arc<Self>,
        user_id: &str,
        workspace_uri: &str,
        init_git: bool,
    ) -> OrchResult<E2bSandboxHandle> {
        let key = lease_key(user_id, workspace_uri);
        if !init_git && let Some(lease) = self.leases.get(&key).map(|l| Arc::clone(l.value())) {
            self.touch(&lease);
            return Ok(lease.sandbox.clone());
        }
        let provision = match self.inflight.entry(key.clone()) {
            Entry::Occupied(e) => e.get().clone(),
            Entry::Vacant(v) => {
                let (tx, rx) = oneshot::channel();
                let shared = async move {
                    rx.await
                        .unwrap_or_else(|_| Err(OrchError::internal("Sandbox provisioning task aborted")))
                }
                .boxed()
                .shared();
                v.insert(shared.clone());
                let manager = Arc::clone(self);
                let (uid, uri) = (user_id.to_string(), workspace_uri.to_string());
                // Detached: a disconnecting caller must not cancel provisioning for other waiters.
                tokio::spawn(async move {
                    let res = manager.provision(&uid, &uri, &key, init_git).await;
                    manager.inflight.remove(&key);
                    let _ = tx.send(res);
                });
                shared
            }
        };
        provision.await
    }

    async fn provision(
        &self,
        user_id: &str,
        workspace_uri: &str,
        key: &str,
        init_git: bool,
    ) -> OrchResult<E2bSandboxHandle> {
        let workspace = match self.storage.get_workspace(user_id, workspace_uri).await? {
            Some(ws) => ws,
            None if workspace_uri == CLOUD_DEFAULT_WORKSPACE => {
                self.storage
                    .upsert_workspace(&UpsertWorkspaceInput {
                        user_id: user_id.to_string(),
                        workspace_uri: workspace_uri.to_string(),
                        label: None,
                        repo_url: None,
                    })
                    .await?
            }
            None => {
                return Err(OrchError::not_found(format!(
                    "Workspace not found: {workspace_uri}"
                )));
            }
        };

        self.make_room(user_id, key).await?;

        let resumed = match &workspace.sandbox_id {
            Some(id) => self.resume_sandbox(id).await?,
            None => None,
        };
        let (sandbox, fresh) = match resumed {
            Some(sb) => (sb, false),
            None => {
                if let Some(old) = &workspace.sandbox_id {
                    tracing::warn!(user_id, workspace_uri, sandbox_id = old, "E2B sandbox expired; creating a new one");
                }
                (self.create_sandbox(user_id, workspace_uri).await?, true)
            }
        };

        let prepared = async {
            if fresh || init_git {
                self.initialize_workspace_dir(
                    &sandbox,
                    workspace.repo_url.as_deref(),
                    init_git || workspace_uri != CLOUD_DEFAULT_WORKSPACE,
                )
                .await?;
            }
            if workspace.sandbox_id.as_deref() != Some(sandbox.sandbox_id.as_str())
                && !self
                    .storage
                    .set_workspace_sandbox_id(user_id, workspace_uri, &sandbox.sandbox_id)
                    .await?
            {
                return Err(OrchError::not_found(format!(
                    "Workspace not found: {workspace_uri}"
                )));
            }
            Ok(())
        }
        .await;
        if let Err(err) = prepared {
            if fresh && let Err(kill_err) = sandbox.kill().await {
                tracing::error!(error = %kill_err, sandbox_id = sandbox.sandbox_id, "failed to discard sandbox");
            }
            return Err(err);
        }

        let now_ms = now_epoch_ms();
        self.leases.insert(
            key.to_string(),
            Arc::new(SandboxLease {
                user_id: user_id.to_string(),
                sandbox: sandbox.clone(),
                last_used_ms: AtomicU64::new(now_ms),
                last_bump_ms: AtomicU64::new(now_ms),
            }),
        );
        Ok(sandbox)
    }

    /// Resumes a paused sandbox. `None` when E2B no longer has it.
    async fn resume_sandbox(&self, sandbox_id: &str) -> OrchResult<Option<E2bSandboxHandle>> {
        let resp = self
            .http
            .post(format!("{E2B_API_BASE}/sandboxes/{sandbox_id}/connect"))
            .header("X-API-Key", &self.config.api_key)
            .timeout(API_TIMEOUT)
            .json(&json!({ "timeout": E2B_SANDBOX_SAFETY_TIMEOUT_SECS }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B connect failed: {e}")))?;
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let info: ApiSandboxResponse = expect_success(resp, "E2B connect")
            .await?
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid E2B connect response: {e}")))?;
        Ok(Some(E2bSandboxHandle::from_api(info, &self.http, &self.config.api_key)))
    }

    async fn create_sandbox(&self, user_id: &str, workspace_uri: &str) -> OrchResult<E2bSandboxHandle> {
        let resp = self
            .http
            .post(format!("{E2B_API_BASE}/sandboxes"))
            .header("X-API-Key", &self.config.api_key)
            .timeout(API_TIMEOUT)
            .json(&json!({
                "templateID": self.config.template_id,
                "timeout": E2B_SANDBOX_SAFETY_TIMEOUT_SECS,
                "autoPause": true,
                "metadata": { "userId": user_id, "workspaceUri": workspace_uri }
            }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B sandbox creation failed: {e}")))?;
        let info: ApiSandboxResponse = expect_success(resp, "E2B sandbox creation")
            .await?
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid E2B create response: {e}")))?;
        Ok(E2bSandboxHandle::from_api(info, &self.http, &self.config.api_key))
    }

    async fn initialize_workspace_dir(
        &self,
        sandbox: &E2bSandboxHandle,
        repo_url: Option<&str>,
        init_git: bool,
    ) -> OrchResult<()> {
        let root = shell_quote(E2B_WORKSPACE_ROOT);
        let safe_dir = format!(
            "(git config --global --get-all safe.directory | grep -Fxq {root}) || git config --global --add safe.directory {root}"
        );
        let script = match repo_url.map(validate_git_repo_url).transpose()? {
            Some(repo) => format!(
                "set -e\nmkdir -p {root}\nif [ ! -d {root}/.git ]; then\n  TMP=$(mktemp -d {root}.clone.XXXXXX)\n  if git clone --depth 1 {repo} \"$TMP\"; then rm -rf {root} && mv \"$TMP\" {root}; else rm -rf \"$TMP\"; exit 1; fi\nfi\n{safe_dir}",
                repo = shell_quote(&repo)
            ),
            None if init_git => format!(
                "set -e\nmkdir -p {root}\ncd {root}\n[ -d .git ] || git init -q\n{safe_dir}"
            ),
            None => format!("mkdir -p {root}"),
        };
        let res = sandbox
            .run_command_sync(&script, "/home/user", Duration::from_secs(120))
            .await?;
        if res.exit_code != 0 {
            let detail = if res.stderr.trim().is_empty() {
                res.stdout
            } else {
                res.stderr
            };
            return Err(OrchError::bad_request(format!(
                "Failed to prepare workspace: {}",
                detail.trim()
            )));
        }
        Ok(())
    }

    /// Pauses least-recently-used, unpinned sandboxes until a new one fits under the caps.
    async fn make_room(&self, user_id: &str, key: &str) -> OrchResult<()> {
        let mut candidates: Vec<(String, Arc<SandboxLease>)> = self
            .leases
            .iter()
            .filter(|e| e.key() != key)
            .map(|e| (e.key().clone(), Arc::clone(e.value())))
            .collect();
        candidates.sort_by_key(|(_, l)| l.last_used_ms.load(Ordering::Relaxed));

        let inflight_total = self.inflight.len().saturating_sub(1);
        let user_prefix = format!("{user_id}::");
        let inflight_user = self
            .inflight
            .iter()
            .filter(|e| e.key() != key && e.key().starts_with(&user_prefix))
            .count();
        let mut user_count = candidates.iter().filter(|(_, l)| l.user_id == user_id).count() + inflight_user;
        let mut total_count = candidates.len() + inflight_total;

        let mut to_pause = Vec::new();
        for (lease_key, lease) in &candidates {
            let over_user = user_count >= self.config.max_leases_per_user && lease.user_id == user_id;
            let over_total = total_count >= self.config.max_leases_total;
            if !(over_user || over_total) || self.is_pinned(lease_key) {
                continue;
            }
            self.leases.remove(lease_key);
            if lease.user_id == user_id {
                user_count -= 1;
            }
            total_count -= 1;
            to_pause.push(Arc::clone(lease));
        }
        for lease in to_pause {
            if let Err(err) = lease.sandbox.pause().await {
                tracing::warn!(error = %err, sandbox_id = lease.sandbox.sandbox_id, "E2B pause failed");
            }
        }
        if user_count >= self.config.max_leases_per_user || total_count >= self.config.max_leases_total {
            return Err(OrchError::unavailable(
                "All sandboxes are busy right now; try again when a run finishes.",
            ));
        }
        Ok(())
    }

    async fn pause_idle_leases(&self) {
        let now_ms = now_epoch_ms();
        let cutoff = now_ms.saturating_sub(E2B_IDLE_PAUSE_SECS * 1000);
        let mut to_pause = Vec::new();
        let leases: Vec<(String, Arc<SandboxLease>)> = self
            .leases
            .iter()
            .map(|e| (e.key().clone(), Arc::clone(e.value())))
            .collect();
        for (key, lease) in leases {
            if self.is_pinned(&key) {
                self.touch(&lease);
            } else if lease.last_used_ms.load(Ordering::Relaxed) < cutoff
                && self.leases.remove(&key).is_some()
            {
                to_pause.push(lease);
            }
        }
        for lease in to_pause {
            if let Err(err) = lease.sandbox.pause().await {
                tracing::warn!(error = %err, sandbox_id = lease.sandbox.sandbox_id, "E2B pause failed");
            }
        }
    }

    /// Destroys a workspace's sandbox (workspace deletion).
    pub async fn kill_sandbox(
        &self,
        user_id: &str,
        workspace_uri: &str,
        known_sandbox_id: Option<&str>,
    ) -> OrchResult<()> {
        let key = lease_key(user_id, workspace_uri);
        let pending = self.inflight.get(&key).map(|e| e.value().clone());
        let provisioned = match pending {
            Some(fut) => fut.await.ok().map(|sb| sb.sandbox_id),
            None => None,
        };
        let lease = self.leases.remove(&key).map(|(_, l)| l);
        let mut ids: Vec<String> = lease
            .map(|l| l.sandbox.sandbox_id.clone())
            .into_iter()
            .chain(provisioned)
            .chain(known_sandbox_id.map(ToOwned::to_owned))
            .collect();
        ids.sort();
        ids.dedup();
        self.bg_registry
            .retain(|entry| entry.with_meta(|m| !ids.contains(&m.sandbox.sandbox_id)));
        for id in ids {
            kill_sandbox_by_id(&self.http, &self.config.api_key, &id).await?;
        }
        Ok(())
    }

    /// Stops the idle sweep and pauses every leased sandbox (server shutdown).
    pub async fn pause_all(&self) {
        self.sweep_stop.store(true, Ordering::Relaxed);
        let leases: Vec<Arc<SandboxLease>> = self.leases.iter().map(|e| Arc::clone(e.value())).collect();
        self.leases.clear();
        let results = futures_util::future::join_all(leases.iter().map(|l| l.sandbox.pause())).await;
        for (lease, res) in leases.iter().zip(results) {
            if let Err(err) = res {
                tracing::warn!(error = %err, sandbox_id = lease.sandbox.sandbox_id, "E2B pause on shutdown failed");
            }
        }
    }
}

/// Workspace tools backed by the user's E2B sandbox. Holding a driver pins the sandbox.
#[derive(Clone)]
pub struct E2bExecDriver {
    user_id: String,
    pub workspace_uri: String,
    manager: Arc<CloudE2bManager>,
    _pin: Arc<SandboxPin>,
    on_file_written: FileWrittenCallback,
}

impl std::fmt::Debug for E2bExecDriver {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("E2bExecDriver")
            .field("user_id", &self.user_id)
            .field("workspace_uri", &self.workspace_uri)
            .finish_non_exhaustive()
    }
}

fn confine_path(input: &str) -> OrchResult<String> {
    let raw = input.trim().replace('\\', "/");
    let combined = if raw.starts_with('/') {
        raw
    } else {
        format!("{E2B_WORKSPACE_ROOT}/{raw}")
    };
    let mut stack: Vec<&str> = Vec::new();
    for seg in combined.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop();
            }
            s => stack.push(s),
        }
    }
    let resolved = format!("/{}", stack.join("/"));
    if resolved == E2B_WORKSPACE_ROOT || resolved.starts_with(&format!("{E2B_WORKSPACE_ROOT}/")) {
        Ok(resolved)
    } else {
        Err(OrchError::bad_request(format!(
            "Path \"{input}\" is outside the workspace ({E2B_WORKSPACE_ROOT}); use a relative path"
        )))
    }
}

fn to_rel_path(abs_path: &str) -> String {
    abs_path
        .strip_prefix(E2B_WORKSPACE_ROOT)
        .map(|rest| rest.trim_start_matches('/'))
        .filter(|rest| !rest.is_empty())
        .unwrap_or(".")
        .to_string()
}

impl E2bExecDriver {
    #[must_use]
    pub fn new(
        manager: &Arc<CloudE2bManager>,
        user_id: &str,
        workspace_uri: &str,
        on_file_written: FileWrittenCallback,
    ) -> Self {
        Self {
            user_id: user_id.to_string(),
            workspace_uri: workspace_uri.to_string(),
            manager: Arc::clone(manager),
            _pin: Arc::new(manager.pin(user_id, workspace_uri)),
            on_file_written,
        }
    }

    async fn sandbox(&self) -> OrchResult<E2bSandboxHandle> {
        self.manager
            .sandbox_for(&self.user_id, &self.workspace_uri, false)
            .await
    }

    /// Drops the lease after upstream failures so the next call reconnects.
    fn checked<T>(&self, sandbox: &E2bSandboxHandle, res: OrchResult<T>) -> OrchResult<T> {
        if matches!(res, Err(OrchError::Upstream(_))) {
            self.manager
                .invalidate(&self.user_id, &self.workspace_uri, &sandbox.sandbox_id);
        }
        res
    }

    pub async fn view_file(
        &self,
        file_path: &str,
        start_line: Option<usize>,
        end_line: Option<usize>,
        allow_vision: bool,
    ) -> OrchResult<ViewFileResult> {
        let target = confine_path(file_path)?;
        let sb = self.sandbox().await?;
        let read = sb
            .read_file_bounded(&target, MAX_TEXT_FILE_BYTES.max(MAX_VISION_IMAGE_BYTES))
            .await;
        let (bytes, size_bytes) = self.checked(&sb, read)?;
        let rel_path = to_rel_path(&target);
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

    async fn write_confined(&self, target: &str, content: &str) -> OrchResult<String> {
        let sb = self.sandbox().await?;
        let res = sb.write_file_bytes(target, content.as_bytes()).await;
        self.checked(&sb, res)?;
        let rel = to_rel_path(target);
        (self.on_file_written)(&rel);
        Ok(rel)
    }

    pub async fn write_file(&self, file_path: &str, content: &str) -> OrchResult<WriteFileResult> {
        let target = confine_path(file_path)?;
        let path = self.write_confined(&target, content).await?;
        Ok(WriteFileResult {
            path,
            bytes: content.len(),
        })
    }

    async fn read_text(&self, target: &str, display: &str) -> OrchResult<String> {
        let sb = self.sandbox().await?;
        let read = sb.read_file_bounded(target, MAX_TEXT_FILE_BYTES + 1).await;
        let (bytes, size) = self.checked(&sb, read)?;
        if size > MAX_TEXT_FILE_BYTES {
            return Err(OrchError::bad_request(format!(
                "{display} is larger than {MAX_TEXT_FILE_BYTES} bytes; edit it with run_command instead"
            )));
        }
        String::from_utf8(bytes)
            .map_err(|_| OrchError::bad_request(format!("{display} is not valid UTF-8 text")))
    }

    pub async fn replace_file_content(
        &self,
        file_path: &str,
        target_text: &str,
        replacement: &str,
    ) -> OrchResult<String> {
        let target = confine_path(file_path)?;
        let current = self.read_text(&target, file_path).await?;
        let next = apply_exact_replacement(&current, target_text, replacement, &to_rel_path(&target))?;
        self.write_confined(&target, &next).await
    }

    pub async fn multi_replace_file_content(
        &self,
        file_path: &str,
        edits: &[FileEditSpec],
    ) -> OrchResult<String> {
        let target = confine_path(file_path)?;
        let current = self.read_text(&target, file_path).await?;
        let next = apply_multi_replacements(&current, edits, &to_rel_path(&target))?;
        self.write_confined(&target, &next).await
    }

    pub async fn list_dir(
        &self,
        dir: Option<&str>,
        depth: usize,
        max_entries: usize,
    ) -> OrchResult<ListDirResult> {
        let target = confine_path(dir.unwrap_or("."))?;
        let prune = SKIP_DIRS
            .iter()
            .map(|d| format!("-name {}", shell_quote(d)))
            .collect::<Vec<_>>()
            .join(" -o ");
        let t = shell_quote(&target);
        let cmd = format!(
            "[ -d {t} ] || {{ echo 'Directory not found' >&2; exit 3; }}\nfind {t} -mindepth 1 -maxdepth {depth} \\( {prune} \\) -prune -o -printf '%y\\t%s\\t%T@\\t%p\\0' | head -z -n {}",
            max_entries + 1
        );
        let sb = self.sandbox().await?;
        let res = sb
            .run_command_sync(&cmd, E2B_WORKSPACE_ROOT, Duration::from_secs(25))
            .await;
        let res = self.checked(&sb, res)?;
        if res.exit_code == 3 {
            return Err(OrchError::not_found(format!(
                "Directory not found: {}",
                dir.unwrap_or(".")
            )));
        }

        let mut entries = Vec::new();
        let mut truncated = false;
        for record in res.stdout.split('\0').filter(|r| !r.is_empty()) {
            let mut parts = record.splitn(4, '\t');
            let (Some(kind), Some(size), Some(mtime), Some(abs_path)) =
                (parts.next(), parts.next(), parts.next(), parts.next())
            else {
                continue;
            };
            if entries.len() >= max_entries {
                truncated = true;
                break;
            }
            let rel = to_rel_path(abs_path);
            let is_dir = kind == "d";
            entries.push(DirEntryDto {
                name: rel.rsplit('/').next().unwrap_or(&rel).to_string(),
                is_dir,
                size_bytes: if is_dir { None } else { size.parse().ok() },
                modified_at: mtime.parse::<f64>().ok().and_then(|secs| {
                    DateTime::<Utc>::from_timestamp_millis((secs * 1000.0) as i64)
                        .map(|dt| dt.to_rfc3339_opts(SecondsFormat::Millis, true))
                }),
                path: rel,
            });
        }
        sort_dir_entries(&mut entries);
        Ok(ListDirResult { entries, truncated })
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
        let target = to_rel_path(&confine_path(sub_path.unwrap_or("."))?);
        let args = build_grep_args(needle, &target, is_regex, glob)
            .iter()
            .map(|a| shell_quote(a))
            .collect::<Vec<_>>()
            .join(" ");
        let cmd = format!(
            "cd {} && grep {args} | head -n {}",
            shell_quote(E2B_WORKSPACE_ROOT),
            MAX_SEARCH_RESULTS + 1
        );
        let sb = self.sandbox().await?;
        let res = sb
            .run_command_sync(&cmd, E2B_WORKSPACE_ROOT, Duration::from_secs(25))
            .await;
        let res = self.checked(&sb, res)?;
        if res.stdout.trim().is_empty() && !res.stderr.trim().is_empty() {
            return Err(OrchError::bad_request(format!(
                "Search failed: {}",
                res.stderr.trim()
            )));
        }
        let (matches, truncated) = parse_grep_output(&res.stdout, MAX_SEARCH_RESULTS);
        Ok(SearchFilesResult { matches, truncated })
    }

    pub async fn run_command(&self, command: &str, cwd_rel: Option<&str>) -> OrchResult<RunCommandResult> {
        let cwd = confine_path(cwd_rel.unwrap_or("."))?;
        let sb = self.sandbox().await?;
        let entry = self.manager.bg_registry.register(
            &self.user_id,
            E2bCommandMeta {
                sandbox: sb.clone(),
                pid: 0,
            },
        );
        let started = sb.start_background_command(command, &cwd, Arc::clone(&entry)).await;
        self.checked(&sb, started)?;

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

    fn command(&self, command_id: &str) -> OrchResult<(Arc<crate::shared::BgCommandEntry<E2bCommandMeta>>, E2bSandboxHandle, u32)> {
        let entry = self.manager.bg_registry.get(command_id, &self.user_id)?;
        let (sandbox, pid) = entry.with_meta(|m| (m.sandbox.clone(), m.pid));
        Ok((entry, sandbox, pid))
    }

    pub async fn get_command_status(
        &self,
        command_id: &str,
        wait_secs: u64,
    ) -> OrchResult<CommandStatusResult> {
        let (entry, _, _) = self.command(command_id)?;
        Ok(resolve_command_status(&entry, wait_secs).await)
    }

    pub async fn send_command_input(&self, command_id: &str, input: &str, eof: bool) -> OrchResult<()> {
        let (entry, sandbox, pid) = self.command(command_id)?;
        if entry.exit_code().is_some() {
            return Err(OrchError::bad_request(format!(
                "Command {command_id} has already exited"
            )));
        }
        if !input.is_empty() {
            sandbox.send_input(pid, input.as_bytes(), false).await?;
        }
        if eof {
            sandbox.close_stdin(pid).await?;
        }
        Ok(())
    }

    pub async fn kill_command(&self, command_id: &str) -> OrchResult<()> {
        let (entry, sandbox, pid) = self.command(command_id)?;
        if entry.exit_code().is_some() {
            return Ok(());
        }
        sandbox.signal(pid, "SIGNAL_SIGTERM").await?;
        if entry.wait_exit(KILL_GRACE).await.is_none() {
            sandbox.signal(pid, "SIGNAL_SIGKILL").await?;
        }
        Ok(())
    }

    pub async fn read_file_bytes(&self, file_path: &str) -> OrchResult<ReadFileBytesResult> {
        let target = confine_path(file_path)?;
        let sb = self.sandbox().await?;
        let read = sb
            .read_file_bounded(&target, MAX_ATTACHMENT_SOURCE_BYTES + 1)
            .await;
        let (bytes, size) = self.checked(&sb, read)?;
        if size > MAX_ATTACHMENT_SOURCE_BYTES {
            return Err(OrchError::payload_too_large(format!(
                "File exceeds max download size of {MAX_ATTACHMENT_SOURCE_BYTES} bytes"
            )));
        }
        let mime = detect_mime_type(&target, &bytes);
        Ok(ReadFileBytesResult { bytes, mime })
    }

    pub async fn read_file_content(&self, file_path: &str) -> OrchResult<FileContentResponseDto> {
        let target = confine_path(file_path)?;
        let sb = self.sandbox().await?;
        let read = sb.read_file_bounded(&target, MAX_TEXT_FILE_BYTES).await;
        let (bytes, size_bytes) = self.checked(&sb, read)?;
        let rel_path = to_rel_path(&target);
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

    pub async fn search_files(&self, query: &str) -> OrchResult<SearchFilesResult> {
        let (listed, content) = tokio::try_join!(
            self.list_dir(None, 8, MAX_DIR_ENTRIES),
            self.search(query, None, false, None)
        )?;
        let file_paths: Vec<String> = listed
            .entries
            .into_iter()
            .filter(|e| !e.is_dir)
            .map(|e| e.path)
            .collect();
        let (matches, truncated) =
            merge_file_and_content_search(query.trim(), &file_paths, content.matches, content.truncated);
        Ok(SearchFilesResult { matches, truncated })
    }
}
