use std::collections::HashSet;
use std::mem::DropGuard;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use bytes::{BufMut, BytesMut};
use chrono::{DateTime, SecondsFormat, Utc};
use dashmap::DashMap;
use futures_util::StreamExt;
use orch_protocol::{
    CLOUD_DEFAULT_WORKSPACE, COMMAND_FOREGROUND_TIMEOUT_MS, DirEntryDto, E2B_IDLE_PAUSE_SECS,
    E2B_SANDBOX_SAFETY_TIMEOUT_SECS, FileContentResponseDto,
    MAX_ATTACHMENT_SOURCE_BYTES, MAX_DIR_ENTRIES, MAX_SEARCH_RESULTS, MAX_TEXT_FILE_BYTES,
    OrchError, OrchResult, SKIP_DIRS, classify_viewer_kind,
};
use reqwest::header::{CONTENT_TYPE, HeaderMap, HeaderValue};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{Mutex as AsyncMutex, Notify, mpsc};
use uuid::Uuid;

use crate::shared::{
    BgCommandRegistry, MAX_VISION_IMAGE_BYTES, apply_exact_replacement, apply_multi_replacements,
    build_grep_args, detect_mime_type, is_binary_file, is_vision_mime,
    merge_file_and_content_search, parse_grep_output, resolve_command_status, slice_text_lines,
    sort_dir_entries, validate_git_repo_url,
};
use crate::types::{
    CommandStatusResult, FileEditSpec, ListDirResult, ReadFileBytesResult, RunCommandResult,
    SearchFilesResult, ViewFileResult, WriteFileResult,
};

pub const SANDBOX_USER: &str = "user";
pub const E2B_WORKSPACE_ROOT: &str = "/home/user/workspace";
const E2B_API_BASE: &str = "https://api.e2b.app";
const DEFAULT_SANDBOX_DOMAIN: &str = "e2b.app";
const SWEEP_INTERVAL: Duration = Duration::from_secs(10);
const TIMEOUT_BUMP_INTERVAL_MS: u64 = 30_000;

#[derive(Debug, Clone)]
pub struct CloudE2bConfig {
    pub e2b_api_key: String,
    pub e2b_template_id: String,
    pub max_sandbox_leases_per_user: usize,
    pub max_sandbox_leases_total: usize,
}

