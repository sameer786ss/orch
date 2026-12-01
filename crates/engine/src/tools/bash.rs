use std::sync::Arc;

use rig::tool::{Tool, ToolExecutionError};
use schemars::JsonSchema;
use serde::Deserialize;

use crate::cached_schema;
use crate::command::{CommandStatus, OUTPUT_RING_BYTES};
use crate::config;
use crate::error::AppError;
use crate::tools::{clamp_timeout_secs, tool_failure, ToolError, EXECUTE_BASH, GET_COMMAND_STATUS, STOP_COMMAND};
use crate::traits::WorkspaceRuntime;

const OUTPUT_TAIL_LINES: usize = 200;

fn format_streams(stdout: &str, stderr: &str) -> String {
    let half = config::MAX_TOOL_OUTPUT_CHARS / 2;
    format!(
        "[STDOUT]\n{}\n\n[STDERR]\n{}",
        crate::util::clip_middle(stdout, half),
        crate::util::clip_middle(stderr, half)
    )
}

#[derive(Deserialize, JsonSchema)]
pub struct ExecuteBashArgs {
    #[schemars(description = "The bash command to execute. It must not wait for terminal input; include explicit flags for non-interactive behavior.")]
    pub command: String,
    #[serde(rename = "Cwd", default)]
    #[schemars(description = "The current working directory for the command. Must be a directory inside the active workspace. Defaults to the workspace root.")]
    pub cwd: Option<String>,
    #[serde(rename = "WaitMsBeforeAsync", default)]
    #[schemars(description = "This specifies the number of milliseconds to wait after starting the command before sending it to the background. If you want the command to complete execution synchronously, set this to a large enough value that you expect the command to complete in that time under ordinary circumstances. If you're starting an interactive or long-running command such as a server or watcher, set it to a small value (e.g. 500ms) so the command continues in the background. Defaults to 30000.")]
    pub wait_ms_before_async: Option<u64>,
    #[serde(rename = "TimeoutSecs", default)]
    #[schemars(description = "Maximum execution lifetime in seconds before the command is forcefully terminated. Defaults to 1800 and is clamped to 1-1800.")]
    pub timeout_secs: Option<u64>,
}

pub struct ExecuteBash {
    pub(crate) ops: Arc<dyn WorkspaceRuntime>,
    pub(crate) run_id: String,
}

impl Tool for ExecuteBash {
    const NAME: &'static str = EXECUTE_BASH;
    type Error = ToolError;
    type Args = ExecuteBashArgs;
    type Output = String;

    fn description(&self) -> String {
        "Executes a shell command in the active workspace and returns stdout and stderr (bash/sh on macOS and Linux, PowerShell on Windows). Prefer focused, non-interactive commands that answer the current task. The command runs in the foreground for up to WaitMsBeforeAsync milliseconds; if it has not finished by then it keeps running in the background and the result contains a task_id. Specify TimeoutSecs (1-1800) to bound maximum command lifetime; expired commands are killed. Use get_command_status to read the output of a background task and stop_command to end it. A non-zero exit code is reported as an error."
            .to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        cached_schema!(ExecuteBashArgs)
    }

    fn map_error(&self, error: Self::Error) -> ToolExecutionError {
        tool_failure(error)
    }

    async fn call(&self, _ctx: &mut rig::tool::ToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        if args.command.trim().is_empty() {
            return Err(ToolError::msg("command must not be empty"));
        }
        let root = self.ops.root().ok_or(AppError::NoWorkspace)?;
        let cwd = match args.cwd.as_deref().filter(|c| !c.trim().is_empty()) {
            Some(sub) => self.ops.resolve_in_workspace(sub)?,
            None => root,
        };
        let wait_ms = args
            .wait_ms_before_async
            .unwrap_or(config::COMMAND_FOREGROUND_HANDOFF_SECS * 1000)
            .min(config::COMMAND_MAX_WAIT_MS);
        let result = self
            .ops
            .execute_bash(&args.command, &cwd, wait_ms, clamp_timeout_secs(args.timeout_secs), &self.run_id)
            .await?;
        let text = format_streams(&result.stdout, &result.stderr);
        if let Some(task_id) = result.background_task_id {
            return Ok(format!(
                "Command is still running in the background with task_id '{task_id}'. Use get_command_status to check it and stop_command to end it.\n\n{text}"
            ));
        }
        if result.status == CommandStatus::Completed {
            Ok(text)
        } else if let Some(code) = result.exit_code {
            Err(ToolError::msg(format!("{text}\n\n[EXIT CODE] {code}")))
        } else {
            Err(ToolError::msg(format!("{text}\n\n[{}]", result.status.to_string().to_uppercase())))
        }
    }
}

#[derive(Deserialize, JsonSchema)]
pub struct GetCommandStatusArgs {
    #[schemars(description = "Exact task_id returned by execute_bash for a command that was handed off to the background. Do not invent or alter this identifier.")]
    pub task_id: String,
}

pub struct GetCommandStatus {
    pub(crate) ops: Arc<dyn WorkspaceRuntime>,
}

impl Tool for GetCommandStatus {
    const NAME: &'static str = GET_COMMAND_STATUS;
    type Error = ToolError;
    type Args = GetCommandStatusArgs;
    type Output = String;

    fn description(&self) -> String {
        "Check the current state of a background command task started by execute_bash. Returns task_id, command, status, exit code when available, elapsed time and the latest stdout and stderr (up to 200 lines each). Poll a running task again later; when it completes, inspect its exit code and output before reporting success. Unknown or expired identifiers return an error."
            .to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        cached_schema!(GetCommandStatusArgs)
    }

    fn map_error(&self, error: Self::Error) -> ToolExecutionError {
        tool_failure(error)
    }

    async fn call(&self, _ctx: &mut rig::tool::ToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        let status = self.ops.get_command_tail(&args.task_id, OUTPUT_TAIL_LINES, OUTPUT_RING_BYTES).await?;
        let mut out = format!("task_id: {}\ncommand: {}\nstatus: {}\n", status.task_id, status.command, status.status);
        if let Some(code) = status.exit_code {
            out.push_str(&format!("exit_code: {code}\n"));
        }
        out.push_str(&format!("elapsed: {}s\n\n{}", status.elapsed_secs, format_streams(&status.stdout, &status.stderr)));
        Ok(out)
    }
}

#[derive(Deserialize, JsonSchema)]
pub struct StopCommandArgs {
    #[schemars(description = "Exact task_id returned by execute_bash for a process that is still running. Do not use a guessed identifier or stop unrelated tasks.")]
    pub task_id: String,
}

pub struct StopCommand {
    pub(crate) ops: Arc<dyn WorkspaceRuntime>,
}

impl Tool for StopCommand {
    const NAME: &'static str = STOP_COMMAND;
    type Error = ToolError;
    type Args = StopCommandArgs;
    type Output = String;

    fn description(&self) -> String {
        "Terminate the specified running command task and all of its child processes. Use only the task_id returned by execute_bash for a process you started and no longer need. Returns confirmation on success; completed, unknown, or already stopped tasks cannot be stopped."
            .to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        cached_schema!(StopCommandArgs)
    }

    fn map_error(&self, error: Self::Error) -> ToolExecutionError {
        tool_failure(error)
    }

    async fn call(&self, _ctx: &mut rig::tool::ToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        if self.ops.stop_command(&args.task_id).await? {
            Ok(format!("Stopped task '{}'.", args.task_id))
        } else {
            Err(ToolError::msg(format!("task '{}' is not running or does not exist", args.task_id)))
        }
    }
}
