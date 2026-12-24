pub mod e2b;
pub mod local;
pub mod shared;
pub mod types;
pub mod watcher;

use orch_protocol::{FileContentResponseDto, OrchResult};

pub use e2b::{
    ActiveWorkspaceCheck, CloudE2bConfig, CloudE2bManager, E2B_WORKSPACE_ROOT, E2bExecDriver,
    E2bPtySession, E2bSandboxHandle, SANDBOX_USER,
};
pub use local::{LocalExecDriver, LocalExecRegistry, init_local_git_repo};
pub use shared::validate_git_repo_url;
pub use types::*;
pub use watcher::{WatcherGuard, WorkspaceWatcherHub};

/// Static enum dispatch across local OS execution (desktop) and E2B sandboxes (cloud).
#[derive(Debug, Clone)]
pub enum ExecBackend {
    Local(LocalExecDriver),
    E2b(E2bExecDriver),
}

impl ExecBackend {
    #[must_use]
    pub fn cwd(&self) -> String {
        match self {
            Self::Local(d) => d.cwd.to_string_lossy().into_owned(),
            Self::E2b(_) => E2B_WORKSPACE_ROOT.to_string(),
        }
    }

    #[must_use]
    pub fn workspace_uri(&self) -> &str {
        match self {
            Self::Local(d) => &d.workspace_uri,
            Self::E2b(d) => &d.workspace_uri,
        }
    }

    pub async fn view_file(
        &self,
        file_path: &str,
        start_line: Option<usize>,
        end_line: Option<usize>,
        allow_vision: bool,
    ) -> OrchResult<ViewFileResult> {
        match self {
            Self::Local(d) => d.view_file(file_path, start_line, end_line, allow_vision).await,
            Self::E2b(d) => d.view_file(file_path, start_line, end_line, allow_vision).await,
        }
    }

    pub async fn write_file(&self, file_path: &str, content: &str) -> OrchResult<WriteFileResult> {
        match self {
            Self::Local(d) => d.write_file(file_path, content).await,
            Self::E2b(d) => d.write_file(file_path, content).await,
        }
    }

    pub async fn replace_file_content(
        &self,
        file_path: &str,
        target: &str,
        replacement: &str,
    ) -> OrchResult<String> {
        match self {
            Self::Local(d) => d.replace_file_content(file_path, target, replacement).await,
            Self::E2b(d) => d.replace_file_content(file_path, target, replacement).await,
        }
    }

    pub async fn multi_replace_file_content(
        &self,
        file_path: &str,
        edits: &[FileEditSpec],
    ) -> OrchResult<String> {
        match self {
            Self::Local(d) => d.multi_replace_file_content(file_path, edits).await,
            Self::E2b(d) => d.multi_replace_file_content(file_path, edits).await,
        }
    }

    pub async fn list_dir(&self, dir: Option<&str>, depth: Option<usize>) -> OrchResult<ListDirResult> {
        match self {
            Self::Local(d) => d.list_dir(dir, depth).await,
            Self::E2b(d) => d.list_dir(dir, depth).await,
        }
    }

    pub async fn search(
        &self,
        query: &str,
        sub_path: Option<&str>,
        is_regex: bool,
        glob: Option<&str>,
    ) -> OrchResult<SearchFilesResult> {
        match self {
            Self::Local(d) => d.search(query, sub_path, is_regex, glob).await,
            Self::E2b(d) => d.search(query, sub_path, is_regex, glob).await,
        }
    }

    pub async fn run_command(
        &self,
        command: &str,
        cwd_rel: Option<&str>,
        wait_ms: Option<u64>,
    ) -> OrchResult<RunCommandResult> {
        match self {
            Self::Local(d) => d.run_command(command, cwd_rel, wait_ms).await,
            Self::E2b(d) => d.run_command(command, cwd_rel, wait_ms).await,
        }
    }

    pub async fn get_command_status(
        &self,
        command_id: &str,
        wait_secs: u64,
    ) -> OrchResult<CommandStatusResult> {
        match self {
            Self::Local(d) => d.get_command_status(command_id, wait_secs).await,
            Self::E2b(d) => d.get_command_status(command_id, wait_secs).await,
        }
    }

    pub async fn send_command_input(
        &self,
        command_id: &str,
        input: &str,
        eof: bool,
    ) -> OrchResult<()> {
        match self {
            Self::Local(d) => d.send_command_input(command_id, input, eof).await,
            Self::E2b(d) => d.send_command_input(command_id, input, eof).await,
        }
    }

    pub async fn kill_command(&self, command_id: &str) -> OrchResult<()> {
        match self {
            Self::Local(d) => d.kill_command(command_id).await,
            Self::E2b(d) => d.kill_command(command_id).await,
        }
    }

    pub async fn list_files(&self, dir: Option<&str>) -> OrchResult<ListDirResult> {
        match self {
            Self::Local(d) => d.list_files(dir).await,
            Self::E2b(d) => d.list_files(dir).await,
        }
    }

    pub async fn read_file_bytes(&self, file_path: &str) -> OrchResult<ReadFileBytesResult> {
        match self {
            Self::Local(d) => d.read_file_bytes(file_path).await,
            Self::E2b(d) => d.read_file_bytes(file_path).await,
        }
    }

    pub async fn read_file_content(&self, file_path: &str) -> OrchResult<FileContentResponseDto> {
        match self {
            Self::Local(d) => d.read_file_content(file_path).await,
            Self::E2b(d) => d.read_file_content(file_path).await,
        }
    }

    pub async fn search_files(&self, query: &str) -> OrchResult<SearchFilesResult> {
        match self {
            Self::Local(d) => d.search_files(query).await,
            Self::E2b(d) => d.search_files(query).await,
        }
    }
}
