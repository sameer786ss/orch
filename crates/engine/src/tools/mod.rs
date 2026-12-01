pub mod bash;
pub mod display;
pub mod list_dir;
pub mod replace;
pub mod search;
pub mod skill;
pub mod view;
pub mod web_search;
pub mod write;

use std::sync::Arc;

use rig::tool::ToolExecutionError;

pub use bash::{ExecuteBash, ExecuteBashArgs, GetCommandStatus, GetCommandStatusArgs, StopCommand, StopCommandArgs};
pub use display::tool_display_info;
pub use list_dir::{ListDir, ListDirArgs};
pub use replace::{ReplaceFileContent, ReplaceFileContentArgs};
pub use search::{SearchWorkspace, SearchWorkspaceArgs};
pub use skill::{ReadSkill, ReadSkillArgs};
pub use view::{format_read_range, window_lines, ViewFile, ViewFileArgs};
pub use web_search::{Search, SearchArgs};
pub use write::{WriteToFile, WriteToFileArgs};

use crate::config;
use crate::error::AppError;
use crate::events::EventSink;
use crate::traits::{WebSearchBackend, WorkspaceRuntime};

pub const VIEW_FILE: &str = "view_file";
pub const WRITE_TO_FILE: &str = "write_to_file";
pub const REPLACE_FILE_CONTENT: &str = "replace_file_content";
pub const LIST_DIR: &str = "list_dir";
pub const SEARCH_WORKSPACE: &str = "search_workspace";
pub const EXECUTE_BASH: &str = "execute_bash";
pub const GET_COMMAND_STATUS: &str = "get_command_status";
pub const STOP_COMMAND: &str = "stop_command";
pub const READ_SKILL: &str = "read_skill";
pub const SEARCH: &str = "search";

#[macro_export]
macro_rules! cached_schema {
    ($type:ty) => {{
        static SCHEMA: std::sync::LazyLock<serde_json::Value> = std::sync::LazyLock::new(|| {
            serde_json::to_value(schemars::schema_for!($type)).unwrap_or_default()
        });
        SCHEMA.clone()
    }};
}

#[derive(Debug, thiserror::Error)]
pub enum ToolError {
    #[error("{0}")]
    Msg(String),
}

impl ToolError {
    pub fn msg(s: impl Into<String>) -> Self {
        Self::Msg(s.into())
    }
}

impl From<AppError> for ToolError {
    fn from(e: AppError) -> Self {
        Self::Msg(e.to_string())
    }
}

pub fn tool_failure(error: ToolError) -> ToolExecutionError {
    ToolExecutionError::other(error.to_string())
}

pub fn file_uri_str(path: &str) -> String {
    let text = path.replace('\\', "/");
    if text.starts_with('/') { format!("file://{text}") } else { format!("file:///{text}") }
}

pub fn clamp_timeout_secs(requested: Option<u64>) -> u64 {
    requested
        .unwrap_or(config::TOOL_EXECUTION_TIMEOUT_SECS)
        .clamp(1, config::TOOL_EXECUTION_TIMEOUT_SECS)
}

pub struct ToolContext {
    pub ops: Arc<dyn WorkspaceRuntime>,
    pub web_search: Arc<dyn WebSearchBackend>,
    pub event_sink: Arc<dyn EventSink>,
    pub run_id: String,
    pub supports_images: bool,
}

impl ToolContext {
    pub fn list_dir(&self) -> ListDir {
        ListDir { ops: self.ops.clone() }
    }
    pub fn view_file(&self) -> ViewFile {
        ViewFile { ops: self.ops.clone(), supports_images: self.supports_images }
    }
    pub fn read_skill(&self) -> ReadSkill {
        ReadSkill
    }
    pub fn write_to_file(&self) -> WriteToFile {
        WriteToFile { ops: self.ops.clone(), event_sink: self.event_sink.clone() }
    }
    pub fn replace_file_content(&self) -> ReplaceFileContent {
        ReplaceFileContent { ops: self.ops.clone(), event_sink: self.event_sink.clone() }
    }
    pub fn search_workspace(&self) -> SearchWorkspace {
        SearchWorkspace { ops: self.ops.clone() }
    }
    pub fn search(&self) -> Search {
        Search { backend: self.web_search.clone() }
    }
    pub fn execute_bash(&self) -> ExecuteBash {
        ExecuteBash { ops: self.ops.clone(), run_id: self.run_id.clone() }
    }
    pub fn get_command_status(&self) -> GetCommandStatus {
        GetCommandStatus { ops: self.ops.clone() }
    }
    pub fn stop_command(&self) -> StopCommand {
        StopCommand { ops: self.ops.clone() }
    }
}
