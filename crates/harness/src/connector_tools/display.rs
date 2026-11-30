use serde_json::Value;

use crate::events::{ToolDisplayInfo, ToolIcon};

const MAX_TARGET_CHARS: usize = 160;

pub fn display_info(name: &str, args: &Value) -> Option<ToolDisplayInfo> {
    if let Some(meta) = composio_meta_display(name, args) {
        return Some(meta);
    }
    let (prefix, action) = name.split_once('_')?;
    if prefix.is_empty()
        || action.is_empty()
        || !prefix
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
    {
        return None;
    }
    let label = humanize(action);
    Some(ToolDisplayInfo {
        active_label: label.clone(),
        label,
        target_text: extract_target(args),
        icon: ToolIcon::Globe,
        connector: Some(prefix.to_ascii_lowercase()),
        ..Default::default()
    })
}

fn composio_meta_display(name: &str, args: &Value) -> Option<ToolDisplayInfo> {
    match name {
        "COMPOSIO_SEARCH_TOOLS" => {
            let toolkits = string_array(args.get("toolkits"));
            let queries: Vec<String> = args
                .get("queries")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|q| scalar(q.get("use_case")?))
                .collect();
            let target = if !queries.is_empty() {
                Some(join_truncated(&queries))
            } else if !toolkits.is_empty() {
                Some(join_truncated(&toolkits))
            } else {
                extract_target(args)
            };
            Some(ToolDisplayInfo {
                label: "Searched apps".to_string(),
                active_label: "Searching apps".to_string(),
                target_text: target,
                icon: ToolIcon::Search,
                connector: single_toolkit(&toolkits),
                ..Default::default()
            })
        }
        "COMPOSIO_GET_TOOL_SCHEMAS" => {
            let slugs = string_array(args.get("tool_slugs"));
            let toolkits: Vec<String> = slugs
                .iter()
                .filter_map(|s| split_toolkit(s))
                .collect();
            Some(ToolDisplayInfo {
                label: "Loaded tool schemas".to_string(),
                active_label: "Loading tool schemas".to_string(),
                target_text: if slugs.is_empty() {
                    extract_target(args)
                } else {
                    Some(join_truncated(&slugs))
                },
                icon: ToolIcon::Book,
                connector: single_toolkit(&toolkits),
                ..Default::default()
            })
        }
        "COMPOSIO_MANAGE_CONNECTIONS" => {
            let toolkits = string_array(args.get("toolkits"));
            let target = if toolkits.is_empty() {
                args.get("toolkit")
                    .and_then(scalar)
                    .or_else(|| extract_target(args))
            } else {
                Some(join_truncated(&toolkits))
            };
            let single = single_toolkit(&toolkits).or_else(|| {
                args.get("toolkit")
                    .and_then(scalar)
                    .map(|t| t.to_ascii_lowercase())
            });
            Some(ToolDisplayInfo {
                label: "Managed connection".to_string(),
                active_label: "Managing connection".to_string(),
                target_text: target,
                icon: ToolIcon::Globe,
                connector: single,
                ..Default::default()
            })
        }
        "COMPOSIO_MULTI_EXECUTE_TOOL" => {
            let items = args.get("tools").and_then(Value::as_array);
            let Some(items) = items.filter(|a| !a.is_empty()) else {
                return Some(ToolDisplayInfo {
                    label: "Ran actions".to_string(),
                    active_label: "Running actions".to_string(),
                    target_text: extract_target(args),
                    icon: ToolIcon::Globe,
                    ..Default::default()
                });
            };
            if items.len() == 1 {
                let item = &items[0];
                let slug = item
                    .get("tool_slug")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let item_args = item.get("arguments").unwrap_or(&Value::Null);
                if let Some((prefix, action)) = slug.split_once('_') {
                    if !prefix.is_empty() && !action.is_empty() {
                        let label = humanize(action);
                        return Some(ToolDisplayInfo {
                            active_label: label.clone(),
                            label,
                            target_text: extract_target(item_args)
                                .or_else(|| Some(prefix.to_ascii_lowercase())),
                            icon: ToolIcon::Globe,
                            connector: Some(prefix.to_ascii_lowercase()),
                            ..Default::default()
                        });
                    }
                }
            }
            let slugs: Vec<String> = items
                .iter()
                .filter_map(|item| item.get("tool_slug").and_then(Value::as_str).map(str::to_string))
                .collect();
            let toolkits: Vec<String> = slugs.iter().filter_map(|s| split_toolkit(s)).collect();
            let labels: Vec<String> = slugs
                .iter()
                .map(|s| {
                    s.split_once('_')
                        .map(|(_, action)| humanize(action))
                        .unwrap_or_else(|| s.clone())
                })
                .collect();
            Some(ToolDisplayInfo {
                label: format!("Ran {} actions", items.len()),
                active_label: format!("Running {} actions", items.len()),
                target_text: if labels.is_empty() {
                    extract_target(args)
                } else {
                    Some(join_truncated(&labels))
                },
                icon: ToolIcon::Globe,
                connector: single_toolkit(&toolkits),
                ..Default::default()
            })
        }
        "COMPOSIO_PROXY_EXECUTE" => {
            let toolkit = args
                .get("toolkit")
                .and_then(scalar)
                .map(|t| t.to_ascii_lowercase());
            let method = args.get("method").and_then(scalar);
            let endpoint = args.get("endpoint").and_then(scalar);
            let target = match (method, endpoint) {
                (Some(m), Some(e)) => Some(truncate(&format!("{m} {e}"))),
                (None, Some(e)) => Some(truncate(&e)),
                _ => extract_target(args),
            };
            Some(ToolDisplayInfo {
                label: "Called API".to_string(),
                active_label: "Calling API".to_string(),
                target_text: target,
                icon: ToolIcon::Globe,
                connector: toolkit,
                ..Default::default()
            })
        }
        _ => {
            let action = name.strip_prefix("COMPOSIO_")?;
            if action.is_empty() {
                return None;
            }
            let label = humanize(action);
            let toolkit = args
                .get("toolkit")
                .and_then(scalar)
                .map(|t| t.to_ascii_lowercase());
            Some(ToolDisplayInfo {
                active_label: label.clone(),
                label,
                target_text: extract_target(args),
                icon: ToolIcon::Globe,
                connector: toolkit,
                ..Default::default()
            })
        }
    }
}

