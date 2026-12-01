use std::sync::Arc;

use rig::tool::{Tool, ToolExecutionError};
use schemars::JsonSchema;
use serde::Deserialize;

use crate::cached_schema;
use crate::tools::{tool_failure, ToolError, LIST_DIR};
use crate::traits::WorkspaceRuntime;

#[derive(Deserialize, JsonSchema)]
pub struct ListDirArgs {
    #[serde(rename = "DirectoryPath")]
    #[schemars(description = "Path to list contents of. Must be an absolute path to an accessible directory.")]
    pub directory_path: String,
}

pub struct ListDir {
    pub(crate) ops: Arc<dyn WorkspaceRuntime>,
}

impl Tool for ListDir {
    const NAME: &'static str = LIST_DIR;
    type Error = ToolError;
    type Args = ListDirArgs;
    type Output = String;

    fn description(&self) -> String {
        "List the contents of an accessible directory, i.e. all files and subdirectories that are children of the directory. Directory path must be an absolute path to a directory that exists. Output is one child per line; directories end with a slash. Common dependency and build directories are omitted. Use this to orient in an unfamiliar project, then view the relevant file before editing."
            .to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        cached_schema!(ListDirArgs)
    }

    fn map_error(&self, error: Self::Error) -> ToolExecutionError {
        tool_failure(error)
    }

    async fn call(&self, _ctx: &mut rig::tool::ToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        let resolved = self.ops.resolve_in_workspace(&args.directory_path)?;
        Ok(self.ops.list_dir(&resolved).await?.join("\n"))
    }
}
