use std::path::PathBuf;
use std::sync::Arc;

use rig::completion::ToolAnnotations;
use rig::tool::{Tool, ToolContext, ToolExecutionError};
use rig_core::tool::{ExitStatus, Touches};
use rig_tools::process::Launcher;
use rig_tools::workspace::{Root, Workspace};
use rig_tools::{OutputLimit, Shell, ShellArgs};

use crate::traits::RemoteShell;

pub struct WorkspaceShell {
    pub workspace: Arc<dyn Workspace>,
    pub base: Option<PathBuf>,
    pub remote: Option<Arc<dyn RemoteShell>>,
}

impl WorkspaceShell {
    fn local_shell(&self) -> Shell {
        let mut launcher = Launcher::default();
        if let Some(ref dir) = self.base {
            launcher = launcher.in_dir(dir);
        }
        Shell {
            workspace: self.workspace.clone(),
            launcher,
            confine: true,
            ..Shell::default()
        }
    }
}

fn clip_remote_output(text: &str, limit: OutputLimit) -> String {
    let total_lines = text.lines().count();
    if text.len() <= limit.bytes && total_lines <= limit.lines {
        return text.to_string();
    }
    let head_lines = (limit.lines / 2).max(1);
    let head_bytes = limit.bytes / 2;
    let mut head_end = 0usize;
    for (idx, (nl, _)) in text.match_indices('\n').enumerate() {
        let next = nl + 1;
        if idx >= head_lines || next > head_bytes {
            break;
        }
        head_end = next;
    }
    let tail_limit = OutputLimit {
        lines: limit.lines.saturating_sub(head_lines).max(1),
        bytes: limit.bytes.saturating_sub(head_end).max(1),
    };
    let (tail, dropped) = tail_limit.tail(&text[head_end..]);
    if dropped == 0 {
        return text.to_string();
    }
    if head_end == 0 && tail.is_empty() {
        return crate::util::clip_middle(text, limit.bytes);
    }
    let head = &text[..head_end];
    let mut out = String::with_capacity(head.len() + tail.len() + 64);
    out.push_str(head);
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
    out.push_str(&format!("[... {dropped} lines omitted ...]\n"));
    out.push_str(tail);
    out
}

impl Tool for WorkspaceShell {
    const NAME: &'static str = Shell::NAME;
    type Args = ShellArgs;
    type Output = String;
    type Error = ToolExecutionError;

    fn description(&self) -> String {
        self.local_shell().description()
    }

    fn parameters(&self) -> serde_json::Value {
        self.local_shell().parameters()
    }

    fn annotations(&self) -> ToolAnnotations {
        self.local_shell().annotations()
    }

    fn footprint(&self, args: &Self::Args) -> Touches {
        self.local_shell().footprint(args)
    }

    async fn call(&self, context: &mut ToolContext, args: Self::Args) -> Result<String, ToolExecutionError> {
        let Some(ref remote) = self.remote else {
            return self.local_shell().call(context, args).await;
        };
        if args.timeout_secs == Some(0) {
            return Err(ToolExecutionError::invalid_args(
                "timeout_secs must be at least 1; leave it out to wait until the command ends",
            ));
        }
        let dir = match args.cwd.as_deref().filter(|s| !s.trim().is_empty()) {
            Some(sub) => {
                let root = Root {
                    workspace: self.workspace.clone(),
                    base: self.base.clone(),
                    confine: true,
                };
                Some(root.place(sub)?.to_string_lossy().into_owned())
            }
            None => self.base.as_ref().map(|p| p.to_string_lossy().into_owned()),
        };
        let (code, raw_output) = remote
            .run(&args.command, dir.as_deref(), args.timeout_secs)
            .await
            .map_err(|e| ToolExecutionError::other(e.to_string()))?;
        let mut output = clip_remote_output(&raw_output, OutputLimit::default());
        let _ = context.insert_result(ExitStatus::Exited(code));
        if !output.is_empty() && !output.ends_with('\n') {
            output.push('\n');
        }
        output.push_str(&format!("[exit code {code}]"));
        Ok(output)
    }
}