#[derive(Debug, Clone)]
pub struct E2bSandboxHandle {
    pub sandbox_id: String,
    pub domain: String,
    pub envd_access_token: Option<String>,
    http: reqwest::Client,
    api_key: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiSandboxResponse {
    #[serde(alias = "sandboxID")]
    sandbox_id: String,
    #[serde(default)]
    sandbox_domain: Option<String>,
    #[serde(default)]
    envd_access_token: Option<String>,
    #[serde(default)]
    state: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConnectStartResponse {
    #[serde(default)]
    event: Option<ConnectProcessEvent>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConnectProcessEvent {
    #[serde(default)]
    start: Option<ConnectStartInfo>,
    #[serde(default)]
    data: Option<ConnectDataInfo>,
    #[serde(default)]
    end: Option<ConnectEndInfo>,
}

#[derive(Debug, Deserialize)]
struct ConnectStartInfo {
    pid: u32,
}

#[derive(Debug, Deserialize)]
struct ConnectDataInfo {
    #[serde(default)]
    stdout: Option<String>,
    #[serde(default)]
    stderr: Option<String>,
    #[serde(default)]
    pty: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConnectEndInfo {
    #[serde(default)]
    exit_code: Option<i32>,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct E2bCommandOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug)]
pub struct E2bPtySession {
    pub pid: u32,
    pub output_rx: mpsc::Receiver<Vec<u8>>,
    pub exit_rx: tokio::sync::oneshot::Receiver<i32>,
    sandbox: E2bSandboxHandle,
}

impl E2bPtySession {
    pub async fn send_input(&self, data: &[u8]) -> OrchResult<()> {
        self.sandbox.send_process_input(self.pid, data, true).await
    }

    pub async fn resize(&self, cols: u16, rows: u16) -> OrchResult<()> {
        self.sandbox.resize_pty(self.pid, cols, rows).await
    }

    pub async fn kill(&self) {
        let _ = self.sandbox.kill_process(self.pid).await;
    }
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

fn decode_connect_frames(buf: &mut BytesMut) -> OrchResult<Vec<Value>> {
    let mut out = Vec::new();
    while buf.len() >= 5 {
        let flags = buf[0];
        let len = u32::from_be_bytes([buf[1], buf[2], buf[3], buf[4]]) as usize;
        if buf.len() < 5 + len {
            break;
        }
        let _ = buf.split_to(5);
        let payload = buf.split_to(len);
        if flags & 0b10 != 0 {
            // End-of-stream trailer frame
            if let Ok(trailer) = serde_json::from_slice::<Value>(&payload)
                && let Some(err) = trailer.get("error")
            {
                return Err(OrchError::upstream(format!("E2B Connect error: {err}")));
            }
            continue;
        }
        if let Ok(val) = serde_json::from_slice::<Value>(&payload) {
            out.push(val);
        }
    }
    Ok(out)
}

impl E2bSandboxHandle {
    fn envd_url(&self, path: &str) -> String {
        format!("https://49983-{}.{}{path}", self.sandbox_id, self.domain)
    }

    fn envd_headers(&self, content_type: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        if let Ok(ct) = HeaderValue::from_str(content_type) {
            h.insert(CONTENT_TYPE, ct);
        }
        if let Some(tok) = &self.envd_access_token
            && let Ok(v) = HeaderValue::from_str(tok)
        {
            h.insert("X-Access-Token", v);
        }
        h
    }

    pub async fn is_running(&self) -> bool {
        let url = format!("{E2B_API_BASE}/sandboxes/{}", self.sandbox_id);
        let Ok(resp) = self
            .http
            .get(&url)
            .header("X-API-Key", &self.api_key)
            .timeout(Duration::from_secs(10))
            .send()
            .await
        else {
            return false;
        };
        if !resp.status().is_success() {
            return false;
        }
        match resp.json::<ApiSandboxResponse>().await {
            Ok(info) => info.state.as_deref().unwrap_or("running") == "running",
            Err(_) => false,
        }
    }

    pub async fn set_timeout(&self, timeout_secs: u64) -> OrchResult<()> {
        let url = format!("{E2B_API_BASE}/sandboxes/{}/timeout", self.sandbox_id);
        let resp = self
            .http
            .post(&url)
            .header("X-API-Key", &self.api_key)
            .json(&json!({ "timeout": timeout_secs }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B timeout update failed: {e}")))?;
        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "E2B timeout update HTTP {}",
                resp.status()
            )));
        }
        Ok(())
    }

    pub async fn pause(&self) -> OrchResult<()> {
        let url = format!("{E2B_API_BASE}/sandboxes/{}/pause", self.sandbox_id);
        let resp = self
            .http
            .post(&url)
            .header("X-API-Key", &self.api_key)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B pause failed: {e}")))?;
        if !resp.status().is_success() && resp.status().as_u16() != 409 {
            return Err(OrchError::upstream(format!(
                "E2B pause HTTP {}",
                resp.status()
            )));
        }
        Ok(())
    }

    pub async fn kill(&self) -> OrchResult<()> {
        kill_sandbox_by_id(&self.http, &self.api_key, &self.sandbox_id).await
    }

    pub async fn stat_path(&self, path: &str) -> OrchResult<Option<(bool, Option<usize>)>> {
        let resp = self
            .http
            .post(self.envd_url("/filesystem.Filesystem/Stat"))
            .headers(self.envd_headers("application/json"))
            .json(&json!({ "path": path }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B stat failed: {e}")))?;

        if resp.status().as_u16() == 404 {
            return Ok(None);
        }
        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if status.as_u16() == 400 && text.contains("not_found") {
                return Ok(None);
            }
            return Err(OrchError::upstream(format!(
                "E2B stat HTTP {status}: {text}"
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid E2B stat JSON: {e}")))?;
        let entry = body.get("entry").unwrap_or(&body);
        let is_dir = entry
            .get("type")
            .and_then(Value::as_str)
            .is_some_and(|t| t.to_ascii_lowercase().contains("dir"));
        let size = entry
            .get("size")
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
            })
            .and_then(|n| usize::try_from(n).ok());
        Ok(Some((is_dir, size)))
    }

    pub async fn read_file_bounded(
        &self,
        path: &str,
        max_bytes: usize,
    ) -> OrchResult<(Vec<u8>, bool, Option<usize>)> {
        let info = self.stat_path(path).await?;
        let Some((is_dir, total_size)) = info else {
            return Err(OrchError::not_found(format!("File not found: {path}")));
        };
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

        if resp.status().as_u16() == 404 {
            return Err(OrchError::not_found(format!("File not found: {path}")));
        }
        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "E2B file read HTTP {}",
                resp.status()
            )));
        }

        let mut stream = resp.bytes_stream();
        let mut out = Vec::new();
        let mut truncated = false;
        while let Some(chunk_res) = stream.next().await {
            let chunk =
                chunk_res.map_err(|e| OrchError::upstream(format!("E2B stream read error: {e}")))?;
            if out.len() + chunk.len() > max_bytes {
                let remaining = max_bytes.saturating_sub(out.len());
                out.extend_from_slice(&chunk[..remaining]);
                truncated = true;
                break;
            }
            out.extend_from_slice(&chunk);
        }
        Ok((out, truncated, total_size))
    }

    pub async fn read_file_string(&self, path: &str) -> OrchResult<Option<String>> {
        let resp = self
            .http
            .get(self.envd_url("/files"))
            .headers(self.envd_headers("application/octet-stream"))
            .query(&[("path", path), ("username", SANDBOX_USER)])
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B file read failed: {e}")))?;
        if resp.status().as_u16() == 404 {
            return Ok(None);
        }
        if !resp.status().is_success() {
            return Ok(None);
        }
        let text = resp
            .text()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B file decode failed: {e}")))?;
        Ok(Some(text))
    }

    pub async fn write_file_bytes(&self, path: &str, content: &[u8]) -> OrchResult<()> {
        let boundary = format!("----OrchBoundary{}", Uuid::new_v4().simple());
        let mut body = Vec::with_capacity(content.len() + 256);
        let header = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"file\"\r\nContent-Type: application/octet-stream\r\n\r\n"
        );
        body.extend_from_slice(header.as_bytes());
        body.extend_from_slice(content);
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

        let ct = format!("multipart/form-data; boundary={boundary}");
        let resp = self
            .http
            .post(self.envd_url("/files"))
            .headers(self.envd_headers(&ct))
            .query(&[("path", path), ("username", SANDBOX_USER)])
            .body(body)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B file write failed: {e}")))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let err_txt = resp.text().await.unwrap_or_default();
            return Err(OrchError::upstream(format!(
                "E2B file write HTTP {status}: {err_txt}"
            )));
        }
        Ok(())
    }

    pub async fn run_command_sync(
        &self,
        command: &str,
        cwd: &str,
        timeout: Duration,
    ) -> OrchResult<E2bCommandOutput> {
        let req_payload = json!({
            "process": {
                "cmd": "/bin/bash",
                "args": ["-l", "-c", command],
                "cwd": cwd,
                "envs": { "TERM": "xterm-256color" }
            }
        });
        let frame = encode_connect_frame(&req_payload)?;

        let resp = self
            .http
            .post(self.envd_url("/process.Process/Start"))
            .headers(self.envd_headers("application/connect+json"))
            .header("Connect-Protocol-Version", "1")
            .timeout(timeout)
            .body(frame)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B command start failed: {e}")))?;

        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "E2B command HTTP {}",
                resp.status()
            )));
        }

        let mut stream = resp.bytes_stream();
        let mut buf = BytesMut::new();
        let mut stdout = String::new();
        let mut stderr = String::new();
        let mut exit_code = 0i32;

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res
                .map_err(|e| OrchError::upstream(format!("E2B command stream error: {e}")))?;
            buf.extend_from_slice(&chunk);
            for val in decode_connect_frames(&mut buf)? {
                if let Ok(parsed) = serde_json::from_value::<ConnectStartResponse>(val)
                    && let Some(ev) = parsed.event
                {
                    if let Some(data) = ev.data {
                        if let Some(b64) = data.stdout
                            && let Ok(raw) = BASE64.decode(b64)
                        {
                            stdout.push_str(&String::from_utf8_lossy(&raw));
                        }
                        if let Some(b64) = data.stderr
                            && let Ok(raw) = BASE64.decode(b64)
                        {
                            stderr.push_str(&String::from_utf8_lossy(&raw));
                        }
                    }
                    if let Some(end) = ev.end {
                        exit_code = end.exit_code.unwrap_or(0);
                        if let Some(err_msg) = end.error
                            && stderr.is_empty()
                        {
                            stderr.push_str(&err_msg);
                        }
                    }
                }
            }
        }

        Ok(E2bCommandOutput {
            exit_code,
            stdout,
            stderr,
        })
    }

    pub async fn start_background_command(
        &self,
        command: &str,
        cwd: &str,
        entry: Arc<crate::shared::BgCommandEntry<E2bCommandMeta>>,
    ) -> OrchResult<u32> {
        let req_payload = json!({
            "process": {
                "cmd": "/bin/bash",
                "args": ["-l", "-c", command],
                "cwd": cwd,
                "envs": { "TERM": "xterm-256color" }
            }
        });
        let frame = encode_connect_frame(&req_payload)?;

        let resp = self
            .http
            .post(self.envd_url("/process.Process/Start"))
            .headers(self.envd_headers("application/connect+json"))
            .header("Connect-Protocol-Version", "1")
            .body(frame)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B background command failed: {e}")))?;

        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "E2B command HTTP {}",
                resp.status()
            )));
        }

        let mut stream = resp.bytes_stream();
        let mut buf = BytesMut::new();
        let mut pid_opt: Option<u32> = None;

        // Read initial frames until we get the process PID.
        while pid_opt.is_none() {
            let Some(chunk_res) = stream.next().await else {
                break;
            };
            let chunk = chunk_res
                .map_err(|e| OrchError::upstream(format!("E2B command stream error: {e}")))?;
            buf.extend_from_slice(&chunk);
            for val in decode_connect_frames(&mut buf)? {
                if let Ok(parsed) = serde_json::from_value::<ConnectStartResponse>(val)
                    && let Some(ev) = parsed.event
                {
                    if let Some(start) = ev.start {
                        pid_opt = Some(start.pid);
                    }
                    if let Some(data) = ev.data {
                        if let Some(b64) = data.stdout
                            && let Ok(raw) = BASE64.decode(b64)
                        {
                            entry.append_output(&String::from_utf8_lossy(&raw));
                        }
                        if let Some(b64) = data.stderr
                            && let Ok(raw) = BASE64.decode(b64)
                        {
                            entry.append_output(&String::from_utf8_lossy(&raw));
                        }
                    }
                    if let Some(end) = ev.end {
                        entry.mark_exited(end.exit_code.unwrap_or(0));
                        return Ok(pid_opt.unwrap_or(0));
                    }
                }
            }
        }

        let pid = pid_opt.unwrap_or(0);
        let _ = entry.with_meta(|m| m.pid = pid);

        tokio::spawn(async move {
            let mut exit_code = 0i32;
            while let Some(chunk_res) = stream.next().await {
                let Ok(chunk) = chunk_res else {
                    exit_code = 1;
                    break;
                };
                buf.extend_from_slice(&chunk);
                let Ok(frames) = decode_connect_frames(&mut buf) else {
                    exit_code = 1;
                    break;
                };
                for val in frames {
                    if let Ok(parsed) = serde_json::from_value::<ConnectStartResponse>(val)
                        && let Some(ev) = parsed.event
                    {
                        if let Some(data) = ev.data {
                            if let Some(b64) = data.stdout
                                && let Ok(raw) = BASE64.decode(b64)
                            {
                                entry.append_output(&String::from_utf8_lossy(&raw));
                            }
                            if let Some(b64) = data.stderr
                                && let Ok(raw) = BASE64.decode(b64)
                            {
                                entry.append_output(&String::from_utf8_lossy(&raw));
                            }
                        }
                        if let Some(end) = ev.end {
                            exit_code = end.exit_code.unwrap_or(0);
                            if let Some(err) = end.error {
                                entry.append_output(&err);
                            }
                        }
                    }
                }
            }
            entry.mark_exited(exit_code);
        });

        Ok(pid)
    }

    pub async fn create_pty(&self, cols: u16, rows: u16, cwd: &str) -> OrchResult<E2bPtySession> {
        let req_payload = json!({
            "process": {
                "cmd": "/bin/bash",
                "args": ["-l"],
                "cwd": cwd,
                "envs": { "TERM": "xterm-256color" }
            },
            "pty": {
                "size": { "cols": cols, "rows": rows }
            }
        });
        let frame = encode_connect_frame(&req_payload)?;

        let resp = self
            .http
            .post(self.envd_url("/process.Process/Start"))
            .headers(self.envd_headers("application/connect+json"))
            .header("Connect-Protocol-Version", "1")
            .body(frame)
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B PTY start failed: {e}")))?;

        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "E2B PTY HTTP {}",
                resp.status()
            )));
        }

        let mut stream = resp.bytes_stream();
        let mut buf = BytesMut::new();
        let mut pid_opt: Option<u32> = None;

        let (output_tx, output_rx) = mpsc::channel::<Vec<u8>>(256);
        let (exit_tx, exit_rx) = tokio::sync::oneshot::channel::<i32>();

        while pid_opt.is_none() {
            let Some(chunk_res) = stream.next().await else {
                break;
            };
            let chunk =
                chunk_res.map_err(|e| OrchError::upstream(format!("E2B PTY stream error: {e}")))?;
            buf.extend_from_slice(&chunk);
            for val in decode_connect_frames(&mut buf)? {
                if let Ok(parsed) = serde_json::from_value::<ConnectStartResponse>(val)
                    && let Some(ev) = parsed.event
                {
                    if let Some(start) = ev.start {
                        pid_opt = Some(start.pid);
                    }
                    if let Some(data) = ev.data
                        && let Some(b64) = data.pty
                        && let Ok(raw) = BASE64.decode(b64)
                    {
                        let _ = output_tx.try_send(raw);
                    }
                }
            }
        }

        let pid = pid_opt.ok_or_else(|| OrchError::upstream("E2B PTY did not emit start PID"))?;

        tokio::spawn(async move {
            let mut exit_code = 0i32;
            while let Some(chunk_res) = stream.next().await {
                let Ok(chunk) = chunk_res else {
                    exit_code = 1;
                    break;
                };
                buf.extend_from_slice(&chunk);
                let Ok(frames) = decode_connect_frames(&mut buf) else {
                    exit_code = 1;
                    break;
                };
                for val in frames {
                    if let Ok(parsed) = serde_json::from_value::<ConnectStartResponse>(val)
                        && let Some(ev) = parsed.event
                    {
                        if let Some(data) = ev.data
                            && let Some(b64) = data.pty
                            && let Ok(raw) = BASE64.decode(b64)
                            && output_tx.send(raw).await.is_err()
                        {
                            return;
                        }
                        if let Some(end) = ev.end {
                            exit_code = end.exit_code.unwrap_or(0);
                        }
                    }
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

    pub async fn send_process_input(&self, pid: u32, data: &[u8], is_pty: bool) -> OrchResult<()> {
        let encoded = BASE64.encode(data);
        let input_obj = if is_pty {
            json!({ "pty": encoded })
        } else {
            json!({ "stdin": encoded })
        };
        let resp = self
            .http
            .post(self.envd_url("/process.Process/SendInput"))
            .headers(self.envd_headers("application/json"))
            .json(&json!({
                "process": { "pid": pid },
                "input": input_obj
            }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B send input failed: {e}")))?;

        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "E2B send input HTTP {}",
                resp.status()
            )));
        }
        Ok(())
    }

    pub async fn resize_pty(&self, pid: u32, cols: u16, rows: u16) -> OrchResult<()> {
        let resp = self
            .http
            .post(self.envd_url("/process.Process/Update"))
            .headers(self.envd_headers("application/json"))
            .json(&json!({
                "process": { "pid": pid },
                "pty": { "size": { "cols": cols, "rows": rows } }
            }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B PTY resize failed: {e}")))?;
        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "E2B PTY resize HTTP {}",
                resp.status()
            )));
        }
        Ok(())
    }

    pub async fn kill_process(&self, pid: u32) -> OrchResult<()> {
        let _ = self
            .http
            .post(self.envd_url("/process.Process/SendSignal"))
            .headers(self.envd_headers("application/json"))
            .json(&json!({
                "process": { "pid": pid },
                "signal": "SIGNAL_SIGKILL"
            }))
            .send()
            .await;
        Ok(())
    }
}

