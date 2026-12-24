use orch_protocol::{OrchError, OrchResult, UTILITY_MODEL_ID};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Debug, Clone)]
pub struct LlmEndpointConfig {
    pub base_url: String,
    pub api_key: String,
}

#[derive(Debug, Deserialize)]
struct ThreadTitleResult {
    title: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompactionSummaryResult {
    goal: String,
    completed: String,
    files_touched: Vec<String>,
    key_decisions: String,
    next_steps: String,
}

fn parse_json_object<T: for<'de> Deserialize<'de>>(raw: &str) -> Option<T> {
    let trimmed = raw.trim();
    let without_prefix = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```"))
        .unwrap_or(trimmed);
    let cleaned = without_prefix
        .trim()
        .strip_suffix("```")
        .unwrap_or(without_prefix)
        .trim();
    if cleaned.is_empty() {
        return None;
    }
    serde_json::from_str::<T>(cleaned).ok()
}

pub async fn generate_thread_title(
    http: &reqwest::Client,
    endpoint: &LlmEndpointConfig,
    user_prompt: &str,
) -> OrchResult<String> {
    let url = format!("{}/chat/completions", endpoint.base_url.trim_end_matches('/'));
    let snippet: String = user_prompt.chars().take(1200).collect();

    let resp = http
        .post(&url)
        .bearer_auth(&endpoint.api_key)
        .json(&json!({
            "model": UTILITY_MODEL_ID,
            "temperature": 0.2,
            "max_tokens": 60,
            "messages": [
                {
                    "role": "system",
                    "content": "Generate a concise 3-6 word chat thread title summarizing the user's request. Return JSON matching {\"title\":\"...\"} with no quotes or trailing punctuation inside the title."
                },
                {
                    "role": "user",
                    "content": snippet
                }
            ],
            "response_format": { "type": "json_object" }
        }))
        .send()
        .await
        .map_err(|e| OrchError::upstream(format!("Title generation request failed: {e}")))?;

    if !resp.status().is_success() {
        return Err(OrchError::upstream(format!(
            "Title generation HTTP {}",
            resp.status()
        )));
    }

    let body: Value = resp
        .json()
        .await
        .map_err(|e| OrchError::upstream(format!("Invalid title JSON response: {e}")))?;

    let content = body
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");

    let raw = parse_json_object::<ThreadTitleResult>(content)
        .map(|p| p.title)
        .unwrap_or_else(|| content.to_string());
    let cleaned: String = raw
        .trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .chars()
        .take(80)
        .collect();

    Ok(if cleaned.is_empty() {
        "New conversation".to_string()
    } else {
        cleaned
    })
}

fn serialize_messages_for_compaction(messages: &[Value]) -> String {
    let mut lines = Vec::new();
    for msg in messages {
        let role = msg
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or("user")
            .to_ascii_uppercase();
        if role == "TOOL" {
            let call_id = msg
                .get("tool_call_id")
                .and_then(Value::as_str)
                .unwrap_or("");
            let text = match msg.get("content") {
                Some(Value::String(s)) => s.clone(),
                Some(v) => v.to_string(),
                None => String::new(),
            };
            let snippet: String = text.chars().take(1500).collect();
            lines.push(format!("[TOOL {call_id}] {snippet}"));
            continue;
        }

        match msg.get("content") {
            Some(Value::String(s)) if !s.is_empty() => {
                let snippet: String = s.chars().take(3000).collect();
                lines.push(format!("[{role}] {snippet}"));
            }
            Some(Value::Array(parts)) => {
                let text_parts: Vec<String> = parts
                    .iter()
                    .map(|p| {
                        let kind = p.get("type").and_then(Value::as_str).unwrap_or("part");
                        if kind == "text" {
                            p.get("text")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string()
                        } else {
                            format!("[{kind}]")
                        }
                    })
                    .collect();
                let joined = text_parts.join(" ");
                if !joined.is_empty() {
                    let snippet: String = joined.chars().take(3000).collect();
                    lines.push(format!("[{role}] {snippet}"));
                }
            }
            _ => {}
        }

        if let Some(tcs) = msg.get("tool_calls").and_then(Value::as_array)
            && !tcs.is_empty()
        {
            let calls: Vec<String> = tcs
                .iter()
                .map(|tc| {
                    let id = tc.get("id").and_then(Value::as_str).unwrap_or("");
                    if let Some(fn_obj) = tc.get("function") {
                        let name = fn_obj.get("name").and_then(Value::as_str).unwrap_or("");
                        let args: String = fn_obj
                            .get("arguments")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .chars()
                            .take(400)
                            .collect();
                        format!("{id}:{name}({args})")
                    } else {
                        tc.get("type")
                            .and_then(Value::as_str)
                            .unwrap_or("tool")
                            .to_string()
                    }
                })
                .collect();
            lines.push(format!("[ASSISTANT TOOL_CALLS] {}", calls.join(", ")));
        }
    }
    lines.join("\n\n")
}

fn estimate_messages_chars(messages: &[Value]) -> (usize, usize) {
    let mut chars = 0usize;
    let mut image_count = 0usize;
    for msg in messages {
        match msg.get("content") {
            Some(Value::String(s)) => chars += s.len(),
            Some(Value::Array(parts)) => {
                for p in parts {
                    let kind = p.get("type").and_then(Value::as_str).unwrap_or("");
                    if kind == "text" {
                        chars += p.get("text").and_then(Value::as_str).map_or(0, str::len);
                    } else if kind == "image_url" {
                        image_count += 1;
                    }
                }
            }
            _ => {}
        }
        if let Some(tcs) = msg.get("tool_calls").and_then(Value::as_array) {
            for tc in tcs {
                if let Some(fn_obj) = tc.get("function") {
                    chars += fn_obj.get("name").and_then(Value::as_str).map_or(0, str::len);
                    chars += fn_obj
                        .get("arguments")
                        .and_then(Value::as_str)
                        .map_or(0, str::len);
                }
            }
        }
    }
    (chars, image_count)
}

pub async fn compact_messages_with_utility_model(
    http: &reqwest::Client,
    endpoint: &LlmEndpointConfig,
    previous_summary: Option<&str>,
    messages_to_compact: &[Value],
    kept_messages: &[Value],
) -> OrchResult<(String, i64)> {
    let url = format!("{}/chat/completions", endpoint.base_url.trim_end_matches('/'));
    let transcript = serialize_messages_for_compaction(messages_to_compact);
    let input_block = match previous_summary {
        Some(prev) if !prev.is_empty() => {
            format!("Previous Summary:\n{prev}\n\nConversation History to Compact:\n{transcript}")
        }
        _ => format!("Conversation History to Compact:\n{transcript}"),
    };

    let resp = http
        .post(&url)
        .bearer_auth(&endpoint.api_key)
        .json(&json!({
            "model": UTILITY_MODEL_ID,
            "temperature": 0,
            "max_tokens": 4096,
            "messages": [
                {
                    "role": "system",
                    "content": "Compact the coding session history accurately so the assistant can continue seamlessly without losing requirements, file paths, errors, or next steps. Return JSON matching {\"goal\":string,\"completed\":string,\"filesTouched\":string[],\"keyDecisions\":string,\"nextSteps\":string}."
                },
                {
                    "role": "user",
                    "content": input_block
                }
            ],
            "response_format": { "type": "json_object" }
        }))
        .send()
        .await
        .map_err(|e| OrchError::upstream(format!("Compaction request failed: {e}")))?;

    if !resp.status().is_success() {
        return Err(OrchError::upstream(format!(
            "Compaction HTTP {}",
            resp.status()
        )));
    }

    let body: Value = resp
        .json()
        .await
        .map_err(|e| OrchError::upstream(format!("Invalid compaction JSON response: {e}")))?;
    let content = body
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");

    let formatted = if let Some(p) = parse_json_object::<CompactionSummaryResult>(content) {
        let files = if p.files_touched.is_empty() {
            "none".to_string()
        } else {
            p.files_touched.join(", ")
        };
        format!(
            "Goal: {}\nCompleted: {}\nFiles Touched: {files}\nKey Decisions: {}\nNext Steps: {}",
            p.goal, p.completed, p.key_decisions, p.next_steps
        )
    } else if !content.is_empty() {
        content.to_string()
    } else {
        previous_summary.unwrap_or("").to_string()
    };

    let (kept_chars, kept_images) = estimate_messages_chars(kept_messages);
    let est_tokens =
        ((formatted.len() + kept_chars).div_ceil(4) + kept_images * 1000) as i64;
    Ok((formatted, est_tokens))
}
