use serde_json::{Map, Value};

use crate::schemas::{ToolDisplayDto, ToolIcon, ViewerKind};
use crate::view::{basename_of_path, classify_viewer_kind, normalize_workspace_path};

fn str_arg<'a>(args: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}

fn truncated(text: &str, max_chars: usize) -> String {
    text.lines().next().unwrap_or("").chars().take(max_chars).collect()
}

#[must_use]
pub fn infer_tool_display(
    tool_name: &str,
    args: &Map<String, Value>,
    workspace_root: &str,
) -> ToolDisplayDto {
    let rel_path = str_arg(args, "path").map(|p| normalize_workspace_path(Some(workspace_root), p));

    let with_file = |mut display: ToolDisplayDto| {
        display.filename = rel_path.as_deref().map(basename_of_path);
        display.opens_artifact = rel_path.is_some();
        display.full_path.clone_from(&rel_path);
        display
    };

    match tool_name {
        "view_file" => {
            let is_image = rel_path
                .as_deref()
                .is_some_and(|p| classify_viewer_kind(p, None, false) == ViewerKind::Image);
            let (label, active) = if is_image {
                ("Viewed", "Viewing")
            } else {
                ("Read", "Reading")
            };
            let mut display = with_file(ToolDisplayDto::new(label, active, ToolIcon::File));
            let start = args.get("startLine").and_then(Value::as_i64);
            let end = args.get("endLine").and_then(Value::as_i64);
            display.line_range = match (start, end) {
                (Some(s), Some(e)) => Some(format!("L{s}-{e}")),
                (Some(s), None) => Some(format!("L{s}+")),
                _ => None,
            };
            display
        }
        "replace_file_content" => {
            with_file(ToolDisplayDto::new("Edited", "Editing", ToolIcon::File))
        }
        "write_file" => with_file(ToolDisplayDto::new("Wrote", "Writing", ToolIcon::File)),
        "list_dir" => {
            let mut display =
                ToolDisplayDto::new("Listed directory", "Listing directory", ToolIcon::Folder);
            display.full_path.clone_from(&rel_path);
            display.target_text = rel_path;
            display
        }
        "search" => {
            let mut display = ToolDisplayDto::new("Searched", "Searching", ToolIcon::Search);
            display.target_text = str_arg(args, "query").map(|q| truncated(q, 120));
            display.full_path = rel_path;
            display
        }
        "run_command" => {
            let mut display =
                ToolDisplayDto::new("Ran command", "Running command", ToolIcon::Terminal);
            display.target_text = str_arg(args, "command").map(|c| truncated(c, 120));
            display
        }
        "command_status" | "send_command_input" | "kill_command" => {
            let (label, active) = match tool_name {
                "command_status" => ("Checked command", "Checking command"),
                "send_command_input" => ("Sent input", "Sending input"),
                _ => ("Stopped command", "Stopping command"),
            };
            let mut display = ToolDisplayDto::new(label, active, ToolIcon::Terminal);
            display.target_text = str_arg(args, "commandId").map(ToOwned::to_owned);
            display
        }
        "web_search" => {
            let mut display = ToolDisplayDto::new("Searched web", "Searching web", ToolIcon::Globe);
            display.target_text = str_arg(args, "query").map(ToOwned::to_owned);
            display
        }
        "ask_user" => {
            let mut display = ToolDisplayDto::new("Asked user", "Waiting for answer", ToolIcon::Cpu);
            display.target_text = str_arg(args, "question").map(|q| truncated(q, 80));
            display
        }
        "update_status" => {
            let cleared = str_arg(args, "action") == Some("clear");
            let (label, active) = if cleared {
                ("Cleared status", "Clearing status")
            } else {
                ("Updated status", "Updating status")
            };
            let mut display = ToolDisplayDto::new(label, active, ToolIcon::Tasks);
            display.target_text = str_arg(args, "title")
                .or_else(|| str_arg(args, "stepTitle"))
                .map(ToOwned::to_owned);
            display
        }
        "integration_search" => {
            let mut display = ToolDisplayDto::new(
                "Searched integrations",
                "Searching integrations",
                ToolIcon::Search,
            );
            let first_use_case = args
                .get("queries")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(Value::as_object)
                .and_then(|obj| str_arg(obj, "use_case").or_else(|| str_arg(obj, "useCase")));
            display.target_text = first_use_case.map(|q| truncated(q, 120));
            display
        }
        "integration_schemas" => {
            let mut display = ToolDisplayDto::new(
                "Loaded integration schemas",
                "Loading integration schemas",
                ToolIcon::Book,
            );
            let slugs: Vec<&str> = args
                .get("toolSlugs")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            if !slugs.is_empty() {
                display.target_text = Some(truncated(&slugs.join(", "), 120));
                if let Some((prefix, _)) = slugs[0].split_once('_')
                    && !prefix.is_empty()
                {
                    display.connector = Some(prefix.to_ascii_lowercase());
                }
            }
            display
        }
        "integration_connect" => {
            let mut display = ToolDisplayDto::new(
                "Managed app connection",
                "Managing app connection",
                ToolIcon::Book,
            );
            let toolkits: Vec<&str> = args
                .get("toolkits")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            if !toolkits.is_empty() {
                display.target_text = Some(truncated(&toolkits.join(", "), 120));
                display.connector = Some(toolkits[0].to_ascii_lowercase());
            }
            display
        }
        "integration_execute" => {
            let mut display =
                ToolDisplayDto::new("Ran integration", "Running integration", ToolIcon::Book);
            let slugs: Vec<&str> = args
                .get("tools")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|item| {
                    item.as_object().and_then(|obj| {
                        str_arg(obj, "toolSlug").or_else(|| str_arg(obj, "tool_slug"))
                    })
                })
                .collect();
            if !slugs.is_empty() {
                display.target_text = Some(truncated(&slugs.join(", "), 120));
                if let Some((prefix, _)) = slugs[0].split_once('_')
                    && !prefix.is_empty()
                {
                    display.connector = Some(prefix.to_ascii_lowercase());
                }
            }
            display
        }
        _ => {
            let mut display =
                ToolDisplayDto::new(tool_name, format!("Running {tool_name}"), ToolIcon::Cpu);
            display.target_text = rel_path;
            display
        }
    }
}
