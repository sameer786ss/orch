use serde_json::Value;

use crate::wire::events::{ToolDisplayInfo, ToolIcon};

const MAX_TARGET_CHARS: usize = 160;

fn arg_str(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

fn arg_u64(args: &Value, key: &str) -> Option<u64> {
    args.get(key).and_then(Value::as_u64)
}

fn arg_str_list(args: &Value, key: &str) -> Option<String> {
    let items: Vec<&str> = args
        .get(key)
        .and_then(Value::as_array)?
        .iter()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    (!items.is_empty()).then(|| {
        let joined = items.join(", ");
        crate::util::truncate_chars(&joined, MAX_TARGET_CHARS).to_string()
    })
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

fn scalar(value: &Value) -> Option<String> {
    match value {
        Value::String(t) if !t.trim().is_empty() => Some(t.trim().to_string()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn extract_target(args: &Value) -> Option<String> {
    args.as_object()?
        .values()
        .find_map(scalar)
        .map(|t| crate::util::truncate_chars(&t, MAX_TARGET_CHARS).to_string())
}

fn humanize_tool_name(name: &str) -> String {
    let lowered = name.replace(['_', '-'], " ").to_lowercase();
    let mut chars = lowered.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

pub fn tool_display_info(name: &str, args: &Value) -> ToolDisplayInfo {
    match name {
        "read" => {
            let line_range = match (arg_u64(args, "offset"), arg_u64(args, "limit")) {
                (Some(s), Some(l)) if l > 0 => Some(format!("#L{s}-{}", s.saturating_add(l).saturating_sub(1))),
                (Some(s), _) => Some(format!("#L{s}")),
                (None, Some(l)) if l > 0 => Some(format!("#L1-{l}")),
                _ => None,
            };
            file_display_info("Read", "Reading", arg_str(args, "path"), line_range, None, None)
        }
        "write" => file_display_info(
            "Wrote",
            "Writing",
            arg_str(args, "path"),
            None,
            line_count(args.get("content").and_then(Value::as_str)),
            None,
        ),
        "edit" => {
            let (mut added, mut removed) = (0u32, 0u32);
            if let Some(edits) = args.get("edits").and_then(Value::as_array) {
                for e in edits {
                    added = added.saturating_add(line_count(e.get("new_text").and_then(Value::as_str)).unwrap_or(0));
                    removed = removed.saturating_add(line_count(e.get("old_text").and_then(Value::as_str)).unwrap_or(0));
                }
            }
            file_display_info(
                "Edited",
                "Editing",
                arg_str(args, "path"),
                None,
                (added > 0).then_some(added),
                (removed > 0).then_some(removed),
            )
        }
        "delete" => file_display_info("Deleted", "Deleting", arg_str(args, "path"), None, None, None),
        "search" => ToolDisplayInfo {
            label: "Searched Code".to_string(),
            active_label: "Searching Code".to_string(),
            target_text: arg_str(args, "pattern"),
            icon: ToolIcon::Search,
            ..Default::default()
        },
        "list" => {
            let path = arg_str(args, "path");
            ToolDisplayInfo {
                label: "Listed".to_string(),
                active_label: "Listing".to_string(),
                target_text: path.clone(),
                full_path: path,
                icon: ToolIcon::Folder,
                ..Default::default()
            }
        }
        "shell" => ToolDisplayInfo {
            label: "Ran".to_string(),
            active_label: "Running".to_string(),
            target_text: arg_str(args, "command"),
            icon: ToolIcon::Terminal,
            ..Default::default()
        },
        "web_search" => ToolDisplayInfo {
            label: "Searched Web".to_string(),
            active_label: "Searching Web".to_string(),
            target_text: arg_str(args, "query"),
            icon: ToolIcon::Globe,
            ..Default::default()
        },
        "connector" => {
            let action = arg_str(args, "action").unwrap_or_default();
            let (label, active_label, target_text) = match action.as_str() {
                "search" => (
                    "Searched Connectors",
                    "Searching Connectors",
                    arg_str(args, "query").or_else(|| arg_str_list(args, "toolkits")),
                ),
                "schema" => (
                    "Loaded Schema",
                    "Loading Schema",
                    arg_str_list(args, "tool_slugs"),
                ),
                "connect" => (
                    "Connected Account",
                    "Connecting Account",
                    arg_str_list(args, "toolkits"),
                ),
                _ => {
                    let target = args
                        .get("tools")
                        .and_then(Value::as_array)
                        .and_then(|arr| {
                            let slugs: Vec<&str> = arr
                                .iter()
                                .filter_map(|item| item.get("tool_slug").and_then(Value::as_str))
                                .collect();
                            (!slugs.is_empty()).then(|| {
                                crate::util::truncate_chars(&slugs.join(", "), MAX_TARGET_CHARS).to_string()
                            })
                        });
                    ("Ran Connector", "Running Connector", target)
                }
            };
            ToolDisplayInfo {
                label: label.to_string(),
                active_label: active_label.to_string(),
                target_text,
                icon: ToolIcon::Globe,
                ..Default::default()
            }
        }
        _ => {
            let label = humanize_tool_name(name);
            ToolDisplayInfo {
                active_label: label.clone(),
                label,
                target_text: arg_str(args, "query")
                    .or_else(|| arg_str(args, "url"))
                    .or_else(|| extract_target(args)),
                icon: ToolIcon::Globe,
                ..Default::default()
            }
        }
    }
}
