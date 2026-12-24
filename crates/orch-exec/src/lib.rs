pub mod e2b;
pub mod local;
pub mod shared;
pub mod types;
pub mod watcher;

use std::sync::Arc;

use orch_protocol::{FileContentResponseDto, OrchResult};

pub use e2b::{
    CloudE2bConfig, CloudE2bManager, E2B_WORKSPACE_ROOT, E2bExecDriver, E2bPtySession, E2bSandboxHandle,
    SandboxPin,
};
pub use local::{LocalExecDriver, LocalExecRegistry, init_local_git_repo, local_shell_description, user_shell};
pub use shared::{format_dir_listing, validate_git_repo_url};
pub use types::*;
pub use watcher::{FilesChangedEmitFn, WatcherGuard, WorkspaceWatcherHub};

/// Invoked with the workspace-relative path of every file a tool writes.
pub type FileWrittenCallback = Arc<dyn Fn(&str) + Send + Sync>;

/// Workspace tool backend: the local OS (desktop) or an E2B sandbox (cloud).
#[derive(Debug, Clone)]
pub enum ExecBackend {
    Local(LocalExecDriver),
    E2b(E2bExecDriver),
}

macro_rules! dispatch {
    ($self:ident, $driver:ident => $call:expr) => {
        match $self {
            Self::Local($driver) => $call.await,
            Self::E2b($driver) => $call.await,
        }
    };
}

impl ExecBackend {
    /// Absolute workspace root as the model should see it.
    #[must_use]
    pub fn cwd(&self) -> String {
        match self {
            Self::Local(d) => d.cwd().to_string_lossy().into_owned(),
            Self::E2b(_) => E2B_WORKSPACE_ROOT.to_string(),
        }
    }

    /// Operating system and shell that `run_command` uses, for the system prompt.
    #[must_use]
    pub fn environment_description(&self) -> String {
        match self {
            Self::Local(_) => local_shell_description(),
            Self::E2b(_) => "Linux sandbox (E2B), commands run via `bash -lc`".to_string(),
        }
    }

    pub async fn view_file(
        &self,
        file_path: &str,
        start_line: Option<usize>,
        end_line: Option<usize>,
        allow_vision: bool,
    ) -> OrchResult<ViewFileResult> {
        dispatch!(self, d => d.view_file(file_path, start_line, end_line, allow_vision))
    }

    pub async fn write_file(&self, file_path: &str, content: &str) -> OrchResult<WriteFileResult> {
        dispatch!(self, d => d.write_file(file_path, content))
    }

    pub async fn replace_file_content(
        &self,
        file_path: &str,
        target: &str,
        replacement: &str,
    ) -> OrchResult<String> {
        dispatch!(self, d => d.replace_file_content(file_path, target, replacement))
    }

    pub async fn multi_replace_file_content(
        &self,
        file_path: &str,
        edits: &[FileEditSpec],
    ) -> OrchResult<String> {
        dispatch!(self, d => d.multi_replace_file_content(file_path, edits))
    }

    pub async fn list_dir(
        &self,
        dir: Option<&str>,
        depth: usize,
        max_entries: usize,
    ) -> OrchResult<ListDirResult> {
        dispatch!(self, d => d.list_dir(dir, depth, max_entries))
    }

    pub async fn search(
        &self,
        query: &str,
        sub_path: Option<&str>,
        is_regex: bool,
        glob: Option<&str>,
    ) -> OrchResult<SearchFilesResult> {
        dispatch!(self, d => d.search(query, sub_path, is_regex, glob))
    }

    pub async fn run_command(&self, command: &str, cwd_rel: Option<&str>) -> OrchResult<RunCommandResult> {
        dispatch!(self, d => d.run_command(command, cwd_rel))
    }

    pub async fn get_command_status(
        &self,
        command_id: &str,
        wait_secs: u64,
    ) -> OrchResult<CommandStatusResult> {
        dispatch!(self, d => d.get_command_status(command_id, wait_secs))
    }

    pub async fn send_command_input(&self, command_id: &str, input: &str, eof: bool) -> OrchResult<()> {
        dispatch!(self, d => d.send_command_input(command_id, input, eof))
    }

    pub async fn kill_command(&self, command_id: &str) -> OrchResult<()> {
        dispatch!(self, d => d.kill_command(command_id))
    }

    pub async fn read_file_bytes(&self, file_path: &str) -> OrchResult<ReadFileBytesResult> {
        dispatch!(self, d => d.read_file_bytes(file_path))
    }

    pub async fn read_file_content(&self, file_path: &str) -> OrchResult<FileContentResponseDto> {
        dispatch!(self, d => d.read_file_content(file_path))
    }

    pub async fn search_files(&self, query: &str) -> OrchResult<SearchFilesResult> {
        dispatch!(self, d => d.search_files(query))
    }
}