async fn kill_sandbox_by_id(
    http: &reqwest::Client,
    api_key: &str,
    sandbox_id: &str,
) -> OrchResult<()> {
    let url = format!("{E2B_API_BASE}/sandboxes/{sandbox_id}");
    let resp = http
        .delete(&url)
        .header("X-API-Key", api_key)
        .send()
        .await
        .map_err(|e| OrchError::upstream(format!("E2B kill failed: {e}")))?;
    if !resp.status().is_success() && resp.status().as_u16() != 404 {
        return Err(OrchError::upstream(format!(
            "E2B kill HTTP {}",
            resp.status()
        )));
    }
    Ok(())
}

#[derive(Debug)]
struct SandboxLease {
    key: String,
    user_id: String,
    workspace_uri: String,
    sandbox: E2bSandboxHandle,
    last_used_ms: AtomicU64,
    last_timeout_bump_ms: AtomicU64,
}

impl SandboxLease {
    fn touch(&self, now_ms: u64) -> bool {
        self.last_used_ms.store(now_ms, Ordering::Relaxed);
        let prev = self.last_timeout_bump_ms.load(Ordering::Relaxed);
        if now_ms.saturating_sub(prev) >= TIMEOUT_BUMP_INTERVAL_MS {
            self.last_timeout_bump_ms.store(now_ms, Ordering::Relaxed);
            true
        } else {
            false
        }
    }
}