fn split_toolkit(slug: &str) -> Option<String> {
    let (prefix, rest) = slug.split_once('_')?;
    if prefix.is_empty() || rest.is_empty() {
        return None;
    }
    Some(prefix.to_ascii_lowercase())
}

fn single_toolkit(toolkits: &[String]) -> Option<String> {
    let first = toolkits.first()?.trim().to_ascii_lowercase();
    if first.is_empty() {
        return None;
    }
    if toolkits
        .iter()
        .all(|t| t.trim().eq_ignore_ascii_case(&first))
    {
        Some(first)
    } else {
        None
    }
}

fn string_array(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(scalar)
        .collect()
}

fn join_truncated(parts: &[String]) -> String {
    truncate(&parts.join(", "))
}

fn truncate(text: &str) -> String {
    crate::util::truncate_chars(text, MAX_TARGET_CHARS).to_string()
}

fn scalar(value: &Value) -> Option<String> {
    match value {
        Value::String(text) if !text.trim().is_empty() => Some(text.trim().to_string()),
        Value::Number(number) => Some(number.to_string()),
        Value::Bool(flag) => Some(flag.to_string()),
        _ => None,
    }
}

fn extract_target(args: &Value) -> Option<String> {
    let map = args.as_object()?;
    let text = map.values().find_map(scalar)?;
    Some(truncate(&text))
}

fn humanize(action: &str) -> String {
    let lowered = action.replace('_', " ").to_lowercase();
    let mut chars = lowered.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}
