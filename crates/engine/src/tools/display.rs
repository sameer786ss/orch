use serde_json::Value;

use crate::events::{ToolDisplayInfo, ToolIcon};
use crate::tools::{
    EXECUTE_BASH, GET_COMMAND_STATUS, LIST_DIR, READ_SKILL, REPLACE_FILE_CONTENT, SEARCH,
    SEARCH_WORKSPACE, STOP_COMMAND, VIEW_FILE, WRITE_TO_FILE,
};

fn arg_str(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

fn arg_u64(args: &Value, key: &str) -> Option<u64> {
    args.get(key).and_then(Value::as_u64)
}

fn line_count(value: Option<&str>) -> Option<u32> {
    let text = value.filter(|s| !s.is_empty())?;
    let count = text.split('\n').count().saturating_sub(usize::from(text.ends_with('\n')));
    u32::try_from(count).ok().filter(|&n| n > 0)
}

fn file_display_info(
    label: &str,
    active_label: &str,
    path: Option<String>,
    line_range: Option<String>,
    added_lines: Option<u32>,
    removed_lines: Option<u32>,
) -> ToolDisplayInfo {
    ToolDisplayInfo {
        label: label.to_string(),
        active_label: active_label.to_string(),
        filename: path.as_deref().map(crate::util::basename),
        full_path: path,
        line_range,
        added_lines,
        removed_lines,
        icon: ToolIcon::File,
        opens_artifact: true,
        ..Default::default()
    }
}

pub fn tool_display_info(name: &str, args: &Value) -> ToolDisplayInfo {
    match name {
        VIEW_FILE => {
            let line_range = match (arg_u64(args, "StartLine"), arg_u64(args, "EndLine")) {
                (Some(s), Some(e)) => Some(format!("#L{s}-{e}")),
                (Some(s), None) => Some(format!("#L{s}")),
                _ => None,
            };
            file_display_info("Read", "Reading", arg_str(args, "AbsolutePath"), line_range, None, None)
        }
        WRITE_TO_FILE => file_display_info(
            "Wrote",
            "Writing",
            arg_str(args, "TargetFile"),
            None,
            line_count(args.get("CodeContent").and_then(Value::as_str)),
            None,
        ),
        REPLACE_FILE_CONTENT => file_display_info(
            "Edited",
            "Editing",
            arg_str(args, "TargetFile"),
            None,
            line_count(args.get("ReplacementContent").and_then(Value::as_str)),
            line_count(args.get("TargetContent").and_then(Value::as_str)),
        ),
        EXECUTE_BASH => ToolDisplayInfo {
            label: "Ran".to_string(),
            active_label: "Running".to_string(),
            target_text: arg_str(args, "command"),
            icon: ToolIcon::Terminal,
            ..Default::default()
        },
        STOP_COMMAND => ToolDisplayInfo {
            label: "Stopped Task".to_string(),
            active_label: "Stopping Task".to_string(),
            target_text: arg_str(args, "task_id"),
            icon: ToolIcon::ZapOff,
            ..Default::default()
        },
        GET_COMMAND_STATUS => ToolDisplayInfo {
            label: "Task Status".to_string(),
            active_label: "Checking Task".to_string(),
            target_text: arg_str(args, "task_id"),
            icon: ToolIcon::Cpu,
            ..Default::default()
        },
        READ_SKILL => ToolDisplayInfo {
            label: "Read Skill".to_string(),
            active_label: "Reading Skill".to_string(),
            target_text: arg_str(args, "name"),
            icon: ToolIcon::Book,
            ..Default::default()
        },
        SEARCH => {
            let target_text = args
                .get("queries")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join(" · ")
                })
                .filter(|s| !s.is_empty());
            ToolDisplayInfo {
                label: "Searched Web".to_string(),
                active_label: "Searching Web".to_string(),
                target_text,
                icon: ToolIcon::Globe,
                ..Default::default()
            }
        }
        SEARCH_WORKSPACE => ToolDisplayInfo {
            label: "Searched Code".to_string(),
            active_label: "Searching Code".to_string(),
            target_text: arg_str(args, "query"),
            icon: ToolIcon::Search,
            ..Default::default()
        },
        LIST_DIR => {
            let path = arg_str(args, "DirectoryPath");
            ToolDisplayInfo {
                label: "Listed".to_string(),
                active_label: "Listing".to_string(),
                target_text: path.clone(),
                full_path: path,
                icon: ToolIcon::Folder,
                ..Default::default()
            }
        }
        _ => crate::connector_tools::display::display_info(name, args).unwrap_or_else(|| ToolDisplayInfo {
            label: name.to_string(),
            active_label: name.to_string(),
            target_text: serde_json::to_string(args)
                .ok()
                .map(|s| crate::util::truncate_chars(&s, 120).to_string()),
            icon: ToolIcon::Terminal,
            ..Default::default()
        }),
    }
}