#[derive(Debug)]
pub struct E2bCommandMeta {
    pub sandbox: E2bSandboxHandle,
    pub pid: u32,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

fn shell_quote(arg: &str) -> String {
    format!("'{}'", arg.replace('\'', "'\\''"))
}

fn normalize_confined_path(input_path: &str) -> Option<String> {
    let raw = input_path.trim().replace('\\', "/");
    if raw.is_empty() || raw == "." || raw == "/" || raw == "~" {
        return Some(E2B_WORKSPACE_ROOT.to_string());
    }
    let candidate = raw.strip_prefix("~/").unwrap_or(&raw);
    let combined = if candidate.starts_with('/') {
        candidate.to_string()
    } else {
        format!("{E2B_WORKSPACE_ROOT}/{candidate}")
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
        Some(resolved)
    } else {
        None
    }
}

fn confine_workspace_path(rel_path: &str) -> OrchResult<String> {
    normalize_confined_path(rel_path).ok_or_else(|| {
        OrchError::bad_request(format!(
            "Path \"{rel_path}\" is outside workspace root ({E2B_WORKSPACE_ROOT}). Use a relative path or a path inside {E2B_WORKSPACE_ROOT}."
        ))
    })
}

fn to_rel_remote_path(abs_path: &str) -> String {
    if abs_path == E2B_WORKSPACE_ROOT {
        return ".".to_string();
    }
    if let Some(stripped) = abs_path.strip_prefix(&format!("{E2B_WORKSPACE_ROOT}/")) {
        return stripped.to_string();
    }
    abs_path.trim_start_matches('/').to_string()
}

fn has_skipped_segment(rel_path: &str) -> bool {
    rel_path.split('/').any(|seg| SKIP_DIRS.contains(&seg))
}

struct InflightSlot {
    notify: Notify,
    result: Mutex<Option<OrchResult<E2bSandboxHandle>>>,
}

pub type ActiveWorkspaceCheck = Arc<dyn Fn(&str, &str) -> bool + Send + Sync>;

pub struct CloudE2bManager {
    config: CloudE2bConfig,
    http: reqwest::Client,
    leases: DashMap<String, Arc<SandboxLease>>,
    inflight: DashMap<String, Arc<InflightSlot>>,
    bg_registry: BgCommandRegistry<E2bCommandMeta>,
    capacity_lock: AsyncMutex<()>,
    reconcile_lock: AsyncMutex<()>,
    active_check: Mutex<Option<ActiveWorkspaceCheck>>,
    sweep_stop: AtomicBool,
}

impl std::fmt::Debug for CloudE2bManager {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CloudE2bManager")
            .field("template", &self.config.e2b_template_id)
            .finish_non_exhaustive()
    }
}

impl CloudE2bManager {
    pub fn new(config: CloudE2bConfig) -> OrchResult<Self> {
        let http = reqwest::Client::builder()
            .pool_max_idle_per_host(32)
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| OrchError::internal(format!("Failed to build E2B HTTP client: {e}")))?;

