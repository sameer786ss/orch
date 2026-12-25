use std::fmt::Write as _;
use std::time::Duration;

use orch_protocol::{
    BudgetStatusDto, DEFAULT_THREAD_TITLE, OrchError, OrchResult, UTILITY_MODEL_ID,
    UTILITY_MODEL_PROVIDER, estimate_tokens,
};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::openrouter::{
    OpenRouterMeta, OpenRouterUsage, parse_error_payload, provider_routing, reasoning_config,
};

const UTILITY_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone)]
pub struct LlmEndpointConfig {
    pub base_url: String,
    pub api_key: String,
}

impl LlmEndpointConfig {
    #[must_use]
    pub fn responses_url(&self) -> String {
        format!("{}/responses", self.base_url.trim_end_matches('/'))
    }
}

/// Token, metadata, and optional updated budget reported by a utility-model call via OpenRouter.
#[derive(Debug, Clone, Default)]
pub struct UtilityUsage {
    pub generation_id: Option<String>,
    pub provider: Option<String>,
    pub usage: OpenRouterUsage,
    pub budget: Option<BudgetStatusDto>,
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

fn extract_output_text(body: &Value) -> Option<&str> {
    body.get("output")?
        .as_array()?
        .iter()
        .rev()
        .filter(|item| item.get("type").and_then(Value::as_str) == Some("message"))
        .find_map(|msg| {
            msg.get("content")?
                .as_array()?
                .iter()
                .find(|part| part.get("type").and_then(Value::as_str) == Some("output_text"))
                .and_then(|part| part.get("text").and_then(Value::as_str))
        })
}

/// Calls the utility model using OpenRouter Responses API strict JSON Schema structured outputs.
async fn utility_json<T: DeserializeOwned>(
    http: &reqwest::Client,
    endpoint: &LlmEndpointConfig,
    instructions: &str,
    user: String,
    schema_name: &str,
    schema: Value,
    max_output_tokens: u32,
) -> OrchResult<(T, UtilityUsage)> {
    let resp = http
        .post(endpoint.responses_url())
        .bearer_auth(&endpoint.api_key)
        .timeout(UTILITY_TIMEOUT)
        .json(&json!({
            "model": UTILITY_MODEL_ID,
            "instructions": instructions,
            "input": user,
            "max_output_tokens": max_output_tokens,
            "store": false,
            "text": {
                "format": {
                    "type": "json_schema",
                    "name": schema_name,
                    "strict": true,
                    "schema": schema,
                }
            },
            "reasoning": reasoning_config("minimal", None),
            "provider": provider_routing(UTILITY_MODEL_PROVIDER, true),
        }))
        .send()
        .await
        .map_err(|e| OrchError::upstream(format!("Utility model request failed: {e}")))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(OrchError::upstream(format!(
            "Utility model HTTP {status}: {body}"
        )));
    }
    let budget = resp
        .headers()
        .get("x-orch-budget")
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| serde_json::from_str::<BudgetStatusDto>(raw).ok());
    let body: Value = resp
        .json()
        .await
        .map_err(|e| OrchError::upstream(format!("Invalid utility model response: {e}")))?;
    if let Some(err) = parse_error_payload(&body) {
        return Err(err);
    }
    let mut meta = OpenRouterMeta::default();
    meta.observe(&body);
    let usage_metrics = OpenRouterUsage::from_value(&body).unwrap_or_default();
    usage_metrics.log("utility", UTILITY_MODEL_ID, &meta);
    let usage = UtilityUsage {
        generation_id: meta.generation_id,
        provider: meta.provider,
        usage: usage_metrics,
        budget,
    };
    let content = extract_output_text(&body)
        .ok_or_else(|| OrchError::upstream("Utility model returned no output_text"))?;
    let parsed = serde_json::from_str(content.trim())
        .map_err(|e| OrchError::upstream(format!("Utility model returned invalid JSON: {e}")))?;
    Ok((parsed, usage))
}

pub async fn generate_thread_title(
    http: &reqwest::Client,
    endpoint: &LlmEndpointConfig,
    user_prompt: &str,
) -> OrchResult<(String, UtilityUsage)> {
    let schema = json!({
        "type": "object",
        "properties": {
            "title": {
                "type": "string",
                "description": "Concise 3-6 word chat thread title without surrounding quotes or trailing punctuation."
            }
        },
        "required": ["title"],
        "additionalProperties": false
    });
    let (result, usage): (ThreadTitleResult, _) = utility_json(
        http,
        endpoint,
        "Generate a concise 3-6 word chat thread title summarizing the user's request.",
        user_prompt.chars().take(1200).collect(),
        "thread_title",
        schema,
        64,
    )
    .await?;
    let title: String = result.title.trim().chars().take(80).collect();
    Ok((
        if title.is_empty() {
            DEFAULT_THREAD_TITLE.to_string()
        } else {
            title
        },
        usage,
    ))
}

