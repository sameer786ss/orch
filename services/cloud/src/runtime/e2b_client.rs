use std::collections::HashMap;
use std::marker::PhantomData;
use std::time::Duration;

use bytes::{BufMut, Bytes, BytesMut};
use futures::stream::BoxStream;
use futures::StreamExt;
use orch_core::error::{AppError, AppResult};
use prost::Message;
use reqwest::multipart::{Form, Part};
use reqwest::{Method, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::runtime::config::{self, E2bConfig};

pub mod proto {
    pub mod filesystem {
        include!(concat!(env!("OUT_DIR"), "/filesystem.rs"));
    }
    pub mod process {
        include!(concat!(env!("OUT_DIR"), "/process.rs"));
    }
}

use proto::filesystem::{
    EntryInfo, FileType, ListDirRequest, ListDirResponse, MoveRequest, MoveResponse, RemoveRequest,
    RemoveResponse, StatRequest, StatResponse,
};
use proto::process::{
    process_event, process_input, process_selector, pty, ProcessConfig, ProcessEvent,
    ProcessInput, ProcessSelector, Pty, SendInputRequest, SendInputResponse, SendSignalRequest,
    SendSignalResponse, Signal, StartRequest, StartResponse, UpdateRequest, UpdateResponse,
};

const ENVD_USER: &str = "user";
const CONNECT_PROTOCOL_VERSION: &str = "1";
const CONNECT_UNARY_CONTENT_TYPE: &str = "application/proto";
const CONNECT_STREAM_CONTENT_TYPE: &str = "application/connect+proto";
const MAX_CONNECT_FRAME_BYTES: usize = 16 * 1024 * 1024;
const MAX_ONESHOT_OUTPUT_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct SandboxConn {
    pub sandbox_id: String,
    pub domain: String,
    pub access_token: String,
}

impl SandboxConn {
    pub fn new(sandbox_id: String, domain: String, access_token: String) -> AppResult<Self> {
        Ok(Self {
            sandbox_id,
            domain,
            access_token,
        })
    }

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

#[derive(Deserialize)]
struct ConnectErrorBody {
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

#[derive(Deserialize)]
struct ConnectEndStream {
    #[serde(default)]
    error: Option<ConnectErrorBody>,
}

struct ConnectRpcError {
    status: StatusCode,
    code: Option<String>,
    message: String,
}

impl ConnectRpcError {
    fn from_http(status: StatusCode, body: &[u8]) -> Self {
        match serde_json::from_slice::<ConnectErrorBody>(body) {
            Ok(parsed) => Self {
                status,
                code: parsed.code,
                message: parsed.message.unwrap_or_else(|| format!("HTTP {status}")),
            },
            Err(_) => Self {
                status,
                code: None,
                message: String::from_utf8_lossy(body).into_owned(),
            },
        }
    }

    fn is_not_found(&self) -> bool {
        self.code.as_deref() == Some("not_found")
    }
}

pub struct ConnectStream<T> {
    stream: BoxStream<'static, Result<Bytes, reqwest::Error>>,
    buf: BytesMut,
    _marker: PhantomData<T>,
}

impl<T: Message + Default> ConnectStream<T> {
    fn new(stream: impl futures::Stream<Item = Result<Bytes, reqwest::Error>> + Send + 'static) -> Self {
        Self {
            stream: Box::pin(stream),
            buf: BytesMut::new(),
            _marker: PhantomData,
        }
    }

    pub async fn message(&mut self) -> Result<Option<T>, String> {
        while self.buf.len() < 5 {
            match self.stream.next().await {
                Some(Ok(chunk)) => self.buf.extend_from_slice(&chunk),
                Some(Err(err)) => return Err(err.to_string()),
                None => {
                    return if self.buf.is_empty() {
                        Ok(None)
                    } else {
                        Err("truncated Connect stream header".to_string())
                    };
                }
            }
        }

        let flags = self.buf[0];
        let len = u32::from_be_bytes([self.buf[1], self.buf[2], self.buf[3], self.buf[4]]) as usize;
        if len > MAX_CONNECT_FRAME_BYTES {
            return Err(format!("Connect frame too large ({len} bytes)"));
        }

        while self.buf.len() < 5 + len {
            match self.stream.next().await {
                Some(Ok(chunk)) => self.buf.extend_from_slice(&chunk),
                Some(Err(err)) => return Err(err.to_string()),
                None => return Err("truncated Connect stream frame".to_string()),
            }
        }

        let mut frame = self.buf.split_to(5 + len);
        let payload = frame.split_off(5);

        if (flags & 0x02) != 0 {
            let end: ConnectEndStream = serde_json::from_slice(&payload)
                .map_err(|e| format!("invalid Connect end-stream frame: {e}"))?;
            if let Some(err) = end.error {
                let code = err.code.as_deref().unwrap_or("unknown");
                let msg = err.message.as_deref().unwrap_or("stream error");
                return Err(format!("{code}: {msg}"));
            }
            return Ok(None);
        }
        if (flags & 0x01) != 0 {
            return Err("unsupported compressed Connect frame".to_string());
        }

        T::decode(payload)
            .map(Some)
            .map_err(|e| format!("invalid Connect response frame: {e}"))
    }
}

#[derive(Debug, Clone)]
pub struct EnvdStat {
    pub name: String,
    pub is_file: bool,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub mtime_ms: Option<i64>,
}

fn entry_to_stat(entry: EntryInfo) -> EnvdStat {
    let is_symlink = entry.is_symlink || entry.r#type == FileType::Symlink as i32;
    let is_dir = !is_symlink && entry.r#type == FileType::Directory as i32;
    let is_file = !is_symlink && entry.r#type == FileType::File as i32;
    let mtime_ms = entry.modified_time.map(|ts| {
        ts.seconds
            .saturating_mul(1000)
            .saturating_add(i64::from(ts.nanos / 1_000_000))
    });
    EnvdStat {
        name: entry.name,
        is_file,
        is_dir,
        is_symlink,
        size: entry.size.max(0) as u64,
        mtime_ms,
    }
}

pub fn decode_process_event(ev: ProcessEvent) -> Option<process_event::Event> {
    ev.event
}

#[derive(Clone)]
pub struct E2bClient {
    config: E2bConfig,
    http: reqwest::Client,
    streaming_http: reqwest::Client,
}

impl E2bClient {
    pub fn new(config: E2bConfig, http: reqwest::Client, streaming_http: reqwest::Client) -> Self {
        Self {
            config,
            http,
            streaming_http,
        }
    }

    #[tracing::instrument(name = "e2b.create_sandbox", skip(self), fields(user_id = %user_id, workspace = %workspace_uri))]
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
            .unwrap_or(config::E2B_DOMAIN)
            .to_string();
        let access_token = body
            .get("envdAccessToken")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        SandboxConn::new(sandbox_id, domain, access_token)
    }

    #[tracing::instrument(name = "e2b.connect_sandbox", skip(self), fields(sandbox_id = %sandbox_id))]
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
            .unwrap_or(config::E2B_DOMAIN)
            .to_string();
        let access_token = body
            .get("envdAccessToken")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        Ok(Some(SandboxConn::new(
            sandbox_id.to_string(),
            domain,
            access_token,
        )?))
    }

    #[tracing::instrument(name = "e2b.pause_sandbox", skip(self), fields(sandbox_id = %sandbox_id))]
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

    #[tracing::instrument(name = "e2b.delete_sandbox", skip(self), fields(sandbox_id = %sandbox_id))]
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

    fn envd_http(
        &self,
        client: &reqwest::Client,
        method: Method,
        conn: &SandboxConn,
        path: &str,
    ) -> reqwest::RequestBuilder {
        let mut req = client
            .request(method, conn.envd_url(path))
            .basic_auth(ENVD_USER, Some(""));
        if !conn.access_token.is_empty() {
            req = req.header("X-Access-Token", &conn.access_token);
        }
        req
    }

    async fn connect_unary<Req: Message, Resp: Message + Default>(
        &self,
        conn: &SandboxConn,
        procedure: &str,
        req: &Req,
    ) -> Result<Resp, ConnectRpcError> {
        let resp = self
            .envd_http(&self.http, Method::POST, conn, procedure)
            .header("Connect-Protocol-Version", CONNECT_PROTOCOL_VERSION)
            .header("Content-Type", CONNECT_UNARY_CONTENT_TYPE)
            .body(req.encode_to_vec())
            .timeout(Duration::from_secs(config::E2B_REQUEST_TIMEOUT_SECS))
            .send()
            .await
            .map_err(|e| ConnectRpcError {
                status: StatusCode::BAD_GATEWAY,
                code: Some("unavailable".to_string()),
                message: e.to_string(),
            })?;
        let status = resp.status();
        let bytes = resp.bytes().await.map_err(|e| ConnectRpcError {
            status: StatusCode::BAD_GATEWAY,
            code: Some("unavailable".to_string()),
            message: e.to_string(),
        })?;
        if !status.is_success() {
            return Err(ConnectRpcError::from_http(status, &bytes));
        }
        Resp::decode(bytes.as_ref()).map_err(|e| ConnectRpcError {
            status: StatusCode::BAD_GATEWAY,
            code: Some("internal".to_string()),
            message: format!("invalid Connect protobuf response: {e}"),
        })
    }

    pub async fn stat(&self, conn: &SandboxConn, path: &str) -> AppResult<Option<EnvdStat>> {
        let req = StatRequest {
            path: path.to_string(),
        };
        match self
            .connect_unary::<StatRequest, StatResponse>(conn, "/filesystem.Filesystem/Stat", &req)
            .await
        {
            Ok(resp) => Ok(resp.entry.map(entry_to_stat)),
            Err(err) if err.is_not_found() => Ok(None),
            Err(err) => {
                tracing::warn!(status = %err.status, code = ?err.code, msg = %err.message, "cloud workspace stat failed");
                Err(AppError::bad_gateway("Failed to inspect workspace file"))
            }
        }
    }

    pub async fn list_dir(&self, conn: &SandboxConn, path: &str, depth: u32) -> AppResult<Vec<EnvdStat>> {
        let req = ListDirRequest {
            path: path.to_string(),
            depth,
        };
        let resp: ListDirResponse = self
            .connect_unary(conn, "/filesystem.Filesystem/ListDir", &req)
            .await
            .map_err(|err| {
                tracing::warn!(status = %err.status, code = ?err.code, msg = %err.message, "cloud workspace list_dir failed");
                AppError::bad_gateway("Cloud workspace operation failed")
            })?;
        Ok(resp.entries.into_iter().map(entry_to_stat).collect())
    }

    pub async fn read_bytes_stream(&self, conn: &SandboxConn, path: &str) -> AppResult<reqwest::Response> {
        let resp = self
            .envd_http(&self.streaming_http, Method::GET, conn, "/files")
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
            .envd_http(&self.streaming_http, Method::GET, conn, "/files")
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
            .envd_http(&self.http, Method::POST, conn, "/files")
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

    pub async fn remove(&self, conn: &SandboxConn, path: &str) -> AppResult<()> {
        let req = RemoveRequest { path: path.to_string() };
        self.connect_unary::<RemoveRequest, RemoveResponse>(conn, "/filesystem.Filesystem/Remove", &req)
            .await
            .map(|_| ())
            .map_err(|err| {
                if err.is_not_found() {
                    AppError::not_found(format!("not found: {path}"))
                } else {
                    tracing::warn!(status = %err.status, code = ?err.code, msg = %err.message, "cloud workspace remove failed");
                    AppError::bad_gateway("Failed to remove workspace file")
                }
            })
    }

    pub async fn move_file(&self, conn: &SandboxConn, source: &str, destination: &str) -> AppResult<()> {
        let req = MoveRequest {
            source: source.to_string(),
            destination: destination.to_string(),
        };
        self.connect_unary::<MoveRequest, MoveResponse>(conn, "/filesystem.Filesystem/Move", &req)
            .await
            .map(|_| ())
            .map_err(|err| {
                if err.is_not_found() {
                    AppError::not_found(format!("not found: {source}"))
                } else {
                    tracing::warn!(status = %err.status, code = ?err.code, msg = %err.message, "cloud workspace move failed");
                    AppError::bad_gateway("Failed to move workspace file")
                }
            })
    }

    #[allow(clippy::too_many_arguments)]
    #[tracing::instrument(
        name = "e2b.start_process_stream",
        skip(self, conn, args, envs),
        fields(sandbox_id = %conn.sandbox_id, cmd = %cmd, cwd = ?cwd, pty = pty_size.is_some())
    )]
    pub async fn start_process_stream(
        &self,
        conn: &SandboxConn,
        cmd: &str,
        args: &[&str],
        cwd: Option<&str>,
        envs: Option<HashMap<String, String>>,
        pty_size: Option<(u16, u16)>,
        stdin: bool,
    ) -> AppResult<ConnectStream<StartResponse>> {
        let req = StartRequest {
            process: Some(ProcessConfig {
                cmd: cmd.to_string(),
                args: args.iter().map(|s| (*s).to_string()).collect(),
                envs: envs.unwrap_or_default(),
                cwd: cwd.map(str::to_string),
            }),
            pty: pty_size.map(|(cols, rows)| Pty {
                size: Some(pty::Size {
                    cols: u32::from(cols),
                    rows: u32::from(rows),
                }),
            }),
            tag: None,
            stdin: Some(stdin),
        };
        let payload = req.encode_to_vec();
        let mut framed = Vec::with_capacity(5 + payload.len());
        framed.put_u8(0);
        framed.put_u32(payload.len() as u32);
        framed.extend_from_slice(&payload);

        let resp = tokio::time::timeout(
            Duration::from_secs(config::E2B_REQUEST_TIMEOUT_SECS),
            self.envd_http(&self.streaming_http, Method::POST, conn, "/process.Process/Start")
                .header("Connect-Protocol-Version", CONNECT_PROTOCOL_VERSION)
                .header("Content-Type", CONNECT_STREAM_CONTENT_TYPE)
                .body(framed)
                .send(),
        )
        .await
        .map_err(|_| AppError::gateway_timeout("Timed out starting workspace process"))?
        .map_err(|err| {
            tracing::warn!(error = %err, "cloud workspace process start unreachable");
            AppError::bad_gateway(format!("Failed to start workspace process: {err}"))
        })?;

        let status = resp.status();
        if !status.is_success() {
            let bytes = resp.bytes().await.unwrap_or_default();
            let err = ConnectRpcError::from_http(status, &bytes);
            tracing::warn!(status = %err.status, code = ?err.code, msg = %err.message, "cloud workspace process start failed");
            return Err(AppError::bad_gateway(format!(
                "Failed to start workspace process ({}): {}",
                err.status, err.message
            )));
        }

        Ok(ConnectStream::new(resp.bytes_stream()))
    }

    pub async fn kill_process(&self, conn: &SandboxConn, pid: u32) -> AppResult<()> {
        let req = SendSignalRequest {
            process: Some(ProcessSelector {
                selector: Some(process_selector::Selector::Pid(pid)),
            }),
            signal: Signal::Sigkill as i32,
        };
        let _: SendSignalResponse = self
            .connect_unary(conn, "/process.Process/SendSignal", &req)
            .await
            .map_err(|err| {
                tracing::warn!(status = %err.status, code = ?err.code, msg = %err.message, "cloud workspace send_signal failed");
                AppError::bad_gateway("Cloud workspace signal failed")
            })?;
        Ok(())
    }

    pub async fn send_input_pty(&self, conn: &SandboxConn, pid: u32, data: Vec<u8>) -> AppResult<()> {
        let req = SendInputRequest {
            process: Some(ProcessSelector {
                selector: Some(process_selector::Selector::Pid(pid)),
            }),
            input: Some(ProcessInput {
                input: Some(process_input::Input::Pty(data)),
            }),
        };
        let _: SendInputResponse = self
            .connect_unary(conn, "/process.Process/SendInput", &req)
            .await
            .map_err(|err| {
                tracing::warn!(status = %err.status, code = ?err.code, msg = %err.message, "cloud workspace send_input failed");
                AppError::bad_gateway("Cloud workspace input failed")
            })?;
        Ok(())
    }

    pub async fn update_pty(&self, conn: &SandboxConn, pid: u32, cols: u16, rows: u16) -> AppResult<()> {
        let req = UpdateRequest {
            process: Some(ProcessSelector {
                selector: Some(process_selector::Selector::Pid(pid)),
            }),
            pty: Some(Pty {
                size: Some(pty::Size {
                    cols: u32::from(cols),
                    rows: u32::from(rows),
                }),
            }),
        };
        let _: UpdateResponse = self
            .connect_unary(conn, "/process.Process/Update", &req)
            .await
            .map_err(|err| {
                tracing::warn!(status = %err.status, code = ?err.code, msg = %err.message, "cloud workspace update_pty failed");
                AppError::bad_gateway("Cloud workspace resize failed")
            })?;
        Ok(())
    }

    #[tracing::instrument(
        name = "e2b.run_oneshot",
        skip(self, conn, args, envs),
        fields(sandbox_id = %conn.sandbox_id, cmd = %cmd, cwd = ?cwd, timeout_secs = timeout_secs)
    )]
    pub async fn run_oneshot(
        &self,
        conn: &SandboxConn,
        cmd: &str,
        args: &[&str],
        cwd: Option<&str>,
        envs: Option<HashMap<String, String>>,
        timeout_secs: u64,
    ) -> AppResult<(i32, String, String)> {
        let mut stream = self
            .start_process_stream(conn, cmd, args, cwd, envs, None, false)
            .await?;
        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        let mut exit_code: Option<i32> = None;
        let mut pid: Option<u32> = None;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(timeout_secs);

        loop {
            tokio::select! {
                _ = tokio::time::sleep_until(deadline) => {
                    if let Some(p) = pid {
                        let _ = self.kill_process(conn, p).await;
                    }
                    return Err(AppError::gateway_timeout(format!(
                        "command timed out after {timeout_secs}s"
                    )));
                }
                msg = stream.message() => match msg {
                    Ok(None) => break,
                    Err(err) => {
                        if let Some(p) = pid {
                            let _ = self.kill_process(conn, p).await;
                        }
                        tracing::warn!(error = %err, "cloud workspace command stream error");
                        return Err(AppError::bad_gateway(format!("Workspace command stream failed: {err}")));
                    }
                    Ok(Some(StartResponse { event: Some(ev) })) => {
                        match decode_process_event(ev) {
                            Some(process_event::Event::Start(s)) => pid = Some(s.pid),
                            Some(process_event::Event::Data(d)) => match d.output {
                                Some(process_event::data_event::Output::Stdout(o)) => {
                                    let room = MAX_ONESHOT_OUTPUT_BYTES.saturating_sub(stdout.len());
                                    stdout.extend_from_slice(&o[..o.len().min(room)]);
                                }
                                Some(process_event::data_event::Output::Stderr(e)) => {
                                    let room = MAX_ONESHOT_OUTPUT_BYTES.saturating_sub(stderr.len());
                                    stderr.extend_from_slice(&e[..e.len().min(room)]);
                                }
                                _ => {}
                            },
                            Some(process_event::Event::End(end)) => {
                                let computed_code = if !end.exited && end.exit_code == 0 {
                                    -1
                                } else {
                                    end.exit_code
                                };
                                if let Some(err_msg) = end.error.filter(|s| !s.is_empty())
                                    && stderr.is_empty()
                                    && computed_code != 0
                                {
                                    let room = MAX_ONESHOT_OUTPUT_BYTES.saturating_sub(stderr.len());
                                    let err_bytes = err_msg.as_bytes();
                                    stderr.extend_from_slice(&err_bytes[..err_bytes.len().min(room)]);
                                }
                                exit_code = Some(computed_code);
                            }
                            Some(process_event::Event::Keepalive(_)) | None => {}
                        }
                    }
                    Ok(Some(_)) => {}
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
