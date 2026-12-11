pub mod connector;
pub mod diff;
pub mod display;
pub mod shell;
pub mod web_search;

use std::path::PathBuf;
use std::sync::Arc;

use rig_tools::workspace::{Root, Workspace};
use rig_tools::{List, Read, Search, Seen};

pub use connector::{Connector, ConnectorAction, ConnectorArgs, ConnectorToolCall};
pub use diff::{DiffRecorder, TrackedDelete, TrackedEdit, TrackedWrite, DIFF_BLOB_MIME};
pub use display::tool_display_info;
pub use shell::WorkspaceShell;
pub use web_search::{WebSearch, WebSearchArgs};

use crate::traits::{BlobWriter, LlmProvider, RemoteShell};

pub struct ToolContext {
    pub workspace: Arc<dyn Workspace>,
    pub base: Option<PathBuf>,
    pub remote_shell: Option<Arc<dyn RemoteShell>>,
    pub llm: Arc<dyn LlmProvider>,
    pub blobs: Arc<dyn BlobWriter>,
    pub diff_recorder: Arc<DiffRecorder>,
    pub platform: Option<String>,
    pub seen: Seen,
}

impl ToolContext {
    pub fn new(
        workspace: Arc<dyn Workspace>,
        base: Option<PathBuf>,
        remote_shell: Option<Arc<dyn RemoteShell>>,
        llm: Arc<dyn LlmProvider>,
        blobs: Arc<dyn BlobWriter>,
        diff_recorder: Arc<DiffRecorder>,
        platform: Option<String>,
    ) -> Self {
        Self {
            workspace,
            base,
            remote_shell,
            llm,
            blobs,
            diff_recorder,
            platform,
            seen: Seen::default(),
        }
    }

    fn root(&self) -> Root {
        Root {
            workspace: self.workspace.clone(),
            base: self.base.clone(),
            confine: true,
        }
    }

    pub fn read(&self) -> Read {
        Read { root: self.root(), seen: self.seen.clone() }
    }
    pub fn write(&self) -> TrackedWrite {
        TrackedWrite {
            workspace: self.workspace.clone(),
            base: self.base.clone(),
            seen: self.seen.clone(),
            blobs: self.blobs.clone(),
            recorder: self.diff_recorder.clone(),
        }
    }
    pub fn edit(&self) -> TrackedEdit {
        TrackedEdit {
            workspace: self.workspace.clone(),
            base: self.base.clone(),
            seen: self.seen.clone(),
            blobs: self.blobs.clone(),
            recorder: self.diff_recorder.clone(),
        }
    }
    pub fn delete(&self) -> TrackedDelete {
        TrackedDelete {
            workspace: self.workspace.clone(),
            base: self.base.clone(),
            blobs: self.blobs.clone(),
            recorder: self.diff_recorder.clone(),
        }
    }
    pub fn list(&self) -> List {
        List { root: self.root() }
    }
    pub fn search(&self) -> Search {
        Search { root: self.root() }
    }
    pub fn shell(&self) -> WorkspaceShell {
        WorkspaceShell {
            workspace: self.workspace.clone(),
            base: self.base.clone(),
            remote: self.remote_shell.clone(),
        }
    }
    pub fn web_search(&self) -> WebSearch {
        WebSearch {
            llm: self.llm.clone(),
        }
    }
    pub fn connector(&self) -> Connector {
        Connector {
            llm: self.llm.clone(),
            platform: self.platform.clone(),
        }
    }
}
