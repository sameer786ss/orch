use std::collections::HashMap;

use serde_json::Value;

use crate::schemas::{ToolDisplayDto, ToolIcon, ViewerKind};
use crate::view::{basename_of_path, classify_viewer_kind, normalize_workspace_path};

#[must_use]
pub fn is_workspace_write_tool(tool_name: &str) -> bool {
    matches!(
        tool_name,
        "write_file" | "replace_file_content" | "multi_replace_file_content"
    )
}

#[must_use]
pub fn infer_tool_display(
    tool_name: &str,
    args: Option<&HashMap<String, Value>>,
    workspace_root: Option<&str>,
) -> ToolDisplayDto {
    let raw_path = args.and_then(|m| m.get("path")).and_then(Value::as_str);
    let rel_path = raw_path.map(|p| normalize_workspace_path(workspace_root, p));
    let filename = rel_path.as_deref().map(basename_of_path);

    let start_line = args.and_then(|m| m.get("startLine")).and_then(Value::as_i64);
    let end_line = args.and_then(|m| m.get("endLine")).and_then(Value::as_i64);
    let line_range = match (start_line, end_line) {
        (Some(s), Some(e)) => Some(format!("L{s}-{e}")),
        (Some(s), None) => Some(format!("L{s}+")),
        _ => None,
    };

    match tool_name {
        "view_file" => {
            let is_image = rel_path
                .as_deref()
                .is_some_and(|p| classify_viewer_kind(p, None, false) == ViewerKind::Image);
            ToolDisplayDto {
                label: if is_image { "Viewed" } else { "Read" }.to_string(),
                active_label: if is_image { "Viewing" } else { "Reading" }.to_string(),
                icon: ToolIcon::File,
                filename,
                opens_artifact: rel_path.is_some(),
                full_path: rel_path,
                line_range,
                target_text: None,
                connector: None,
            }
        }
        "replace_file_content" | "multi_replace_file_content" => ToolDisplayDto {
            label: "Edited".to_string(),
            active_label: "Editing".to_string(),
            icon: ToolIcon::File,
            filename,
            opens_artifact: rel_path.is_some(),
            full_path: rel_path,
            line_range: None,
            target_text: None,
            connector: None,
        },
        "write_file" => ToolDisplayDto {
            label: "Wrote".to_string(),
            active_label: "Writing".to_string(),
            icon: ToolIcon::File,
            filename,
            opens_artifact: rel_path.is_some(),
            full_path: rel_path,
            line_range: None,
            target_text: None,
            connector: None,
        },
        "list_dir" => ToolDisplayDto {
            label: "Listed directory".to_string(),
            active_label: "Listing directory".to_string(),
            icon: ToolIcon::Folder,
            filename: None,
            full_path: rel_path.clone(),
            line_range: None,
            target_text: rel_path,
            connector: None,
            opens_artifact: false,
        },
        "run_command" => {
            let target_text = args
                .and_then(|m| m.get("command"))
                .and_then(Value::as_str)
                .map(|c| {
                    let first_line = c.lines().next().unwrap_or("");
                    first_line.chars().take(120).collect()
                });
            ToolDisplayDto {
                label: "Ran command".to_string(),
                active_label: "Running command".to_string(),
                icon: ToolIcon::Terminal,
                filename: None,
                full_path: None,
                line_range: None,
                target_text,
                connector: None,
                opens_artifact: false,
            }
        }
        "command_status" => ToolDisplayDto {
            label: "Checked command".to_string(),
            active_label: "Checking command".to_string(),
            icon: ToolIcon::Terminal,
            filename: None,
            full_path: None,
            line_range: None,
            target_text: args
                .and_then(|m| m.get("commandId"))
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            connector: None,
            opens_artifact: false,
        },
        "send_command_input" => ToolDisplayDto {
            label: "Sent input".to_string(),
            active_label: "Sending input".to_string(),
            icon: ToolIcon::Terminal,
            filename: None,
            full_path: None,
            line_range: None,
            target_text: args
                .and_then(|m| m.get("commandId"))
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            connector: None,
            opens_artifact: false,
        },
        "kill_command" => ToolDisplayDto {
            label: "Stopped command".to_string(),
            active_label: "Stopping command".to_string(),
            icon: ToolIcon::Terminal,
            filename: None,
            full_path: None,
            line_range: None,
            target_text: args
                .and_then(|m| m.get("commandId"))
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            connector: None,
            opens_artifact: false,
        },
        "web_search" => ToolDisplayDto {
            label: "Searched web".to_string(),
            active_label: "Searching web".to_string(),
            icon: ToolIcon::Globe,
            filename: None,
            full_path: None,
            line_range: None,
            target_text: args
                .and_then(|m| m.get("query"))
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            connector: None,
            opens_artifact: false,
        },
        "ask_user" => ToolDisplayDto {
            label: "Asked user".to_string(),
            active_label: "Waiting for answer".to_string(),
            icon: ToolIcon::Cpu,
            filename: None,
            full_path: None,
            line_range: None,
            target_text: args
                .and_then(|m| m.get("question"))
                .and_then(Value::as_str)
                .map(|q| q.chars().take(80).collect()),
            connector: None,
            opens_artifact: false,
        },
        "update_status" => {
            let action = args
                .and_then(|m| m.get("action"))
                .and_then(Value::as_str)
                .unwrap_or("update");
            let cleared = action == "clear";
            let title = args
                .and_then(|m| m.get("title").or_else(|| m.get("stepTitle")))
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            ToolDisplayDto {
                label: if cleared {
                    "Cleared status"
                } else {
                    "Updated status"
                }
                .to_string(),
                active_label: if cleared {
                    "Clearing status"
                } else {
                    "Updating status"
                }
                .to_string(),
                icon: ToolIcon::Tasks,
                filename: None,
                full_path: None,
                line_range: None,
                target_text: title,
                connector: None,
                opens_artifact: false,
            }
        }
        _ if tool_name.starts_with("COMPOSIO_") => ToolDisplayDto {
            label: if tool_name == "COMPOSIO_SEARCH_TOOLS" {
                "Integration lookup"
            } else {
                "Integration action"
            }
            .to_string(),
            active_label: "Calling integration".to_string(),
            icon: ToolIcon::Book,
            filename: None,
            full_path: None,
            line_range: None,
            target_text: Some(tool_name.to_string()),
            connector: args
                .and_then(|m| m.get("toolkit"))
                .and_then(Value::as_str)
                .map(str::to_ascii_lowercase),
            opens_artifact: false,
        },
        _ => ToolDisplayDto {
            label: tool_name.to_string(),
            active_label: format!("Running {tool_name}"),
            icon: ToolIcon::Cpu,
            filename: None,
            full_path: None,
            line_range: None,
            target_text: rel_path,
            connector: None,
            opens_artifact: false,
        },
    }
}
