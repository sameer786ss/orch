use std::fmt::Write as _;
use std::time::Duration;

use orch_protocol::{
    DEFAULT_THREAD_TITLE, OrchError, OrchResult, UTILITY_MODEL_ID, UTILITY_MODEL_PROVIDER,
    estimate_tokens,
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
    pub fn chat_completions_url(&self) -> String {
        format!("{}/chat/completions", self.base_url.trim_end_matches('/'))
    }
}

/// Token & metadata usage reported by a utility-model call via OpenRouter.
#[derive(Debug, Clone, Default)]
pub struct UtilityUsage {
    pub generation_id: Option<String>,
    pub provider: Option<String>,
    pub usage: OpenRouterUsage,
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

/// Calls the utility model in JSON mode and parses its single JSON object reply.
async fn utility_json<T: DeserializeOwned>(
    http: &reqwest::Client,
    endpoint: &LlmEndpointConfig,
    system: &str,
    user: String,
    max_tokens: u32,
) -> OrchResult<(T, UtilityUsage)> {
    let resp = http
        .post(endpoint.chat_completions_url())
        .bearer_auth(&endpoint.api_key)
        .timeout(UTILITY_TIMEOUT)
        .json(&json!({
            "model": UTILITY_MODEL_ID,
            "temperature": 0,
            "max_tokens": max_tokens,
            "messages": [
                { "role": "system", "content": system },
                { "role": "user", "content": user }
            ],
            "response_format": { "type": "json_object" },
            "reasoning": reasoning_config("minimal", true),
            "provider": provider_routing(UTILITY_MODEL_PROVIDER),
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
    usage_metrics.log("utility", UTILITY_MODEL_ID, &meta, false);
    let usage = UtilityUsage {
        generation_id: meta.generation_id,
        provider: meta.provider,
        usage: usage_metrics,
    };
    let content = body
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .ok_or_else(|| OrchError::upstream("Utility model returned no content"))?;
    let parsed = serde_json::from_str(content.trim())
        .map_err(|e| OrchError::upstream(format!("Utility model returned invalid JSON: {e}")))?;
    Ok((parsed, usage))
}

pub async fn generate_thread_title(
    http: &reqwest::Client,
    endpoint: &LlmEndpointConfig,
    user_prompt: &str,
) -> OrchResult<(String, UtilityUsage)> {
    let (result, usage): (ThreadTitleResult, _) = utility_json(
        http,
        endpoint,
        "Generate a concise 3-6 word chat thread title summarizing the user's request. Return JSON {\"title\":\"...\"} without quotes or trailing punctuation inside the title.",
        user_prompt.chars().take(1200).collect(),
        60,
    )
    .await?;
    let title: String = result
        .title
        .trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .chars()
        .take(80)
        .collect();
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

fn serialize_messages_for_compaction(messages: &[Value]) -> String {
    let mut out = String::new();
    for msg in messages {
        let role = msg
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_ascii_uppercase();
        if role == "TOOL" {
            let call_id = msg.get("tool_call_id").and_then(Value::as_str).unwrap_or("");
            let text = match msg.get("content") {
                Some(Value::String(s)) => s.clone(),
                Some(v) => v.to_string(),
                None => String::new(),
            };
            let _ = write!(out, "[TOOL {call_id}] {}\n\n", truncate_chars(&text, 1500));
            continue;
        }
        let text = match msg.get("content") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Array(parts)) => parts
                .iter()
                .map(|p| match p.get("type").and_then(Value::as_str) {
                    Some("text") => p.get("text").and_then(Value::as_str).unwrap_or("").to_string(),
                    Some(kind) => format!("[{kind}]"),
                    None => String::new(),
                })
                .collect::<Vec<_>>()
                .join(" "),
            _ => String::new(),
        };
        if !text.is_empty() {
            let _ = write!(out, "[{role}] {}\n\n", truncate_chars(&text, 3000));
        }
        if let Some(calls) = msg.get("tool_calls").and_then(Value::as_array)
            && !calls.is_empty()
        {
            let rendered: Vec<String> = calls
                .iter()
                .map(|tc| {
                    let id = tc.get("id").and_then(Value::as_str).unwrap_or("");
                    let name = tc.pointer("/function/name").and_then(Value::as_str).unwrap_or("");
                    let args = tc
                        .pointer("/function/arguments")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    format!("{id}:{name}({})", truncate_chars(args, 400))
                })
                .collect();
            let _ = write!(out, "[ASSISTANT TOOL_CALLS] {}\n\n", rendered.join(", "));
        }
    }
    out
}

/// Approximate prompt size of messages kept after compaction.
fn estimate_message_tokens(messages: &[Value]) -> i64 {
    let mut chars = 0usize;
    let mut images = 0i64;
    for msg in messages {
        match msg.get("content") {
            Some(Value::String(s)) => chars += s.len(),
            Some(Value::Array(parts)) => {
                for p in parts {
                    match p.get("type").and_then(Value::as_str) {
                        Some("text") => chars += p.get("text").and_then(Value::as_str).map_or(0, str::len),
                        Some("image_url") => images += 1,
                        _ => {}
                    }
                }
            }
            _ => {}
        }
        if let Some(calls) = msg.get("tool_calls").and_then(Value::as_array) {
            for tc in calls {
                chars += tc.pointer("/function/name").and_then(Value::as_str).map_or(0, str::len);
                chars += tc
                    .pointer("/function/arguments")
                    .and_then(Value::as_str)
                    .map_or(0, str::len);
            }
        }
    }
    estimate_tokens(chars) + images * 1000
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
    let (p, usage): (CompactionSummaryResult, _) = utility_json(
        http,
        endpoint,
        "Compact the coding session history so the assistant can continue without losing requirements, file paths, errors, or next steps. Return JSON {\"goal\":string,\"completed\":string,\"filesTouched\":string[],\"keyDecisions\":string,\"nextSteps\":string}.",
        input,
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
