pub mod connector;
pub mod display;
pub mod shell;
pub mod web_search;

use std::path::PathBuf;
use std::sync::Arc;

use rig_tools::workspace::{Root, Workspace};
use rig_tools::{Delete, Edit, List, Read, Search, Seen, Write};

pub use connector::{Connector, ConnectorAction, ConnectorArgs, ConnectorToolCall};
pub use display::tool_display_info;
pub use shell::WorkspaceShell;
pub use web_search::{WebSearch, WebSearchArgs};

use crate::traits::{LlmProvider, RemoteShell};

pub struct ToolContext {
    pub workspace: Arc<dyn Workspace>,
    pub base: Option<PathBuf>,
    pub remote_shell: Option<Arc<dyn RemoteShell>>,
    pub llm: Arc<dyn LlmProvider>,
    pub platform: Option<String>,
    pub seen: Seen,
}

impl ToolContext {
    pub fn new(
        workspace: Arc<dyn Workspace>,
        base: Option<PathBuf>,
        remote_shell: Option<Arc<dyn RemoteShell>>,
        llm: Arc<dyn LlmProvider>,
        platform: Option<String>,
    ) -> Self {
        Self {
            workspace,
            base,
            remote_shell,
            llm,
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
