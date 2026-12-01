use std::sync::Arc;

use rig::tool::{Tool, ToolExecutionError};
use schemars::JsonSchema;
use serde::Deserialize;

use crate::cached_schema;
use crate::error::AppError;
use crate::tools::{tool_failure, ToolError, SEARCH_WORKSPACE};
use crate::traits::WorkspaceRuntime;

#[derive(Deserialize, JsonSchema)]
pub struct SearchWorkspaceArgs {
    #[schemars(description = "Required Rust-compatible regular expression searched case-insensitively across workspace text files. Use literal terms for simple searches and escape regex punctuation when searching it literally. Invalid expressions return an error.")]
    pub query: String,
    #[serde(default)]
    #[schemars(description = "Optional workspace-relative or absolute path to an accessible directory or file to narrow the search. Omit to search from the active workspace root. Ignored directories such as node_modules, target, dist and .git are skipped.")]
    pub path: Option<String>,
    #[serde(default)]
    #[schemars(description = "Maximum matching lines to return. Defaults to 50 and is clamped to 1–200. If output says results were limited, narrow query or path and search again.")]
    pub max_results: Option<usize>,
}

pub struct SearchWorkspace {
    pub(crate) ops: Arc<dyn WorkspaceRuntime>,
}

impl Tool for SearchWorkspace {
    const NAME: &'static str = SEARCH_WORKSPACE;
    type Error = ToolError;
    type Args = SearchWorkspaceArgs;
    type Output = String;

    fn description(&self) -> String {
        "Search accessible text files with a case-insensitive regular expression. Results show file path, line number and matching text. Binary files are skipped, long lines are shortened, and output is capped. Use path to narrow scope and max_results to control result volume; a limit notice means more matches may exist. Search results are evidence for locating files, not a substitute for reading the relevant code before editing."
            .to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        cached_schema!(SearchWorkspaceArgs)
    }

    fn map_error(&self, error: Self::Error) -> ToolExecutionError {
        tool_failure(error)
    }

    async fn call(&self, _ctx: &mut rig::tool::ToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        let max_hits = args.max_results.unwrap_or(50).clamp(1, 200);
        let search_path = match args.path.as_deref() {
            Some(p) => self.ops.resolve_in_workspace(p)?,
            None => self.ops.root().ok_or(AppError::NoWorkspace)?,
        };
        Ok(self.ops.search_workspace(&search_path, &args.query, max_hits).await?)
    }
}