        Ok(Self {
            config,
            http,
            leases: DashMap::new(),
            inflight: DashMap::new(),
            bg_registry: BgCommandRegistry::new(),
            capacity_lock: AsyncMutex::new(()),
            reconcile_lock: AsyncMutex::new(()),
            active_check: Mutex::new(None),
            sweep_stop: AtomicBool::new(false),
        })
    }

    pub fn set_active_check(&self, check: ActiveWorkspaceCheck) {
        if let Ok(mut guard) = self.active_check.lock() {
            *guard = Some(check);
        }
    }

    pub fn start_sweep(self: &Arc<Self>) {
        let mgr = Arc::clone(self);
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(SWEEP_INTERVAL);
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                interval.tick().await;
                if mgr.sweep_stop.load(Ordering::Relaxed) {
                    break;
                }
                mgr.reconcile_leases().await;
            }
        });
    }

    fn lease_key(user_id: &str, workspace_uri: &str) -> String {
        format!("{user_id}::{workspace_uri}")
    }

    pub fn touch_sandbox(&self, sandbox: &E2bSandboxHandle) {
        let now_ms = now_epoch_ms();
        for item in &self.leases {
            let lease = item.value();
            if lease.sandbox.sandbox_id == sandbox.sandbox_id {
                if lease.touch(now_ms) {
                    let sb = lease.sandbox.clone();
                    tokio::spawn(async move {
                        let _ = sb.set_timeout(E2B_SANDBOX_SAFETY_TIMEOUT_SECS).await;
                    });
                }
                break;
            }
        }
    }

    pub async fn ensure_sandbox(
        &self,
        user_id: &str,
        workspace_uri: &str,
        repo_url: Option<&str>,
        known_sandbox_id: Option<&str>,
        init_git: bool,
    ) -> OrchResult<E2bSandboxHandle> {
        let key = Self::lease_key(user_id, workspace_uri);
        let mut fallback_id = known_sandbox_id.map(ToOwned::to_owned);

        if let Some(existing) = self.leases.get(&key).map(|e| Arc::clone(e.value())) {
            if existing.sandbox.is_running().await {
                if existing.touch(now_epoch_ms()) {
                    let _ = existing
                        .sandbox
                        .set_timeout(E2B_SANDBOX_SAFETY_TIMEOUT_SECS)
                        .await;
                }
                return Ok(existing.sandbox.clone());
            }
            if fallback_id.is_none() {
                fallback_id = Some(existing.sandbox.sandbox_id.clone());
            }
            self.leases.remove(&key);
        }

        // Singleflight per (user, workspace) key.
        if let Some(slot) = self.inflight.get(&key).map(|e| Arc::clone(e.value())) {
            loop {
                if let Ok(guard) = slot.result.lock()
                    && let Some(res) = guard.as_ref()
                {
                    return match res {
                        Ok(sb) => Ok(sb.clone()),
                        Err(err) => Err(OrchError::upstream(err.to_string())),
                    };
                }
                slot.notify.notified().await;
            }
        }

        let slot = Arc::new(InflightSlot {
            notify: Notify::new(),
            result: Mutex::new(None),
        });
        self.inflight.insert(key.clone(), Arc::clone(&slot));

        // Deterministic DropGuard (Rust 1.100) cleans up inflight entry even if task is cancelled/aborted.
        let guard = DropGuard::new(
            (key.clone(), Arc::clone(&slot)),
            |(k, s)| {
                self.inflight.remove(&k);
                s.notify.notify_waiters();
            },
        );

        let res = self
            .ensure_sandbox_inner(
                user_id,
                workspace_uri,
                &key,
                repo_url,
                fallback_id.as_deref(),
                init_git,
            )
            .await;

        if let Ok(mut out) = slot.result.lock() {
            *out = Some(match &res {
                Ok(sb) => Ok(sb.clone()),
                Err(e) => Err(OrchError::upstream(e.to_string())),
            });
        }
        drop(guard);
        res
    }

    async fn ensure_sandbox_inner(
        &self,
        user_id: &str,
        workspace_uri: &str,
        key: &str,
        repo_url: Option<&str>,
        fallback_id: Option<&str>,
        init_git: bool,
    ) -> OrchResult<E2bSandboxHandle> {
        self.evict_if_over_capacity(user_id, key).await;

        let mut sandbox_opt: Option<E2bSandboxHandle> = None;
        let mut created_fresh = false;

        if let Some(sb_id) = fallback_id
            && let Ok(sb) = self.connect_existing_sandbox(sb_id).await
        {
            let _ = sb.set_timeout(E2B_SANDBOX_SAFETY_TIMEOUT_SECS).await;
            sandbox_opt = Some(sb);
        }

        let sandbox = match sandbox_opt {
            Some(sb) => sb,
            None => {
                created_fresh = true;
                self.create_fresh_sandbox(user_id, workspace_uri).await?
            }
        };

        if created_fresh || init_git {
            self.initialize_workspace_dir(
                &sandbox,
                repo_url,
                workspace_uri == CLOUD_DEFAULT_WORKSPACE,
                init_git,
            )
            .await?;
        }

        let now_ms = now_epoch_ms();
        let lease = Arc::new(SandboxLease {
            key: key.to_string(),
            user_id: user_id.to_string(),
            workspace_uri: workspace_uri.to_string(),
            sandbox: sandbox.clone(),
            last_used_ms: AtomicU64::new(now_ms),
            last_timeout_bump_ms: AtomicU64::new(now_ms),
        });
        self.leases.insert(key.to_string(), lease);
        Ok(sandbox)
    }

    async fn connect_existing_sandbox(&self, sandbox_id: &str) -> OrchResult<E2bSandboxHandle> {
        let url = format!("{E2B_API_BASE}/sandboxes/{sandbox_id}/connect");
        let resp = self
            .http
            .post(&url)
            .header("X-API-Key", &self.config.e2b_api_key)
            .json(&json!({ "timeout": E2B_SANDBOX_SAFETY_TIMEOUT_SECS }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B connect failed: {e}")))?;
        if !resp.status().is_success() {
            return Err(OrchError::upstream(format!(
                "E2B connect HTTP {}",
                resp.status()
            )));
        }
        let info: ApiSandboxResponse = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid E2B connect response: {e}")))?;
        Ok(E2bSandboxHandle {
            sandbox_id: info.sandbox_id,
            domain: info
                .sandbox_domain
                .unwrap_or_else(|| DEFAULT_SANDBOX_DOMAIN.to_string()),
            envd_access_token: info.envd_access_token,
            http: self.http.clone(),
            api_key: self.config.e2b_api_key.clone(),
        })
    }

    async fn create_fresh_sandbox(
        &self,
        user_id: &str,
        workspace_uri: &str,
    ) -> OrchResult<E2bSandboxHandle> {
        let url = format!("{E2B_API_BASE}/sandboxes");
        let resp = self
            .http
            .post(&url)
            .header("X-API-Key", &self.config.e2b_api_key)
            .json(&json!({
                "templateID": self.config.e2b_template_id,
                "timeout": E2B_SANDBOX_SAFETY_TIMEOUT_SECS,
                "autoPause": true,
                "metadata": {
                    "userId": user_id,
                    "workspaceUri": workspace_uri
                }
            }))
            .send()
            .await
            .map_err(|e| OrchError::upstream(format!("E2B sandbox creation failed: {e}")))?;
        if !resp.status().is_success() {
            let status = resp.status();
            let err_text = resp.text().await.unwrap_or_default();
            return Err(OrchError::upstream(format!(
                "E2B sandbox creation HTTP {status}: {err_text}"
            )));
        }
        let info: ApiSandboxResponse = resp
            .json()
            .await
            .map_err(|e| OrchError::upstream(format!("Invalid E2B create response: {e}")))?;
        Ok(E2bSandboxHandle {
            sandbox_id: info.sandbox_id,
            domain: info
                .sandbox_domain
                .unwrap_or_else(|| DEFAULT_SANDBOX_DOMAIN.to_string()),
            envd_access_token: info.envd_access_token,
            http: self.http.clone(),
            api_key: self.config.e2b_api_key.clone(),
        })
    }

    async fn initialize_workspace_dir(
        &self,
        sandbox: &E2bSandboxHandle,
        repo_url: Option<&str>,
        is_default_workspace: bool,
        init_git: bool,
    ) -> OrchResult<()> {
        sandbox
            .run_command_sync(
                &format!("mkdir -p {E2B_WORKSPACE_ROOT}"),
                "/home/user",
                Duration::from_secs(15),
            )
            .await?;

        let trimmed_repo = repo_url.map(str::trim).unwrap_or("");
        if trimmed_repo.is_empty() && is_default_workspace && !init_git {
            return Ok(());
        }

        let safe_dir_cmd = format!(
            "(git config --global --get-all safe.directory 2>/dev/null | grep -Fxq {}) || git config --global --add safe.directory {}",
            shell_quote(E2B_WORKSPACE_ROOT),
            shell_quote(E2B_WORKSPACE_ROOT)
        );

        let has_git = sandbox
            .stat_path(&format!("{E2B_WORKSPACE_ROOT}/.git"))
            .await
            .ok()
            .flatten()
            .is_some();
        if has_git {
            let _ = sandbox
                .run_command_sync(&safe_dir_cmd, E2B_WORKSPACE_ROOT, Duration::from_secs(15))
                .await;
            return Ok(());
        }

        if !trimmed_repo.is_empty() {
            let safe_repo = validate_git_repo_url(trimmed_repo)?;
            let script = format!(
                "if [ ! -d {root}/.git ]; then\n  TMP_DIR=$(mktemp -d \"{root}.clone.XXXXXX\")\n  if git clone --depth 1 {repo} \"$TMP_DIR\"; then\n    rm -rf {root} && mv \"$TMP_DIR\" {root}\n    {safe}\n  else\n    rm -rf \"$TMP_DIR\"\n    exit 1\n  fi\nfi",
                root = E2B_WORKSPACE_ROOT,
                repo = shell_quote(&safe_repo),
                safe = safe_dir_cmd
            );
            let res = sandbox
                .run_command_sync(&script, "/home/user", Duration::from_secs(120))
                .await?;
            if res.exit_code != 0 {
                let detail = if !res.stderr.is_empty() {
                    res.stderr
                } else if !res.stdout.is_empty() {
                    res.stdout
                } else {
                    "git clone failed".to_string()
                };
                return Err(OrchError::bad_request(format!(
                    "Failed to clone repository: {detail}"
                )));
            }
            return Ok(());
        }

        if init_git || !is_default_workspace {
            let _ = sandbox
                .run_command_sync(
                    &format!("cd {E2B_WORKSPACE_ROOT} && git init -q && {safe_dir_cmd}"),
                    E2B_WORKSPACE_ROOT,
                    Duration::from_secs(30),
                )
                .await?;
        }
        Ok(())
    }

    async fn evict_if_over_capacity(&self, user_id: &str, pending_key: &str) {
        let _guard = self.capacity_lock.lock().await;
        let user_prefix = format!("{user_id}::");
        let inflight_user_count = self
            .inflight
            .iter()
            .filter(|e| e.key() != pending_key && e.key().starts_with(&user_prefix))
            .count();
        let inflight_total_count = self
            .inflight
            .iter()
            .filter(|e| e.key() != pending_key)
            .count();

        let mut to_pause = Vec::new();
        let mut user_leases: Vec<Arc<SandboxLease>> = self
            .leases
            .iter()
            .filter(|e| e.value().user_id == user_id)
            .map(|e| Arc::clone(e.value()))
            .collect();
        user_leases.sort_by_key(|l| l.last_used_ms.load(Ordering::Relaxed));

        let mut user_len = user_leases.len();
        for oldest in user_leases {
            if user_len + inflight_user_count < self.config.max_sandbox_leases_per_user {
                break;
            }
            self.leases.remove(&oldest.key);
            to_pause.push(oldest);
            user_len -= 1;
        }

        let mut all_leases: Vec<Arc<SandboxLease>> =
            self.leases.iter().map(|e| Arc::clone(e.value())).collect();
        all_leases.sort_by_key(|l| l.last_used_ms.load(Ordering::Relaxed));

        let mut total_len = all_leases.len();
        for oldest in all_leases {
            if total_len + inflight_total_count < self.config.max_sandbox_leases_total {
                break;
            }
            self.leases.remove(&oldest.key);
            to_pause.push(oldest);
            total_len -= 1;
        }

        for l in to_pause {
            let _ = l.sandbox.pause().await;
        }
    }

    async fn reconcile_leases(&self) {
        let Ok(_guard) = self.reconcile_lock.try_lock() else {
            return;
        };
        let now_ms = now_epoch_ms();
        let cutoff = now_ms.saturating_sub(E2B_IDLE_PAUSE_SECS * 1000);
        let active_fn = self.active_check.lock().ok().and_then(|g| g.clone());

        let mut to_pause = Vec::new();
        let all_leases: Vec<Arc<SandboxLease>> =
            self.leases.iter().map(|e| Arc::clone(e.value())).collect();

        for lease in all_leases {
            if let Some(ref check) = active_fn
                && check(&lease.user_id, &lease.workspace_uri)
            {
                if lease.touch(now_ms) {
                    let sb = lease.sandbox.clone();
                    tokio::spawn(async move {
                        let _ = sb.set_timeout(E2B_SANDBOX_SAFETY_TIMEOUT_SECS).await;
                    });
                }
                continue;
            }
            if lease.last_used_ms.load(Ordering::Relaxed) < cutoff {
                self.leases.remove(&lease.key);
                to_pause.push(lease);
            }
        }

        for l in to_pause {
            let _ = l.sandbox.pause().await;
        }
    }

    pub async fn kill_sandbox(
        &self,
        user_id: &str,
        workspace_uri: &str,
        known_sandbox_id: Option<&str>,
    ) -> OrchResult<()> {
        let key = Self::lease_key(user_id, workspace_uri);
        if let Some(slot) = self.inflight.get(&key).map(|e| Arc::clone(e.value())) {
            slot.notify.notified().await;
        }
        let lease = self.leases.remove(&key).map(|(_, v)| v);
        let sandbox_id = lease
            .as_ref()
            .map(|l| l.sandbox.sandbox_id.clone())
            .or_else(|| known_sandbox_id.map(ToOwned::to_owned));

        if let Some(ref sb_id) = sandbox_id {
            self.bg_registry.retain(|entry| {
                entry
                    .with_meta(|m| m.sandbox.sandbox_id != *sb_id)
                    .unwrap_or(true)
            });
        }

        if let Some(l) = lease {
            l.sandbox.kill().await?;
        } else if let Some(sb_id) = sandbox_id {
            kill_sandbox_by_id(&self.http, &self.config.e2b_api_key, &sb_id).await?;
        }
        Ok(())
    }

    pub async fn pause_all_active(&self) {
        self.sweep_stop.store(true, Ordering::Relaxed);
        let leases: Vec<Arc<SandboxLease>> =
            self.leases.iter().map(|e| Arc::clone(e.value())).collect();
        self.leases.clear();
        let _ = tokio::time::timeout(Duration::from_secs(25), async {
            let mut tasks = Vec::with_capacity(leases.len());
            for l in leases {
                tasks.push(tokio::spawn(async move {
                    let _ = l.sandbox.pause().await;
                }));
            }
            for t in tasks {
                let _ = t.await;
            }
        })
        .await;
    }
}

pub type SandboxResolver = Arc<
    dyn Fn(&str, &str) -> futures_util::future::BoxFuture<'static, OrchResult<E2bSandboxHandle>>
        + Send
        + Sync,
>;
pub type FileWrittenCallback = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Clone)]
pub struct E2bExecDriver {
    pub user_id: String,
    pub workspace_uri: String,
    e2b: Arc<CloudE2bManager>,
    resolve_sandbox: SandboxResolver,
    on_file_written: Option<FileWrittenCallback>,
}

