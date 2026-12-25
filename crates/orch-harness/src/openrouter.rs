use orch_protocol::{OrchError, error_codes};
use serde_json::{Value, json};

/// Pins OpenRouter routing to a single provider without fallbacks.
#[must_use]
pub fn provider_routing(provider: &str) -> Value {
    json!({ "only": [provider], "allow_fallbacks": false })
}

/// Builds OpenRouter's unified `reasoning` config.
#[must_use]
pub fn reasoning_config(effort: &str, exclude: bool) -> Value {
    if exclude {
        json!({ "effort": effort, "exclude": true })
    } else {
        json!({ "effort": effort })
    }
}

/// OpenRouter token & cache metrics; `cost`, `cost_details`, and `is_byok` are ignored
/// because billing uses Orch's custom catalog pricing.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct OpenRouterUsage {
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
    pub total_tokens: i64,
    pub reasoning_tokens: i64,
    pub cached_tokens: i64,
    pub cache_write_tokens: i64,
}

impl OpenRouterUsage {
    #[must_use]
    pub fn from_value(root: &Value) -> Option<Self> {
        let usage = root.get("usage").filter(|u| u.is_object())?;
        let prompt_tokens = usage.get("prompt_tokens").and_then(Value::as_i64).unwrap_or(0);
        let completion_tokens = usage
            .get("completion_tokens")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        Some(Self {
            prompt_tokens,
            completion_tokens,
            total_tokens: usage
                .get("total_tokens")
                .and_then(Value::as_i64)
                .unwrap_or_else(|| prompt_tokens.saturating_add(completion_tokens)),
            reasoning_tokens: usage
                .pointer("/completion_tokens_details/reasoning_tokens")
                .and_then(Value::as_i64)
                .unwrap_or(0),
            cached_tokens: usage
                .pointer("/prompt_tokens_details/cached_tokens")
                .and_then(Value::as_i64)
                .unwrap_or(0),
            cache_write_tokens: usage
                .pointer("/prompt_tokens_details/cache_write_tokens")
                .and_then(Value::as_i64)
                .unwrap_or(0),
        })
    }

    pub fn log(&self, kind: &str, model_id: &str, meta: &OpenRouterMeta, estimated: bool) {
        tracing::info!(
            area = "llm",
            kind,
            generation_id = meta.generation_id.as_deref().unwrap_or(""),
            model_id,
            provider = meta.provider.as_deref().unwrap_or(""),
            finish_reason = meta.finish_reason.as_deref().unwrap_or(""),
            native_finish_reason = meta.native_finish_reason.as_deref().unwrap_or(""),
            prompt_tokens = self.prompt_tokens,
            completion_tokens = self.completion_tokens,
            total_tokens = self.total_tokens,
            reasoning_tokens = self.reasoning_tokens,
            cached_tokens = self.cached_tokens,
            cache_write_tokens = self.cache_write_tokens,
            estimated,
            "openrouter completion"
        );
    }
}

/// Non-billing response metadata from OpenRouter chunks and completions.
#[derive(Debug, Clone, Default)]
pub struct OpenRouterMeta {
    pub generation_id: Option<String>,
    pub provider: Option<String>,
    pub finish_reason: Option<String>,
    pub native_finish_reason: Option<String>,
}

impl OpenRouterMeta {
    pub fn observe(&mut self, root: &Value) {
        if self.generation_id.is_none()
            && let Some(id) = non_empty_str(root.get("id"))
        {
            self.generation_id = Some(id.to_string());
        }
        if self.provider.is_none()
            && let Some(provider) = non_empty_str(root.get("provider"))
        {
            self.provider = Some(provider.to_string());
        }
        if let Some(choice) = root.pointer("/choices/0") {
            if let Some(reason) = non_empty_str(choice.get("finish_reason")) {
                self.finish_reason = Some(reason.to_string());
            }
            if let Some(native) = non_empty_str(choice.get("native_finish_reason")) {
                self.native_finish_reason = Some(native.to_string());
            }
        }
    }
}

fn non_empty_str(value: Option<&Value>) -> Option<&str> {
    value.and_then(Value::as_str).filter(|s| !s.is_empty())
}

/// Parses an OpenRouter `error` object from an SSE error chunk or `200` JSON body.
#[must_use]
pub fn parse_error_payload(root: &Value) -> Option<OrchError> {
    let err = root.get("error").filter(|v| !v.is_null())?;
    let code = err.get("code").and_then(Value::as_i64);
    let error_type = non_empty_str(err.pointer("/metadata/error_type"));
    let message = non_empty_str(err.get("message")).unwrap_or("Upstream LLM error");
    if matches!(code, Some(429 | 402))
        || matches!(error_type, Some("rate_limit" | "insufficient_credits"))
    {
        return Some(OrchError::rate_limited(
            format!("Model provider rejected the request: {message}"),
            error_codes::RATE_LIMITED,
        ));
    }
    Some(OrchError::upstream(format!("LLM stream error: {message}")))
}

/// Character count of an OpenRouter chat chunk or response for disconnect fallback estimates.
#[must_use]
pub fn completion_chars(root: &Value) -> usize {
    let Some(choices) = root.get("choices").and_then(Value::as_array) else {
        return 0;
    };
    choices
        .iter()
        .filter_map(|c| c.get("delta").or_else(|| c.get("message")))
        .map(|m| {
            ["content", "reasoning", "reasoning_content"]
                .iter()
                .filter_map(|k| m.get(*k).and_then(Value::as_str))
                .map(str::len)
                .sum::<usize>()
                + m.get("tool_calls")
                    .and_then(Value::as_array)
                    .map_or(0, |calls| {
                        calls
                            .iter()
                            .filter_map(|c| c.pointer("/function/arguments").and_then(Value::as_str))
                            .map(str::len)
                            .sum()
                    })
        })
        .sum()
}
