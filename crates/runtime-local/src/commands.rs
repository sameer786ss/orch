use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use orch_engine::command::{CommandRegistry, CommandResult, CommandStatus, CommandTaskStatus};
use orch_engine::error::{AppError, AppResult};
use process_wrap::tokio::{CommandWrap, KillOnDrop};
#[cfg(windows)]
use process_wrap::tokio::JobObject;
#[cfg(unix)]
use process_wrap::tokio::ProcessGroup;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

use crate::env::login_shell_path;

#[derive(Clone, Default)]
pub struct CommandManager {
    registry: CommandRegistry,
}

impl CommandManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn execute(
        &self,
        command: &str,
        cwd: &Path,
        wait_ms: u64,
        timeout_secs: u64,
        run_id: &str,
    ) -> AppResult<CommandResult> {
        let mut cmd = build_shell_command(command, cwd);
        cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());

        let mut wrap = CommandWrap::from(cmd);
        #[cfg(unix)]
        wrap.wrap(ProcessGroup::leader());
        #[cfg(windows)]
        wrap.wrap(JobObject);
        wrap.wrap(KillOnDrop);

        let mut child = wrap
            .spawn()
            .map_err(|e| AppError::other(format!("Failed to spawn command: {e}")))?;
        let stdout_pipe = child.stdout().take();
        let stderr_pipe = child.stderr().take();

        let (task_id, handle, done, cancel_token) = self.registry.insert(command, run_id, wait_ms == 0);
        let done_bg = Arc::clone(&done);
        let handle_bg = handle.clone();

        tokio::spawn(async move {
            let stdout_handle = handle_bg.clone();
            let stdout_reader = tokio::spawn(async move {
                if let Some(mut reader) = stdout_pipe {
                    let mut buf = [0u8; 4096];
                    while let Ok(n) = reader.read(&mut buf).await {
                        if n == 0 {
                            break;
                        }
                        stdout_handle.push_stdout(&buf[..n]);
                    }
                }
            });
            let stderr_handle = handle_bg.clone();
            let stderr_reader = tokio::spawn(async move {
                if let Some(mut reader) = stderr_pipe {
                    let mut buf = [0u8; 4096];
                    while let Ok(n) = reader.read(&mut buf).await {
                        if n == 0 {
                            break;
                        }
                        stderr_handle.push_stderr(&buf[..n]);
                    }
                }
            });

            tokio::select! {
                _ = cancel_token.cancelled() => {
                    let _ = Box::into_pin(child.kill()).await;
                    stdout_reader.abort();
                    stderr_reader.abort();
                    handle_bg.set_cancelled();
                }
                result = tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait()) => {
                    match result {
                        Ok(Ok(exit)) => {
                            let _ = stdout_reader.await;
                            let _ = stderr_reader.await;
                            handle_bg.set_completed(exit.code().unwrap_or(-1));
                        }
                        Ok(Err(e)) => {
                            stdout_reader.abort();
                            stderr_reader.abort();
                            handle_bg.set_failed(&format!("Process wait error: {e}"));
                        }
                        Err(_) => {
                            let _ = Box::into_pin(child.kill()).await;
                            stdout_reader.abort();
                            stderr_reader.abort();
                            handle_bg.set_timed_out(&format!("\nCommand timed out after {timeout_secs}s"));
                        }
                    }
                }
            }
            done_bg.notify_waiters();
        });

        let finished = if wait_ms == 0 {
            false
        } else {
            let notified = done.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if !handle.is_running() {
                true
            } else {
                tokio::time::timeout(Duration::from_millis(wait_ms), notified).await.is_ok()
            }
        };

        let status = self
            .registry
            .get_status(&task_id)
            .ok_or_else(|| AppError::other("Command task disappeared"))?;

        if finished || status.status != CommandStatus::Running {
            Ok(CommandResult {
                status: status.status,
                exit_code: status.exit_code,
                stdout: status.stdout,
                stderr: status.stderr,
                background_task_id: None,
            })
        } else {
            self.registry.mark_background(&task_id);
            Ok(CommandResult {
                status: CommandStatus::Running,
                exit_code: None,
                stdout: status.stdout,
                stderr: status.stderr,
                background_task_id: Some(task_id),
            })
        }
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

    pub fn kill_all(&self) {
        self.registry.kill_all();
    }
}

fn build_shell_command(command: &str, cwd: &Path) -> Command {
    #[cfg(windows)]
    let mut cmd = {
        use windows::Win32::System::Threading::CREATE_NO_WINDOW;
        let mut c = Command::new("powershell.exe");
        c.args(["-NoProfile", "-NonInteractive", "-Command", command]);
        c.creation_flags(CREATE_NO_WINDOW.0);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|s| !s.is_empty() && Path::new(s).exists())
            .unwrap_or_else(|| "/bin/sh".to_string());
        let mut c = Command::new(shell);
        c.args(["-c", command]);
        c
    };
    cmd.current_dir(cwd);
    if let Some(path) = login_shell_path() {
        cmd.env("PATH", path);
    }
    cmd
}
