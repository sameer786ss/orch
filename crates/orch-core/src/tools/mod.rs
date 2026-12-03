pub mod display;
pub mod shell;

use std::path::PathBuf;
use std::sync::Arc;

use rig_tools::workspace::{Root, Workspace};
use rig_tools::{Delete, Edit, List, Read, Search, Seen, Write};

pub use display::tool_display_info;
pub use shell::WorkspaceShell;

use crate::traits::RemoteShell;

pub struct ToolContext {
    pub workspace: Arc<dyn Workspace>,
    pub base: Option<PathBuf>,
    pub remote_shell: Option<Arc<dyn RemoteShell>>,
    pub seen: Seen,
}

impl ToolContext {
    pub fn new(
        workspace: Arc<dyn Workspace>,
        base: Option<PathBuf>,
        remote_shell: Option<Arc<dyn RemoteShell>>,
    ) -> Self {
        Self {
            workspace,
            base,
            remote_shell,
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
    pub fn write(&self) -> Write {
        Write { root: self.root(), seen: self.seen.clone() }
    }
    pub fn edit(&self) -> Edit {
        Edit { root: self.root(), seen: self.seen.clone() }
    }
    pub fn delete(&self) -> Delete {
        Delete { root: self.root() }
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
}