impl std::fmt::Debug for E2bExecDriver {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("E2bExecDriver")
            .field("user_id", &self.user_id)
            .field("workspace_uri", &self.workspace_uri)
            .finish_non_exhaustive()
    }
}

impl E2bExecDriver {
    #[must_use]
    pub fn new(
        user_id: impl Into<String>,
        workspace_uri: impl Into<String>,
        e2b: Arc<CloudE2bManager>,
        resolve_sandbox: SandboxResolver,
        on_file_written: Option<FileWrittenCallback>,
    ) -> Self {
        Self {
            user_id: user_id.into(),
            workspace_uri: workspace_uri.into(),
            e2b,
            resolve_sandbox,
            on_file_written,
        }
    }

    async fn get_sandbox(&self) -> OrchResult<E2bSandboxHandle> {
        let sb = (self.resolve_sandbox)(&self.user_id, &self.workspace_uri).await?;
        self.e2b.touch_sandbox(&sb);
        Ok(sb)
    }

    async fn assert_no_symlink_escape(
        &self,
        sandbox: &E2bSandboxHandle,
        target: &str,
        mkdir_parent: Option<&str>,
    ) -> OrchResult<()> {
        let mkdir_line = mkdir_parent
            .map(|p| format!("mkdir -p {} || exit 1\n", shell_quote(p)))
            .unwrap_or_default();
        let script = format!(
            "ROOT=$(readlink -f {root}) || exit 1\nCUR={target}\nwhile [ \"$CUR\" != \"/\" ] && [ ! -e \"$CUR\" ] && [ ! -L \"$CUR\" ]; do\n  CUR=$(dirname \"$CUR\")\ndone\nCHECK=$(readlink -m \"$CUR\") || exit 1\ncase \"$CHECK\" in\n  \"$ROOT\"|\"$ROOT\"/*) ;;\n  *) echo \"ESCAPE\"; exit 0 ;;\nesac\n{mkdir_line}printf '%s\\n%s\\n' \"$ROOT\" \"$CHECK\"",
            root = shell_quote(E2B_WORKSPACE_ROOT),
            target = shell_quote(target),
        );
        let res = sandbox
            .run_command_sync(&script, E2B_WORKSPACE_ROOT, Duration::from_secs(15))
            .await?;
        let out = res.stdout.trim();
        if out == "ESCAPE" {
            return Err(OrchError::bad_request(
                "Symlink target escapes workspace root",
            ));
        }
        let mut lines = out.lines();
        let (Some(root_real), Some(target_real)) = (lines.next(), lines.next()) else {
            return Err(OrchError::bad_request(
                "Unable to verify workspace path confinement",
            ));
        };
        if target_real != root_real && !target_real.starts_with(&format!("{root_real}/")) {
            return Err(OrchError::bad_request(
                "Symlink target escapes workspace root",
            ));
        }
        Ok(())
    }

