use std::sync::Arc;

use rig::tool::{Tool, ToolExecutionError};
use schemars::JsonSchema;
use serde::Deserialize;

use crate::cached_schema;
use crate::config;
use crate::error::AppError;
use crate::events::{ChatEvent, EventSink};
use crate::tools::{file_uri_str, tool_failure, ToolError, WRITE_TO_FILE};
use crate::traits::WorkspaceRuntime;

#[derive(Deserialize, JsonSchema)]
pub struct WriteToFileArgs {
    #[serde(rename = "TargetFile")]
    #[schemars(description = "The target file to create and write code to. Must be an absolute path to an accessible location.")]
    pub target_file: String,
    #[serde(rename = "CodeContent")]
    #[schemars(description = "The code contents to write to the file.")]
    pub code_content: String,
    #[serde(rename = "Overwrite", default)]
    #[schemars(description = "Set this to true to overwrite an existing file. WARNING: This will replace the entire file contents. Only use when you explicitly intend to overwrite. Otherwise, use a code edit tool to modify existing files.")]
    pub overwrite: Option<bool>,
    #[serde(rename = "Append", default)]
    #[schemars(description = "Set this to true to append CodeContent to the end of TargetFile (creating the file if it does not exist). Cannot be combined with Overwrite=true.")]
    pub append: Option<bool>,
}

pub struct WriteToFile {
    pub(crate) ops: Arc<dyn WorkspaceRuntime>,
    pub(crate) event_sink: Arc<dyn EventSink>,
}

impl Tool for WriteToFile {
    const NAME: &'static str = WRITE_TO_FILE;
    type Error = ToolError;
    type Args = WriteToFileArgs;
    type Output = String;

    fn description(&self) -> String {
        "Use this tool to create new files. The file and any parent directories will be created for you if they do not already exist. By default this tool will error if TargetFile already exists. To overwrite an existing file, set Overwrite to true. To append to an existing file (or create it if it does not exist), set Append to true. Content is limited to 10 MiB. For localized changes to an existing file use replace_file_content instead."
            .to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        cached_schema!(WriteToFileArgs)
    }

    fn map_error(&self, error: Self::Error) -> ToolExecutionError {
        tool_failure(error)
    }

    async fn call(&self, _ctx: &mut rig::tool::ToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        if args.code_content.len() as u64 > config::FILE_SIZE_LIMIT {
            return Err(ToolError::msg(format!(
                "content too large ({} bytes) for {}",
                args.code_content.len(),
                args.target_file
            )));
        }
        let overwrite = args.overwrite.unwrap_or(false);
        let append = args.append.unwrap_or(false);
        if overwrite && append {
            return Err(ToolError::msg("Append cannot be combined with Overwrite=true."));
        }
        let path = self.ops.resolve_in_workspace(&args.target_file)?;
        let uri = file_uri_str(&path);
        let message = if append {
            if self.ops.append_file(&path, args.code_content.as_bytes(), config::FILE_SIZE_LIMIT).await? {
                format!("Appended to file {uri}")
            } else {
                format!("Created file {uri}")
            }
        } else if overwrite {
            self.ops.write_bytes(&path, args.code_content.as_bytes()).await?;
            format!("Created file {uri}")
        } else {
            self.ops.create_file_if_absent(&path, args.code_content.as_bytes()).await.map_err(|e| match e {
                AppError::Conflict(_) => ToolError::msg(format!("Agent cannot write to {uri} which already exists.")),
                other => ToolError::from(other),
            })?;
            format!("Created file {uri}")
        };
        self.event_sink.send(ChatEvent::FileWritten { path: self.ops.display_relative(&path) });
        Ok(message)
    }
}
