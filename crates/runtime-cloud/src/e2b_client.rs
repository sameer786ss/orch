use std::collections::HashMap;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use futures::StreamExt;
use orch_engine::error::{AppError, AppResult};
use reqwest::multipart::{Form, Part};
use reqwest::{Method, StatusCode};
use serde_json::{json, Value};

use crate::config::{self, E2bConfig};

const ENVD_USER: &str = "user";
const MAX_CONNECT_FRAME_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct SandboxConn {
    pub sandbox_id: String,
    pub domain: String,
    pub access_token: String,
}

impl SandboxConn {
    pub fn envd_url(&self, path: &str) -> String {
        format!(
            "https://{}-{}.{}{}",
            config::E2B_ENVD_PORT,
            self.sandbox_id,
            self.domain,
            path
        )
    }
}

#[derive(Debug, Clone)]
pub struct EnvdStat {
    pub name: String,
    pub is_file: bool,
    pub is_dir: bool,
    pub size: u64,
    pub mtime_ms: Option<i64>,
}

fn parse_u64(v: &Value) -> u64 {
    v.as_u64()
        .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
        .unwrap_or(0)
}

fn parse_entry(entry: &Value) -> EnvdStat {
    let kind = entry.get("type").and_then(Value::as_str).unwrap_or("");
    let is_dir = kind.contains("DIRECTORY") || kind.eq_ignore_ascii_case("directory");
    let is_file = !is_dir && (kind.contains("FILE") || kind.eq_ignore_ascii_case("file"));
    let name = entry
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let size = entry.get("size").map(parse_u64).unwrap_or(0);
    let mtime_ms = entry
        .get("modifiedTime")
        .and_then(Value::as_str)
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.timestamp_millis());
    EnvdStat { name, is_file, is_dir, size, mtime_ms }
}

#[derive(Default)]
pub struct ConnectFrameDecoder {
    buf: Vec<u8>,
}

pub enum ConnectFrame {
    Message(Value),
    EndStream(Option<String>),
}

pub enum EnvdProcessEvent {
    Start { pid: u64 },
    Data {
        stdout: Option<Vec<u8>>,
        stderr: Option<Vec<u8>>,
        pty: Option<Vec<u8>>,
    },
    End { exit_code: i32 },
}

pub fn parse_process_event(value: &Value) -> Option<EnvdProcessEvent> {
    let event = value.get("event")?;
    if let Some(start) = event.get("start") {
        let pid = start.get("pid").map(parse_u64).filter(|pid| *pid > 0)?;
        return Some(EnvdProcessEvent::Start { pid });
    }
    if let Some(data) = event.get("data") {
        let decode = |key: &str| {
            data.get(key)
                .and_then(Value::as_str)
                .and_then(|encoded| STANDARD.decode(encoded).ok())
        };
        return Some(EnvdProcessEvent::Data {
            stdout: decode("stdout"),
            stderr: decode("stderr"),
            pty: decode("pty"),
        });
    }
    if let Some(end) = event.get("end") {
        let exit_code = end
            .get("exitCode")
            .and_then(Value::as_i64)
            .or_else(|| {
                end.get("exitCode")
                    .and_then(Value::as_str)
                    .and_then(|v| v.parse().ok())
            })
            .unwrap_or(0) as i32;
        return Some(EnvdProcessEvent::End { exit_code });
    }
    None
}

impl ConnectFrameDecoder {
    pub fn push(&mut self, chunk: &[u8]) {
        self.buf.extend_from_slice(chunk);
    }

