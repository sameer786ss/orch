use std::borrow::Cow;
use std::sync::Arc;

use rig::tool::{Tool, ToolExecutionError};
use schemars::JsonSchema;
use serde::Deserialize;
use similar::TextDiff;

use crate::cached_schema;
use crate::config;
use crate::events::{ChatEvent, EventSink};
use crate::tools::{file_uri_str, tool_failure, ToolError, REPLACE_FILE_CONTENT};
use crate::traits::WorkspaceRuntime;

const MAX_DIFF_HINT_BYTES: usize = 64 * 1024;
const MAX_DIFF_HINT_LINES: usize = 1_500;
const EDIT_FAILED_PREFIX: &str =
    "Could not successfully apply any edits. Please review the file and try smaller edits that you are more confident about.";

#[derive(Deserialize, JsonSchema)]
pub struct ReplaceFileContentArgs {
    #[serde(rename = "TargetFile")]
    #[schemars(description = "The target file to modify. Must be an absolute path to an accessible file. Always specify the target file as the very first argument.")]
    pub target_file: String,
    #[serde(rename = "AllowMultiple", default)]
    #[schemars(description = "If true, multiple occurrences of 'TargetContent' within the line range will be replaced by 'ReplacementContent'. Otherwise if multiple occurrences are found, an error will be returned.")]
    pub allow_multiple: Option<bool>,
    #[serde(rename = "TargetContent")]
    #[schemars(description = "The exact string to be replaced. This must be the exact character-sequence to be replaced, including whitespace. Be very careful to include any leading whitespace otherwise this will not work at all. This must be a unique substring within the line range, or else it will error.")]
    pub target_content: String,
    #[serde(rename = "ReplacementContent")]
    #[schemars(description = "The content to replace the target content with.")]
    pub replacement_content: String,
    #[serde(rename = "StartLine", default)]
    #[schemars(description = "The starting line number of the chunk (1-indexed). Should be at or before the first line containing the target content. The target content is searched for within the [StartLine, EndLine] range.")]
    pub start_line: Option<usize>,
    #[serde(rename = "EndLine", default)]
    #[schemars(description = "The ending line number of the chunk (1-indexed). Should be at or after the last line containing the target content. Must satisfy StartLine <= EndLine <= number of lines in the file. The target content is searched for within the [StartLine, EndLine] range.")]
    pub end_line: Option<usize>,
}

pub struct ReplaceFileContent {
    pub(crate) ops: Arc<dyn WorkspaceRuntime>,
    pub(crate) event_sink: Arc<dyn EventSink>,
}

fn find_diff_hint(section: &str, section_start_line: usize, target: &str) -> Option<String> {
    if section.len() > MAX_DIFF_HINT_BYTES
        || target.len() > MAX_DIFF_HINT_BYTES
        || section.lines().count() > MAX_DIFF_HINT_LINES
    {
        return None;
    }
    let diff = TextDiff::from_lines(section, target);
    let best_old = diff
        .ops()
        .iter()
        .filter_map(|op| match *op {
            similar::DiffOp::Equal { old_index, len, .. } => Some((old_index, len)),
            _ => None,
        })
        .max_by_key(|&(_, len)| len)
        .map(|(idx, _)| idx)?;
    let content_lines: Vec<&str> = section.lines().collect();
    let start = best_old.saturating_sub(2);
    let end = (best_old + target.lines().count().max(1) + 2).min(content_lines.len());
    if start >= end {
        return None;
    }
    let actual_chunk = content_lines[start..end].join("\n");
    let unified = TextDiff::from_lines(&actual_chunk, target)
        .unified_diff()
        .context_radius(2)
        .header("file", "replacement")
        .to_string();
    (!unified.trim().is_empty()).then(|| {
        format!("Closest matching section in file (around line {}):\n{unified}", section_start_line + start)
    })
}

fn normalize_eol(text: &str, crlf: bool) -> String {
    let unix = text.replace("\r\n", "\n");
    if crlf { unix.replace('\n', "\r\n") } else { unix }
}

impl Tool for ReplaceFileContent {
    const NAME: &'static str = REPLACE_FILE_CONTENT;
    type Error = ToolError;
    type Args = ReplaceFileContentArgs;
    type Output = String;

    fn description(&self) -> String {
        "Use this tool to edit an existing file. Use it ONLY for a SINGLE CONTIGUOUS block of edits to the same file. To edit multiple, non-adjacent places in the same file, make multiple calls to this tool one after another. Specify StartLine and EndLine for a range of lines that contains precisely the instances of TargetContent you wish to edit; to edit a single instance, the range must contain that instance and no other. TargetContent must EXACTLY MATCH the text in the existing file, including whitespace; CRLF/LF line endings are normalized for matching. ReplacementContent must be a complete drop-in replacement of TargetContent. If TargetContent is not found, or is found more than once without AllowMultiple, nothing is written. Do not replace the entire file content with this tool."
            .to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        cached_schema!(ReplaceFileContentArgs)
    }

