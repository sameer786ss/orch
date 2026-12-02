use std::collections::HashMap;
use std::time::Duration;

use futures::StreamExt;
use orch_engine::error::{AppError, AppResult};
use reqwest::multipart::{Form, Part};
use reqwest::{Method, StatusCode};
use serde_json::{json, Value};
use tonic::metadata::MetadataValue;
use tonic::service::Interceptor;
use tonic::transport::{Channel, ClientTlsConfig, Endpoint};

use crate::config::{self, E2bConfig};

pub mod proto {
    pub mod filesystem {
        tonic::include_proto!("filesystem");
    }
    pub mod process {
        tonic::include_proto!("process");
    }
}

use proto::filesystem::filesystem_client::FilesystemClient;
use proto::filesystem::{EntryInfo, FileType, ListDirRequest, StatRequest};
use proto::process::process_client::ProcessClient;
use proto::process::{
    process_event, process_input, process_selector, pty, ProcessConfig, ProcessEvent,
    ProcessInput, ProcessSelector, Pty, SendInputRequest, SendSignalRequest, Signal,
    StartRequest, StartResponse, UpdateRequest,
};

const ENVD_USER: &str = "user";

#[derive(Clone)]
pub struct EnvdAuth {
    token: Option<MetadataValue<tonic::metadata::Ascii>>,
}

impl Interceptor for EnvdAuth {
    fn call(
        &mut self,
        mut req: tonic::Request<()>,
    ) -> Result<tonic::Request<()>, tonic::Status> {
        if let Some(ref val) = self.token {
            req.metadata_mut().insert("x-access-token", val.clone());
        }
        Ok(req)
    }
}

#[derive(Debug, Clone)]
pub struct SandboxConn {
    pub sandbox_id: String,
    pub domain: String,
    pub access_token: String,
    channel: Channel,
}