    pub fn next_frame(&mut self) -> Result<Option<ConnectFrame>, String> {
        if self.buf.len() < 5 {
            return Ok(None);
        }
        let flags = self.buf[0];
        let len = u32::from_be_bytes([self.buf[1], self.buf[2], self.buf[3], self.buf[4]]) as usize;
        if len > MAX_CONNECT_FRAME_BYTES {
            return Err(format!(
                "connect frame size {len} exceeds maximum {MAX_CONNECT_FRAME_BYTES} bytes"
            ));
        }
        if self.buf.len() < 5 + len {
            return Ok(None);
        }
        let payload = self.buf[5..5 + len].to_vec();
        self.buf.drain(..5 + len);
        let val: Value = serde_json::from_slice(&payload)
            .map_err(|e| format!("invalid connect frame json: {e}"))?;
        if (flags & 2) != 0 {
            let err = val
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
                .map(str::to_string);
            Ok(Some(ConnectFrame::EndStream(err)))
        } else {
            Ok(Some(ConnectFrame::Message(val)))
        }
    }
}

#[derive(Clone)]
pub struct E2bClient {
    config: E2bConfig,
    http: reqwest::Client,
    streaming_http: reqwest::Client,
}

impl E2bClient {
    pub fn new(config: E2bConfig, http: reqwest::Client, streaming_http: reqwest::Client) -> Self {
        Self { config, http, streaming_http }
    }