    fn map_error(&self, error: Self::Error) -> ToolExecutionError {
        tool_failure(error)
    }

    async fn call(&self, _ctx: &mut rig::tool::ToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        if args.target_content.is_empty() {
            return Err(ToolError::msg(format!("{EDIT_FAILED_PREFIX}: chunk 0: target content is empty")));
        }
        if let (Some(s), Some(e)) = (args.start_line, args.end_line)
            && s > e
        {
            return Err(ToolError::msg(format!(
                "{EDIT_FAILED_PREFIX}: StartLine ({s}) must be less than or equal to EndLine ({e})"
            )));
        }
        let path = self.ops.resolve_in_workspace(&args.target_file)?;
        let uri = file_uri_str(&path);
        let raw_bytes = self
            .ops
            .read_bytes(&path, Some(config::FILE_SIZE_LIMIT))
            .await
            .map_err(|e| ToolError::msg(format!("cannot read {uri} as UTF-8 text: {e}")))?;
        let content = String::from_utf8(raw_bytes)
            .map_err(|e| ToolError::msg(format!("cannot read {uri} as UTF-8 text: {e}")))?;

        let mut line_starts = vec![0usize];
        for (idx, b) in content.bytes().enumerate() {
            if b == b'\n' && idx + 1 < content.len() {
                line_starts.push(idx + 1);
            }
        }
        let total_lines = if content.is_empty() { 0 } else { line_starts.len() };
        let start_line = args.start_line.unwrap_or(1).max(1);
        let end_line = args.end_line.unwrap_or(total_lines).max(start_line).min(total_lines.max(1));
        if total_lines == 0 || start_line > total_lines {
            return Err(ToolError::msg(format!("{EDIT_FAILED_PREFIX}: chunk 0: target content not found in file")));
        }
        let range_start = line_starts[start_line - 1];
        let range_end = if end_line < total_lines { line_starts[end_line] } else { content.len() };
        let range_text = &content[range_start..range_end];

        let exact_found = range_text.matches(args.target_content.as_str()).count();
        let (target, replacement, found) = if exact_found > 0 {
            (Cow::Borrowed(args.target_content.as_str()), Cow::Borrowed(args.replacement_content.as_str()), exact_found)
        } else {
            let crlf = content.contains("\r\n");
            let norm_target = normalize_eol(&args.target_content, crlf);
            let norm_found = range_text.matches(norm_target.as_str()).count();
            if norm_found > 0 {
                (Cow::Owned(norm_target), Cow::Owned(normalize_eol(&args.replacement_content, crlf)), norm_found)
            } else {
                let mut msg = format!("{EDIT_FAILED_PREFIX}: chunk 0: target content not found in lines {start_line}-{end_line}");
                if let Some(hint) = find_diff_hint(range_text, start_line, &args.target_content) {
                    msg.push_str("\n\n");
                    msg.push_str(&hint);
                }
                return Err(ToolError::msg(msg));
            }
        };

        let allow_multiple = args.allow_multiple.unwrap_or(false);
        if found > 1 && !allow_multiple {
            return Err(ToolError::msg(format!(
                "{EDIT_FAILED_PREFIX}: chunk 0: target content is not unique in lines {start_line}-{end_line} ({found} occurrences). Narrow StartLine/EndLine to a single occurrence or set AllowMultiple to true."
            )));
        }
        let replaced = if allow_multiple {
            range_text.replace(target.as_ref(), replacement.as_ref())
        } else {
            range_text.replacen(target.as_ref(), replacement.as_ref(), 1)
        };
        let final_len = range_start + replaced.len() + (content.len() - range_end);
        if final_len as u64 > config::FILE_SIZE_LIMIT {
            return Err(ToolError::msg(format!(
                "resulting file too large ({final_len} bytes, limit {} bytes) for {uri}",
                config::FILE_SIZE_LIMIT
            )));
        }
        let mut updated = String::with_capacity(final_len);
        updated.push_str(&content[..range_start]);
        updated.push_str(&replaced);
        updated.push_str(&content[range_end..]);
        self.ops.write_bytes(&path, updated.as_bytes()).await?;
        self.event_sink.send(ChatEvent::FileWritten { path: self.ops.display_relative(&path) });
        Ok(format!("Edited file {uri}"))
    }
}