fn truncate_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn render_content_parts(parts: &[Value]) -> String {
    parts
        .iter()
        .map(|p| match p.get("type").and_then(Value::as_str) {
            Some("input_text" | "output_text" | "text") => {
                p.get("text").and_then(Value::as_str).unwrap_or("").to_string()
            }
            Some("input_file") => {
                let name = p.get("filename").and_then(Value::as_str).unwrap_or("file");
                format!("[file:{name}]")
            }
            Some(kind) => format!("[{kind}]"),
            None => String::new(),
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn serialize_messages_for_compaction(items: &[Value]) -> String {
    let mut out = String::new();
    for item in items {
        let item_type = item.get("type").and_then(Value::as_str).unwrap_or("message");
        match item_type {
            "reasoning" => {
                let summary = item
                    .get("summary")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|p| p.get("text").and_then(Value::as_str).or_else(|| p.as_str()))
                            .collect::<Vec<_>>()
                            .join(" ")
                    })
                    .unwrap_or_default();
                if !summary.is_empty() {
                    let _ = write!(out, "[REASONING] {}\n\n", truncate_chars(&summary, 1000));
                }
            }
            "function_call" => {
                let call_id = item
                    .get("call_id")
                    .or_else(|| item.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let name = item.get("name").and_then(Value::as_str).unwrap_or("");
                let args = item.get("arguments").and_then(Value::as_str).unwrap_or("");
                let _ = write!(
                    out,
                    "[ASSISTANT TOOL_CALL {call_id}] {name}({})\n\n",
                    truncate_chars(args, 400)
                );
            }
            "function_call_output" => {
                let call_id = item.get("call_id").and_then(Value::as_str).unwrap_or("");
                let text = match item.get("output") {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Array(parts)) => render_content_parts(parts),
                    Some(v) => v.to_string(),
                    None => String::new(),
                };
                let _ = write!(out, "[TOOL {call_id}] {}\n\n", truncate_chars(&text, 1500));
            }
            _ => {
                let role = item
                    .get("role")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown")
                    .to_ascii_uppercase();
                let text = match item.get("content") {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Array(parts)) => render_content_parts(parts),
                    _ => String::new(),
                };
                if !text.is_empty() {
                    let _ = write!(out, "[{role}] {}\n\n", truncate_chars(&text, 3000));
                }
            }
        }
    }
    out
}

fn count_part_tokens(parts: &[Value], chars: &mut usize, media_units: &mut i64) {
    for p in parts {
        match p.get("type").and_then(Value::as_str) {
            Some("input_text" | "output_text" | "text") => {
                *chars += p.get("text").and_then(Value::as_str).map_or(0, str::len);
            }
            Some("input_image" | "input_file") => {
                *media_units += 1;
            }
            _ => {}
        }
    }
}

/// Approximate prompt size of Responses API items kept after compaction.
fn estimate_message_tokens(items: &[Value]) -> i64 {
    let mut chars = 0usize;
    let mut media_units = 0i64;
    for item in items {
        match item.get("type").and_then(Value::as_str).unwrap_or("message") {
            "function_call" => {
                chars += item.get("name").and_then(Value::as_str).map_or(0, str::len);
                chars += item
                    .get("arguments")
                    .and_then(Value::as_str)
                    .map_or(0, str::len);
            }
            "function_call_output" => match item.get("output") {
                Some(Value::String(s)) => chars += s.len(),
                Some(Value::Array(parts)) => count_part_tokens(parts, &mut chars, &mut media_units),
                _ => {}
            },
            "reasoning" => {
                if let Some(parts) = item.get("summary").and_then(Value::as_array) {
                    for p in parts {
                        chars += p
                            .get("text")
                            .and_then(Value::as_str)
                            .or_else(|| p.as_str())
                            .map_or(0, str::len);
                    }
                }
            }
            _ => match item.get("content") {
                Some(Value::String(s)) => chars += s.len(),
                Some(Value::Array(parts)) => count_part_tokens(parts, &mut chars, &mut media_units),
                _ => {}
            },
        }
    }
    estimate_tokens(chars) + media_units * 1000
}

/// Summarizes `to_compact` and estimates the prompt size of summary plus `kept`.
pub async fn compact_messages(
    http: &reqwest::Client,
    endpoint: &LlmEndpointConfig,
    previous_summary: Option<&str>,
    to_compact: &[Value],
    kept: &[Value],
) -> OrchResult<(String, i64, UtilityUsage)> {
    let transcript = serialize_messages_for_compaction(to_compact);
    let input = match previous_summary {
        Some(prev) if !prev.is_empty() => {
            format!("Previous Summary:\n{prev}\n\nConversation History to Compact:\n{transcript}")
        }
        _ => format!("Conversation History to Compact:\n{transcript}"),
    };
    let schema = json!({
        "type": "object",
        "properties": {
            "goal": { "type": "string", "description": "User's core objective and constraints." },
            "completed": { "type": "string", "description": "Work completed so far with concrete outcomes." },
            "filesTouched": {
                "type": "array",
                "items": { "type": "string" },
                "description": "Exact workspace file paths inspected, created, or modified."
            },
            "keyDecisions": { "type": "string", "description": "Technical decisions, errors encountered, and invariants." },
            "nextSteps": { "type": "string", "description": "Remaining actions required to complete the goal." }
        },
        "required": ["goal", "completed", "filesTouched", "keyDecisions", "nextSteps"],
        "additionalProperties": false
    });
    let (p, usage): (CompactionSummaryResult, _) = utility_json(
        http,
        endpoint,
        "Compact the coding session history so the assistant can continue without losing requirements, file paths, errors, or next steps.",
        input,
        "compaction_summary",
        schema,
        4096,
    )
    .await?;
    let files = if p.files_touched.is_empty() {
        "none".to_string()
    } else {
        p.files_touched.join(", ")
    };
    let summary = format!(
        "Goal: {}\nCompleted: {}\nFiles Touched: {files}\nKey Decisions: {}\nNext Steps: {}",
        p.goal, p.completed, p.key_decisions, p.next_steps
    );
    let estimated = estimate_tokens(summary.len()) + estimate_message_tokens(kept);
    Ok((summary, estimated, usage))
}
