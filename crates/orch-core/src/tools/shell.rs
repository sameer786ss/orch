use std::path::PathBuf;
use std::sync::Arc;

use rig::completion::ToolAnnotations;
use rig::tool::{Tool, ToolContext, ToolExecutionError};
use rig_core::tool::ExitStatus;
use rig_tools::process::Launcher;
use rig_tools::workspace::{Root, Workspace};
use rig_tools::{Shell, ShellArgs};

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
        let (code, mut output) = remote
            .run(&args.command, dir.as_deref(), args.timeout_secs)
            .await
            .map_err(|e| ToolExecutionError::other(e.to_string()))?;
        let _ = context.insert_result(ExitStatus::Exited(code));
        if !output.is_empty() && !output.ends_with('\n') {
            output.push('\n');
        }
        output.push_str(&format!("[exit code {code}]"));
        Ok(output)
    }
}