impl SandboxConn {
    pub fn new(sandbox_id: String, domain: String, access_token: String) -> AppResult<Self> {
        let base = format!("https://{}-{sandbox_id}.{domain}", config::E2B_ENVD_PORT);
        let endpoint = Endpoint::from_shared(base)
            .map_err(|e| AppError::bad_gateway(format!("Invalid sandbox endpoint: {e}")))?
            .tls_config(ClientTlsConfig::new().with_webpki_roots())
            .map_err(|e| AppError::bad_gateway(format!("Invalid sandbox TLS config: {e}")))?
            .http2_keep_alive_interval(Duration::from_secs(30))
            .keep_alive_while_idle(true)
            .connect_timeout(Duration::from_secs(10));
        let channel = endpoint.connect_lazy();
        Ok(Self {
            sandbox_id,
            domain,
            access_token,
            channel,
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

    fn auth(&self) -> EnvdAuth {
        let token = (!self.access_token.is_empty())
            .then(|| MetadataValue::try_from(self.access_token.as_str()).ok())
            .flatten();
        EnvdAuth { token }
    }

    fn fs_client(&self) -> FilesystemClient<tonic::service::interceptor::InterceptedService<Channel, EnvdAuth>> {
        FilesystemClient::with_interceptor(self.channel.clone(), self.auth())
    }

    fn proc_client(&self) -> ProcessClient<tonic::service::interceptor::InterceptedService<Channel, EnvdAuth>> {
        ProcessClient::with_interceptor(self.channel.clone(), self.auth())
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

fn entry_to_stat(entry: EntryInfo) -> EnvdStat {
    let is_dir = entry.r#type == FileType::Directory as i32;
    let is_file = !is_dir && entry.r#type == FileType::File as i32;
    let mtime_ms = entry.modified_time.map(|ts| {
        ts.seconds
            .saturating_mul(1000)
            .saturating_add(i64::from(ts.nanos / 1_000_000))
    });
    EnvdStat {
        name: entry.name,
        is_file,
        is_dir,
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
        SandboxConn::new(sandbox_id, domain, access_token)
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
        Ok(Some(SandboxConn::new(
            sandbox_id.to_string(),
            domain,
            access_token,
        )?))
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

    fn envd_http(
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

    pub async fn stat(&self, conn: &SandboxConn, path: &str) -> AppResult<Option<EnvdStat>> {
        let mut client = conn.fs_client();
        let mut req = tonic::Request::new(StatRequest {
            path: path.to_string(),
        });
        req.set_timeout(Duration::from_secs(config::E2B_REQUEST_TIMEOUT_SECS));
        match client.stat(req).await {
            Ok(resp) => Ok(resp.into_inner().entry.map(entry_to_stat)),
            Err(status) if status.code() == tonic::Code::NotFound => Ok(None),
            Err(status) => {
                tracing::warn!(code = ?status.code(), msg = %status.message(), "cloud workspace stat failed");
                Err(AppError::bad_gateway("Failed to inspect workspace file"))
            }
        }
    }

    pub async fn list_dir(&self, conn: &SandboxConn, path: &str, depth: u32) -> AppResult<Vec<EnvdStat>> {
        let mut client = conn.fs_client();
        let mut req = tonic::Request::new(ListDirRequest {
            path: path.to_string(),
            depth,
        });
        req.set_timeout(Duration::from_secs(config::E2B_REQUEST_TIMEOUT_SECS));
        let resp = client.list_dir(req).await.map_err(|status| {
            tracing::warn!(code = ?status.code(), msg = %status.message(), "cloud workspace list_dir failed");
            AppError::bad_gateway("Cloud workspace operation failed")
        })?;
        Ok(resp
            .into_inner()
            .entries
            .into_iter()
            .map(entry_to_stat)
            .collect())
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
            .envd_http(&self.http, Method::GET, conn, "/files")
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
    ) -> AppResult<tonic::Streaming<StartResponse>> {
        let mut client = conn.proc_client();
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
        let resp = client.start(req).await.map_err(|status| {
            tracing::warn!(code = ?status.code(), msg = %status.message(), "cloud workspace process start failed");
            AppError::bad_gateway("Failed to start workspace process")
        })?;
        Ok(resp.into_inner())
    }

    pub async fn kill_process(&self, conn: &SandboxConn, pid: u32) -> AppResult<()> {
        let mut client = conn.proc_client();
        let req = SendSignalRequest {
            process: Some(ProcessSelector {
                selector: Some(process_selector::Selector::Pid(pid)),
            }),
            signal: Signal::Sigkill as i32,
        };
        client.send_signal(req).await.map_err(|status| {
            tracing::warn!(code = ?status.code(), msg = %status.message(), "cloud workspace send_signal failed");
            AppError::bad_gateway("Cloud workspace signal failed")
        })?;
        Ok(())
    }

    pub async fn send_input_pty(&self, conn: &SandboxConn, pid: u32, data: Vec<u8>) -> AppResult<()> {
        let mut client = conn.proc_client();
        let req = SendInputRequest {
            process: Some(ProcessSelector {
                selector: Some(process_selector::Selector::Pid(pid)),
            }),
            input: Some(ProcessInput {
                input: Some(process_input::Input::Pty(data)),
            }),
        };
        client.send_input(req).await.map_err(|status| {
            tracing::warn!(code = ?status.code(), msg = %status.message(), "cloud workspace send_input failed");
            AppError::bad_gateway("Cloud workspace input failed")
        })?;
        Ok(())
    }

    pub async fn update_pty(&self, conn: &SandboxConn, pid: u32, cols: u16, rows: u16) -> AppResult<()> {
        let mut client = conn.proc_client();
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
        client.update(req).await.map_err(|status| {
            tracing::warn!(code = ?status.code(), msg = %status.message(), "cloud workspace update_pty failed");
            AppError::bad_gateway("Cloud workspace resize failed")
        })?;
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
                    Err(status) => {
                        tracing::warn!(code = ?status.code(), msg = %status.message(), "cloud workspace command stream error");
                        return Err(AppError::bad_gateway("Workspace command stream failed"));
                    }
                    Ok(Some(StartResponse { event: Some(ev) })) => {
                        match decode_process_event(ev) {
                            Some(process_event::Event::Start(s)) => pid = Some(s.pid),
                            Some(process_event::Event::Data(d)) => match d.output {
                                Some(process_event::data_event::Output::Stdout(o)) => stdout.extend_from_slice(&o),
                                Some(process_event::data_event::Output::Stderr(e)) => stderr.extend_from_slice(&e),
                                _ => {}
                            },
                            Some(process_event::Event::End(end)) => {
                                exit_code = Some(end.exit_code);
                                break;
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