    async fn load_ignored_set(&self, sandbox: &E2bSandboxHandle) -> HashSet<String> {
        let mut ignored = HashSet::new();
        let Ok(Some(raw)) = sandbox
            .read_file_string(&format!("{E2B_WORKSPACE_ROOT}/.gitignore"))
            .await
        else {
            return ignored;
        };
        for line in raw.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with('!') {
                continue;
            }
            ignored.insert(trimmed.trim_end_matches('/').to_string());
        }
        ignored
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
        let sandbox = self.get_sandbox().await?;
        let target = confine_workspace_path(file_path)?;
        self.assert_no_symlink_escape(&sandbox, &target, None).await?;
        let rel_path = to_rel_remote_path(&target);

        let max_read = MAX_TEXT_FILE_BYTES.max(MAX_VISION_IMAGE_BYTES);
        let (bytes, truncated, total_size) = sandbox.read_file_bounded(&target, max_read).await?;
        let mime = detect_mime_type(&target, Some(&bytes));
        let size_bytes = total_size.unwrap_or(bytes.len());

        if allow_vision && is_vision_mime(&mime) && size_bytes <= MAX_VISION_IMAGE_BYTES && !truncated
        {
            let encoded = BASE64.encode(&bytes);
            return Ok(ViewFileResult::Image {
                path: rel_path,
                mime: mime.clone(),
                data_url: format!("data:{mime};base64,{encoded}"),
                size_bytes,
            });
        }

        let bounded_len = bytes.len().min(MAX_TEXT_FILE_BYTES);
        let bounded = &bytes[..bounded_len];
        let text_truncated = bytes.len() > MAX_TEXT_FILE_BYTES || truncated;
        let binary = is_binary_file(&rel_path, &mime, bounded, size_bytes);
        if binary {
            return Ok(ViewFileResult::Binary {
                viewer_kind: classify_viewer_kind(&rel_path, Some(&mime), true),
                path: rel_path,
                mime,
                size_bytes,
            });
        }

