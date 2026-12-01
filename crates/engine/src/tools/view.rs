use std::sync::Arc;

use rig::message::{ImageDetail, ToolResultContent};
use rig::tool::{Tool, ToolExecutionError, ToolOutput};
use schemars::JsonSchema;
use serde::Deserialize;

use crate::cached_schema;
use crate::config;
use crate::tools::{tool_failure, ToolError, VIEW_FILE};
use crate::traits::{window_lines_structured, ReadRangeResult, WorkspaceRuntime};

pub fn format_read_range(result: ReadRangeResult) -> String {
    let mut out = result.content;
    let total_desc = result.total_lines.map(|t| format!(" of {t}")).unwrap_or_default();
    if result.line_truncated {
        out.push_str(&format!(
            "\n\n[truncated: line {} exceeded {} characters (showing bounded prefix; lines {}-{}{total_desc}). Call view_file with StartLine/EndLine to inspect other sections.]",
            result.end_line, config::MAX_READ_FILE_CHARS, result.start_line, result.end_line,
        ));
    } else if result.has_more {
        out.push_str(&format!(
            "\n\n[truncated: showing lines {}-{}{total_desc}. Call view_file with StartLine/EndLine to view other sections.]",
            result.start_line, result.end_line
        ));
    }
    out
}

pub fn window_lines(content: &str, start: Option<usize>, end: Option<usize>) -> String {
    format_read_range(window_lines_structured(
        content,
        start,
        end,
        config::MAX_READ_FILE_LINES,
        config::MAX_READ_FILE_CHARS,
    ))
}

#[derive(Deserialize, JsonSchema)]
pub struct ViewFileArgs {
    #[serde(rename = "AbsolutePath")]
    #[schemars(description = "Path to file to view. Must be an absolute path to an accessible file.")]
    pub absolute_path: String,
    #[serde(rename = "StartLine", default)]
    #[schemars(description = "Optional. Startline to view, 1-indexed, inclusive. When specified, this value must be less than or equal to EndLine.")]
    pub start_line: Option<usize>,
    #[serde(rename = "EndLine", default)]
    #[schemars(description = "Optional. Endline to view, 1-indexed, inclusive. When specified, this value must be greater than or equal to StartLine.")]
    pub end_line: Option<usize>,
}

pub struct ViewFile {
    pub(crate) ops: Arc<dyn WorkspaceRuntime>,
    pub(crate) supports_images: bool,
}

impl Tool for ViewFile {
    const NAME: &'static str = VIEW_FILE;
    type Error = ToolError;
    type Args = ViewFileArgs;
    type Output = ToolOutput;

    fn description(&self) -> String {
        let image_note = if self.supports_images {
            "Raster images (png, jpg, webp) are returned natively as images."
        } else {
            "Raster images return file metadata only."
        };
        format!(
            "View the contents of an accessible file. Returns text for source, config, markdown, JSON, SVG, and text files. The lines of the file are 1-indexed. Omit StartLine and EndLine to view the file from the top, or specify them to view a precise inclusive range. Output is capped at {} lines and {} characters; a truncation notice states the range shown and the total line count. {image_note} Binary files cannot be viewed as text.",
            config::MAX_READ_FILE_LINES,
            config::MAX_READ_FILE_CHARS
        )
    }

    fn parameters(&self) -> serde_json::Value {
        cached_schema!(ViewFileArgs)
    }

    fn map_error(&self, error: Self::Error) -> ToolExecutionError {
        tool_failure(error)
    }

    async fn call(&self, _ctx: &mut rig::tool::ToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        if let (Some(s), Some(e)) = (args.start_line, args.end_line)
            && s > e
        {
            return Err(ToolError::msg(format!("StartLine ({s}) must be less than or equal to EndLine ({e})")));
        }
        let resolved = self.ops.resolve_in_workspace(&args.absolute_path)?;
        let rel = self.ops.display_relative(&resolved);
        let ext = crate::util::lowercase_extension_str(&resolved);
        if crate::media::is_raster_extension(&ext) {
            let bytes = self
                .ops
                .read_bytes(&resolved, Some(config::FILE_SIZE_LIMIT))
                .await
                .map_err(|e| ToolError::msg(format!("cannot read {rel}: {e}")))?;
            let summary = format!("[Image file: {rel} ({ext}), size: {} bytes]", bytes.len());
            if self.supports_images
                && let Ok((b64, media)) = crate::media::encode_native_image_for_tool(&bytes, &ext)
            {
                return ToolOutput::content(vec![
                    ToolResultContent::text(summary),
                    ToolResultContent::image_base64(b64, Some(media), Some(ImageDetail::Auto)),
                ])
                .map_err(|e| ToolError::msg(e.to_string()));
            }
            return Ok(ToolOutput::text(summary));
        }
        let range = self
            .ops
            .read_range(&resolved, args.start_line, args.end_line, config::MAX_READ_FILE_LINES, config::MAX_READ_FILE_CHARS)
            .await
            .map_err(|e| ToolError::msg(format!("cannot read {rel}: {e}")))?;
        Ok(ToolOutput::text(format_read_range(range)))
    }
}