    pub async fn create_sandbox(&self, user_id: &str, workspace_uri: &str) -> AppResult<SandboxConn> {
        let resp = self
            .http
            .post(format!("{}/sandboxes", config::E2B_API_BASE))
            .header("X-API-Key", &self.config.api_key)
            .json(&json!({
                "templateID": self.config.template_id,
                "timeout": config::E2B_SANDBOX_TIMEOUT_SECS,
                "autoPause": true,
                "metadata": { "userId": user_id, "workspace": workspace_uri }
            }))
            .timeout(Duration::from_secs(config::E2B_REQUEST_TIMEOUT_SECS))
            .send()
            .await
            .map_err(|e| {
                tracing::warn!(error = %e, "cloud workspace create request unreachable");
                AppError::bad_gateway("Cloud workspace service is unreachable")
            })?;
        let status = resp.status();
        if !status.is_success() {
            let detail = resp.text().await.unwrap_or_default();
            tracing::warn!(%status, detail = %detail, "cloud workspace create failed");
            return Err(AppError::bad_gateway("Failed to create cloud workspace"));
        }
        let body: Value = resp.json().await.map_err(|e| {
            tracing::warn!(error = %e, "cloud workspace create decode failed");
            AppError::bad_gateway("Invalid cloud workspace response")
        })?;
        let sandbox_id = body
            .get("sandboxID")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                tracing::warn!("cloud workspace create response missing identifier");
                AppError::bad_gateway("Invalid cloud workspace response")
            })?
            .to_string();
        let domain = body
            .get("domain")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(&self.config.domain)
            .to_string();
        let access_token = body
            .get("envdAccessToken")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        Ok(SandboxConn { sandbox_id, domain, access_token })
    }

    pub async fn connect_sandbox(&self, sandbox_id: &str) -> AppResult<Option<SandboxConn>> {
        let resp = self
            .http
            .post(format!("{}/sandboxes/{sandbox_id}/connect", config::E2B_API_BASE))
            .header("X-API-Key", &self.config.api_key)
            .json(&json!({ "timeout": config::E2B_SANDBOX_TIMEOUT_SECS }))
            .timeout(Duration::from_secs(config::E2B_REQUEST_TIMEOUT_SECS))
            .send()
            .await
            .map_err(|e| {
                tracing::warn!(error = %e, "cloud workspace connect unreachable");
                AppError::bad_gateway("Cloud workspace service is unreachable")
            })?;
        let status = resp.status();
        if status == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !status.is_success() {
            let detail = resp.text().await.unwrap_or_default();
            tracing::warn!(%status, detail = %detail, "cloud workspace connect failed");
            return Err(AppError::bad_gateway("Failed to connect to cloud workspace"));
        }
        let body: Value = resp.json().await.map_err(|e| {
            tracing::warn!(error = %e, "cloud workspace connect decode failed");
            AppError::bad_gateway("Invalid cloud workspace response")
        })?;
        let domain = body
            .get("domain")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(&self.config.domain)
            .to_string();
        let access_token = body
            .get("envdAccessToken")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        Ok(Some(SandboxConn {
            sandbox_id: sandbox_id.to_string(),
            domain,
            access_token,
        }))
    }

    pub async fn pause_sandbox(&self, sandbox_id: &str) -> AppResult<()> {
        let resp = self
            .http
            .post(format!("{}/sandboxes/{sandbox_id}/pause", config::E2B_API_BASE))
            .header("X-API-Key", &self.config.api_key)
            .timeout(Duration::from_secs(config::E2B_REQUEST_TIMEOUT_SECS))
            .send()
            .await
            .map_err(|e| {
                tracing::warn!(error = %e, "cloud workspace pause unreachable");
                AppError::bad_gateway("Cloud workspace service is unreachable")
            })?;
        let status = resp.status();
        if status.is_success() || status == StatusCode::NOT_FOUND || status == StatusCode::CONFLICT {
            return Ok(());
        }
        let detail = resp.text().await.unwrap_or_default();
        tracing::warn!(%status, detail = %detail, "cloud workspace pause failed");
        Err(AppError::bad_gateway("Failed to pause cloud workspace"))
    }

    pub async fn refresh_sandbox_timeout(&self, sandbox_id: &str) -> AppResult<()> {
        let resp = self
            .http
            .post(format!("{}/sandboxes/{sandbox_id}/timeout", config::E2B_API_BASE))
            .header("X-API-Key", &self.config.api_key)
            .json(&json!({ "timeout": config::E2B_SANDBOX_TIMEOUT_SECS }))
            .timeout(Duration::from_secs(config::E2B_REQUEST_TIMEOUT_SECS))
            .send()
            .await
            .map_err(|e| {
                tracing::warn!(error = %e, "cloud workspace timeout refresh unreachable");
                AppError::bad_gateway("Cloud workspace service is unreachable")
            })?;
        if resp.status().is_success() {
            return Ok(());
        }
        Err(AppError::bad_gateway("Failed to refresh cloud workspace timeout"))
    }

    pub async fn delete_sandbox(&self, sandbox_id: &str) -> AppResult<()> {
        let resp = self
            .http
            .delete(format!("{}/sandboxes/{sandbox_id}", config::E2B_API_BASE))
            .header("X-API-Key", &self.config.api_key)
            .timeout(Duration::from_secs(config::E2B_REQUEST_TIMEOUT_SECS))
            .send()
            .await
            .map_err(|e| {
                tracing::warn!(error = %e, "cloud workspace delete unreachable");
                AppError::bad_gateway("Cloud workspace service is unreachable")
            })?;
        let status = resp.status();
        if status.is_success() || status == StatusCode::NOT_FOUND {
            return Ok(());
        }
        let detail = resp.text().await.unwrap_or_default();
        tracing::warn!(%status, detail = %detail, "cloud workspace delete failed");
        Err(AppError::bad_gateway("Failed to delete cloud workspace"))
    }

    fn envd_request(
        &self,
        client: &reqwest::Client,
        method: Method,
        conn: &SandboxConn,
        path: &str,
    ) -> reqwest::RequestBuilder {
        let mut req = client.request(method, conn.envd_url(path));
        if !conn.access_token.is_empty() {
            req = req.header("X-Access-Token", &conn.access_token);
        }
        req
    }

    async fn rpc_unary(&self, conn: &SandboxConn, procedure: &str, body: Value) -> AppResult<Value> {
        let resp = self
            .envd_request(&self.http, Method::POST, conn, procedure)
            .header("Connect-Protocol-Version", "1")
            .json(&body)
            .timeout(Duration::from_secs(config::E2B_REQUEST_TIMEOUT_SECS))
            .send()
            .await
            .map_err(|e| {
                tracing::warn!(procedure, error = %e, "cloud workspace RPC unreachable");
                AppError::bad_gateway("Cloud workspace is unreachable")
            })?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            tracing::warn!(procedure, %status, detail = %text, "cloud workspace RPC failed");
            return Err(AppError::bad_gateway("Cloud workspace operation failed"));
        }
        if text.trim().is_empty() {
            return Ok(json!({}));
        }
        serde_json::from_str(&text).map_err(|e| {
            tracing::warn!(procedure, error = %e, "cloud workspace RPC invalid JSON");
            AppError::bad_gateway("Invalid cloud workspace response")
        })
    }

    pub async fn stat(&self, conn: &SandboxConn, path: &str) -> AppResult<Option<EnvdStat>> {
        let resp = self
            .envd_request(&self.http, Method::POST, conn, "/filesystem.Filesystem/Stat")
            .header("Connect-Protocol-Version", "1")
            .json(&json!({ "path": path }))
            .timeout(Duration::from_secs(config::E2B_REQUEST_TIMEOUT_SECS))
            .send()
            .await
            .map_err(|e| {
                tracing::warn!(error = %e, "cloud workspace stat unreachable");
                AppError::bad_gateway("Cloud workspace is unreachable")
            })?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if status == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let body: Value = if text.trim().is_empty() {
            Value::Null
        } else {
            serde_json::from_str(&text).map_err(|e| {
                tracing::warn!(error = %e, "cloud workspace stat invalid JSON");
                AppError::bad_gateway("Invalid cloud workspace response")
            })?
        };
        if !status.is_success() {
            if body.get("code").and_then(Value::as_str) == Some("not_found") {
                return Ok(None);
            }
            tracing::warn!(%status, detail = %text, "cloud workspace stat failed");
            return Err(AppError::bad_gateway("Failed to inspect workspace file"));
        }
        Ok(body.get("entry").map(parse_entry))
    }

    pub async fn list_dir(&self, conn: &SandboxConn, path: &str, depth: u32) -> AppResult<Vec<EnvdStat>> {
        let body = self
            .rpc_unary(
                conn,
                "/filesystem.Filesystem/ListDir",
                json!({ "path": path, "depth": depth }),
            )
            .await?;
        Ok(body
            .get("entries")
            .and_then(Value::as_array)
            .map(|items| items.iter().map(parse_entry).collect())
            .unwrap_or_default())
    }

    pub async fn read_bytes_stream(&self, conn: &SandboxConn, path: &str) -> AppResult<reqwest::Response> {
        let resp = self
            .envd_request(&self.streaming_http, Method::GET, conn, "/files")
            .query(&[("path", path), ("username", ENVD_USER)])
            .timeout(Duration::from_secs(120))
            .send()
            .await
            .map_err(|e| {
                tracing::warn!(error = %e, "cloud workspace read unreachable");
                AppError::bad_gateway("Cloud workspace is unreachable")
            })?;
        let status = resp.status();
        if status == StatusCode::NOT_FOUND {
            return Err(AppError::not_found(format!("not found: {path}")));
        }
        if !status.is_success() {
            let detail = resp.text().await.unwrap_or_default();
            tracing::warn!(%status, detail = %detail, "cloud workspace read failed");
            return Err(AppError::bad_gateway("Failed to read workspace file"));
        }
        Ok(resp)
    }

    pub async fn read_bytes(&self, conn: &SandboxConn, path: &str) -> AppResult<Vec<u8>> {
        let resp = self.read_bytes_stream(conn, path).await?;
        resp.bytes().await.map(|b| b.to_vec()).map_err(|e| {
            tracing::warn!(error = %e, "cloud workspace read body failed");
            AppError::bad_gateway("Failed to read workspace file")
        })
    }

    pub async fn read_bytes_prefix(
        &self,
        conn: &SandboxConn,
        path: &str,
        max_bytes: usize,
    ) -> AppResult<(Vec<u8>, bool)> {
        let resp = self
            .envd_request(&self.http, Method::GET, conn, "/files")
            .query(&[("path", path), ("username", ENVD_USER)])
            .timeout(Duration::from_secs(120))
            .send()
            .await
            .map_err(|e| {
                tracing::warn!(error = %e, "cloud workspace read prefix unreachable");
                AppError::bad_gateway("Cloud workspace is unreachable")
            })?;
        let status = resp.status();
        if status == StatusCode::NOT_FOUND {
            return Err(AppError::not_found(format!("not found: {path}")));
        }
        if !status.is_success() {
            let detail = resp.text().await.unwrap_or_default();
            tracing::warn!(%status, detail = %detail, "cloud workspace read prefix failed");
            return Err(AppError::bad_gateway("Failed to read workspace file"));
        }
        let mut stream = resp.bytes_stream();
        let mut buf = Vec::new();
        let mut truncated = false;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| {
                tracing::warn!(error = %e, "cloud workspace read stream failed");
                AppError::bad_gateway("Failed to read workspace file")
            })?;
            buf.extend_from_slice(&chunk);
            if buf.len() > max_bytes {
                truncated = true;
                break;
            }
        }
        Ok((buf, truncated))
    }

    pub async fn write_bytes(&self, conn: &SandboxConn, path: &str, bytes: &[u8]) -> AppResult<()> {
        let filename = path.rsplit('/').next().unwrap_or("file").to_string();
        let form = Form::new().part("file", Part::bytes(bytes.to_vec()).file_name(filename));
        let resp = self
            .envd_request(&self.http, Method::POST, conn, "/files")
            .query(&[("path", path), ("username", ENVD_USER)])
            .multipart(form)
            .timeout(Duration::from_secs(120))
            .send()
            .await
            .map_err(|e| {
                tracing::warn!(error = %e, "cloud workspace write unreachable");
                AppError::bad_gateway("Cloud workspace is unreachable")
            })?;
        let status = resp.status();
        if !status.is_success() {
            let detail = resp.text().await.unwrap_or_default();
            tracing::warn!(%status, detail = %detail, "cloud workspace write failed");
            return Err(AppError::bad_gateway("Failed to write workspace file"));
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn start_process_stream(
        &self,
        conn: &SandboxConn,
        cmd: &str,
        args: &[&str],
        cwd: Option<&str>,
        envs: Option<HashMap<String, String>>,
        pty_size: Option<(u16, u16)>,
        stdin: bool,
    ) -> AppResult<reqwest::Response> {
        let mut process = json!({ "cmd": cmd, "args": args });
        if let Some(dir) = cwd {
            process["cwd"] = json!(dir);
        }
        if let Some(env_map) = envs {
            process["envs"] = json!(env_map);
        }
        let mut payload = json!({ "process": process, "stdin": stdin });
        if let Some((cols, rows)) = pty_size {
            payload["pty"] = json!({ "size": { "cols": cols, "rows": rows } });
        }
        let json_bytes = serde_json::to_vec(&payload)
            .map_err(|e| AppError::other(format!("serialize process start failed: {e}")))?;
        let mut framed = Vec::with_capacity(5 + json_bytes.len());
        framed.push(0);
        framed.extend_from_slice(&(json_bytes.len() as u32).to_be_bytes());
        framed.extend_from_slice(&json_bytes);

        let resp = self
            .envd_request(&self.streaming_http, Method::POST, conn, "/process.Process/Start")
            .header("Connect-Protocol-Version", "1")
            .header("Content-Type", "application/connect+json")
            .body(framed)
            .send()
            .await
            .map_err(|e| {
                tracing::warn!(error = %e, "cloud workspace process start unreachable");
                AppError::bad_gateway("Cloud workspace is unreachable")
            })?;
        let status = resp.status();
        if !status.is_success() {
            let detail = resp.text().await.unwrap_or_default();
            tracing::warn!(%status, detail = %detail, "cloud workspace process start failed");
            return Err(AppError::bad_gateway("Failed to start workspace process"));
        }
        Ok(resp)
    }

    pub async fn send_signal(&self, conn: &SandboxConn, pid: u64, signal: &str) -> AppResult<()> {
        let _ = self
            .rpc_unary(
                conn,
                "/process.Process/SendSignal",
                json!({ "process": { "pid": pid }, "signal": signal }),
            )
            .await?;
        Ok(())
    }

    pub async fn send_input_pty(&self, conn: &SandboxConn, pid: u64, data: &[u8]) -> AppResult<()> {
        let _ = self
            .rpc_unary(
                conn,
                "/process.Process/SendInput",
                json!({
                    "process": { "pid": pid },
                    "input": { "pty": STANDARD.encode(data) }
                }),
            )
            .await?;
        Ok(())
    }

    pub async fn update_pty(&self, conn: &SandboxConn, pid: u64, cols: u16, rows: u16) -> AppResult<()> {
        let _ = self
            .rpc_unary(
                conn,
                "/process.Process/Update",
                json!({
                    "process": { "pid": pid },
                    "pty": { "size": { "cols": cols, "rows": rows } }
                }),
            )
            .await?;
        Ok(())
    }

    pub async fn run_oneshot(
        &self,
        conn: &SandboxConn,
        cmd: &str,
        args: &[&str],
        cwd: Option<&str>,
        envs: Option<HashMap<String, String>>,
        timeout_secs: u64,
    ) -> AppResult<(i32, String, String)> {
        let resp = self
            .start_process_stream(conn, cmd, args, cwd, envs, None, false)
            .await?;
        let mut stream = resp.bytes_stream();
        let mut decoder = ConnectFrameDecoder::default();
        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        let mut exit_code: Option<i32> = None;
        let mut pid: Option<u64> = None;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(timeout_secs);

        loop {
            tokio::select! {
                _ = tokio::time::sleep_until(deadline) => {
                    if let Some(p) = pid {
                        let _ = self.send_signal(conn, p, "SIGNAL_SIGKILL").await;
                    }
                    return Err(AppError::gateway_timeout(format!(
                        "command timed out after {timeout_secs}s"
                    )));
                }
                next = stream.next() => match next {
                    None => break,
                    Some(Err(e)) => {
                        tracing::warn!(error = %e, "cloud workspace command stream error");
                        return Err(AppError::bad_gateway("Workspace command stream failed"));
                    }
                    Some(Ok(chunk)) => {
                        decoder.push(&chunk);
                        loop {
                            match decoder.next_frame() {
                                Ok(None) => break,
                                Ok(Some(ConnectFrame::EndStream(Some(err)))) => return Err(AppError::bad_gateway(err)),
                                Ok(Some(ConnectFrame::EndStream(None))) => {}
                                Ok(Some(ConnectFrame::Message(val))) => {
                                    if let Some(ev) = parse_process_event(&val) {
                                        match ev {
                                            EnvdProcessEvent::Start { pid: p } => pid = Some(p),
                                            EnvdProcessEvent::Data { stdout: o, stderr: e, .. } => {
                                                if let Some(o) = o { stdout.extend_from_slice(&o); }
                                                if let Some(e) = e { stderr.extend_from_slice(&e); }
                                            }
                                            EnvdProcessEvent::End { exit_code: c } => exit_code = Some(c),
                                        }
                                    }
                                }
                                Err(e) => return Err(AppError::bad_gateway(e)),
                            }
                        }
                        if exit_code.is_some() {
                            break;
                        }
                    }
                }
            }
        }

        let code = exit_code.ok_or_else(|| {
            AppError::bad_gateway("Workspace command ended without exit status")
        })?;
        Ok((
            code,
            String::from_utf8_lossy(&stdout).into_owned(),
            String::from_utf8_lossy(&stderr).into_owned(),
        ))
    }
}