        let text = String::from_utf8_lossy(bounded);
        let (content, start, end, total_lines, line_truncated) =
            slice_text_lines(&text, start_line, end_line);
        Ok(ViewFileResult::Text {
            path: rel_path,
            content,
            start_line: start,
            end_line: end,
            total_lines,
            truncated: line_truncated || text_truncated,
        })
    }

    pub async fn write_file(&self, file_path: &str, content: &str) -> OrchResult<WriteFileResult> {
        let sandbox = self.get_sandbox().await?;
        let target = confine_workspace_path(file_path)?;
        let rel_path = to_rel_remote_path(&target);
        let parent = target.rsplit_once('/').map(|(p, _)| p).filter(|p| !p.is_empty());
        let mkdir_parent = parent.filter(|p| *p != E2B_WORKSPACE_ROOT);
        self.assert_no_symlink_escape(&sandbox, &target, mkdir_parent)
            .await?;
        sandbox.write_file_bytes(&target, content.as_bytes()).await?;
        self.emit_file_written(&rel_path);
        Ok(WriteFileResult {
            path: rel_path,
            bytes: content.len(),
        })
    }

    pub async fn replace_file_content(
        &self,
        file_path: &str,
        target_text: &str,
        replacement: &str,
    ) -> OrchResult<String> {
        let sandbox = self.get_sandbox().await?;
        let target = confine_workspace_path(file_path)?;
        self.assert_no_symlink_escape(&sandbox, &target, None).await?;
        let rel_path = to_rel_remote_path(&target);
        let current = sandbox
            .read_file_string(&target)
            .await?
            .ok_or_else(|| OrchError::not_found(format!("File not found: {file_path}")))?;
        let next = apply_exact_replacement(&current, target_text, replacement, &rel_path)?;
        sandbox.write_file_bytes(&target, next.as_bytes()).await?;
        self.emit_file_written(&rel_path);
        Ok(rel_path)
    }

    pub async fn multi_replace_file_content(
        &self,
        file_path: &str,
        edits: &[FileEditSpec],
    ) -> OrchResult<String> {
        let sandbox = self.get_sandbox().await?;
        let target = confine_workspace_path(file_path)?;
        self.assert_no_symlink_escape(&sandbox, &target, None).await?;
        let rel_path = to_rel_remote_path(&target);
        let current = sandbox
            .read_file_string(&target)
            .await?
            .ok_or_else(|| OrchError::not_found(format!("File not found: {file_path}")))?;
        let next = apply_multi_replacements(&current, edits, &rel_path)?;
        sandbox.write_file_bytes(&target, next.as_bytes()).await?;
        self.emit_file_written(&rel_path);
        Ok(rel_path)
    }

    pub async fn list_dir(&self, dir: Option<&str>, depth: Option<usize>) -> OrchResult<ListDirResult> {
        let sandbox = self.get_sandbox().await?;
        let raw_dir = dir.unwrap_or(".");
        let target = confine_workspace_path(raw_dir)?;
        self.assert_no_symlink_escape(&sandbox, &target, None).await?;
        let is_subdir = dir.is_some_and(|d| !d.is_empty() && d != "." && d != "/");
        let max_depth = depth.unwrap_or(if is_subdir { 2 } else { 6 });
        let prune_args = SKIP_DIRS
            .iter()
            .map(|d| format!("-name {}", shell_quote(d)))
            .collect::<Vec<_>>()
            .join(" -o ");
        let find_cmd = format!(
            "if [ -d {t} ]; then find {t} -mindepth 1 -maxdepth {max_depth} \\( {prune_args} \\) -prune -o -printf '%y\\t%s\\t%T@\\t%p\\0'; fi",
            t = shell_quote(&target)
        );

        let (find_res, ignored) = tokio::join!(
            sandbox.run_command_sync(&find_cmd, E2B_WORKSPACE_ROOT, Duration::from_secs(25)),
            self.load_ignored_set(&sandbox)
        );
        let find_res = find_res?;

        let mut entries = Vec::new();
        let mut truncated = false;

        for line in find_res.stdout.split('\0') {
            if line.is_empty() {
                continue;
            }
            let mut parts = line.splitn(4, '\t');
            let (Some(ftype), Some(size_str), Some(mtime_str), Some(abs_path)) =
                (parts.next(), parts.next(), parts.next(), parts.next())
            else {
                continue;
            };
            let rel = to_rel_remote_path(abs_path);
            if rel.is_empty() || rel == "." || has_skipped_segment(&rel) {
                continue;
            }
            let is_dir = ftype == "d";
            let name = rel.rsplit('/').next().unwrap_or(&rel).to_string();
            if (is_dir && SKIP_DIRS.contains(&name.as_str()))
                || ignored.contains(&name)
                || ignored.contains(&rel)
            {
                continue;
            }

            let modified_at = mtime_str.parse::<f64>().ok().and_then(|secs| {
                let millis = (secs * 1000.0) as i64;
                DateTime::<Utc>::from_timestamp_millis(millis)
                    .map(|dt| dt.to_rfc3339_opts(SecondsFormat::Millis, true))
            });
            entries.push(DirEntryDto {
                name,
                path: rel,
                is_dir,
                size_bytes: if is_dir {
                    None
                } else {
                    Some(size_str.parse::<i64>().unwrap_or(0))
                },
                modified_at,
            });
            if entries.len() >= MAX_DIR_ENTRIES {
                truncated = true;
                break;
            }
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
        let sandbox = self.get_sandbox().await?;
        let needle = query.trim();
        if needle.is_empty() {
            return Ok(SearchFilesResult {
                matches: Vec::new(),
                truncated: false,
            });
        }
        let target = match sub_path {
            Some(p) => confine_workspace_path(p)?,
            None => E2B_WORKSPACE_ROOT.to_string(),
        };
        self.assert_no_symlink_escape(&sandbox, &target, None).await?;
        let sub_target = to_rel_remote_path(&target);
        let ignored = self.load_ignored_set(&sandbox).await;

        let grep_args = build_grep_args(needle, &sub_target, is_regex, glob)
            .into_iter()
            .map(|a| shell_quote(&a))
            .collect::<Vec<_>>()
            .join(" ");
        let cmd = format!(
            "cd {} && grep {grep_args}",
            shell_quote(E2B_WORKSPACE_ROOT)
        );
        let res = sandbox
            .run_command_sync(&cmd, E2B_WORKSPACE_ROOT, Duration::from_secs(25))
            .await?;

        if res.exit_code == 2 {
            let msg = res.stderr.trim();
            return Err(OrchError::bad_request(if msg.is_empty() {
                "Invalid search pattern".to_string()
            } else {
                msg.to_string()
            }));
        }

        let (matches, truncated) = parse_grep_output(&res.stdout, MAX_SEARCH_RESULTS, &ignored);
        Ok(SearchFilesResult { matches, truncated })
    }

    pub async fn run_command(
        &self,
        command: &str,
        cwd_rel: Option<&str>,
        wait_ms: Option<u64>,
    ) -> OrchResult<RunCommandResult> {
        let sandbox = self.get_sandbox().await?;
        let cwd = match cwd_rel {
            Some(c) => {
                let confined = confine_workspace_path(c)?;
                self.assert_no_symlink_escape(&sandbox, &confined, None)
                    .await?;
                confined
            }
            None => E2B_WORKSPACE_ROOT.to_string(),
        };

        let entry = self.e2b.bg_registry.register(
            self.user_id.clone(),
            E2bCommandMeta {
                sandbox: sandbox.clone(),
                pid: 0,
            },
            String::new(),
        );
        let _pid = sandbox
            .start_background_command(command, &cwd, Arc::clone(&entry))
            .await?;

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
        let entry = self.e2b.bg_registry.get(command_id, &self.user_id)?;
        let sb = entry.with_meta(|m| m.sandbox.clone())?;
        self.e2b.touch_sandbox(&sb);
        Ok(resolve_command_status(&entry, wait_secs).await)
    }

    pub async fn send_command_input(
        &self,
        command_id: &str,
        input: &str,
        eof: bool,
    ) -> OrchResult<()> {
        let entry = self.e2b.bg_registry.get(command_id, &self.user_id)?;
        let (sb, pid) = entry.with_meta(|m| (m.sandbox.clone(), m.pid))?;
        self.e2b.touch_sandbox(&sb);
        if entry.is_exited() {
            return Err(OrchError::bad_request(format!(
                "Command {command_id} has already exited"
            )));
        }
        if !input.is_empty() {
            sb.send_process_input(pid, input.as_bytes(), false).await?;
        }
        if eof {
            let _ = sb.send_process_input(pid, b"\x04", false).await;
        }
        Ok(())
    }

    pub async fn kill_command(&self, command_id: &str) -> OrchResult<()> {
        let entry = self.e2b.bg_registry.get(command_id, &self.user_id)?;
        let (sb, pid) = entry.with_meta(|m| (m.sandbox.clone(), m.pid))?;
        self.e2b.touch_sandbox(&sb);
        if !entry.is_exited() && pid > 0 {
            let _ = sb.kill_process(pid).await;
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
        let sandbox = self.get_sandbox().await?;
        let target = confine_workspace_path(file_path)?;
        self.assert_no_symlink_escape(&sandbox, &target, None).await?;
        let (bytes, truncated, _) = sandbox
            .read_file_bounded(&target, MAX_ATTACHMENT_SOURCE_BYTES)
            .await?;
        if truncated {
            return Err(OrchError::payload_too_large(format!(
                "File exceeds max download size of {MAX_ATTACHMENT_SOURCE_BYTES} bytes"
            )));
        }
        let mime = detect_mime_type(&target, Some(&bytes));
        Ok(ReadFileBytesResult { bytes, mime })
    }

    pub async fn read_file_content(&self, file_path: &str) -> OrchResult<FileContentResponseDto> {
        let sandbox = self.get_sandbox().await?;
        let target = confine_workspace_path(file_path)?;
        self.assert_no_symlink_escape(&sandbox, &target, None).await?;
        let (bytes, truncated, total_size) = sandbox
            .read_file_bounded(&target, MAX_TEXT_FILE_BYTES)
            .await?;
        let mime = detect_mime_type(&target, Some(&bytes));
        let rel_path = to_rel_remote_path(&target);
        let size_bytes = total_size.unwrap_or(bytes.len());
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
            truncated: !binary && truncated,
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
