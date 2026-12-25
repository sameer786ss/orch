use orch_protocol::{OrchError, error_codes};
use serde_json::{Value, json};

/// Pins OpenRouter routing to a single provider without fallbacks.
#[must_use]
pub fn provider_routing(provider: &str, require_parameters: bool) -> Value {
    if require_parameters {
        json!({ "only": [provider], "allow_fallbacks": false, "require_parameters": true })
    } else {
        json!({ "only": [provider], "allow_fallbacks": false })
    }
}

/// Builds OpenRouter Responses API `reasoning` config.
#[must_use]
pub fn reasoning_config(effort: &str, summary: Option<&str>) -> Value {
    match summary {
        Some(mode) => json!({ "effort": effort, "summary": mode }),
        None => json!({ "effort": effort }),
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
    /// Extracts usage from a Responses API body or `response.completed`/`response.incomplete` event.
    #[must_use]
    pub fn from_value(root: &Value) -> Option<Self> {
        let usage = root
            .pointer("/response/usage")
            .or_else(|| root.get("usage"))
            .filter(|u| u.is_object())?;
        let prompt_tokens = usage
            .get("input_tokens")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let completion_tokens = usage
            .get("output_tokens")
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
                .pointer("/output_tokens_details/reasoning_tokens")
                .and_then(Value::as_i64)
                .unwrap_or(0),
            cached_tokens: usage
                .pointer("/input_tokens_details/cached_tokens")
                .and_then(Value::as_i64)
                .unwrap_or(0),
            cache_write_tokens: usage
                .pointer("/input_tokens_details/cache_write_tokens")
                .and_then(Value::as_i64)
                .unwrap_or(0),
        })
    }

    pub fn log(&self, kind: &str, model_id: &str, meta: &OpenRouterMeta) {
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
            "openrouter completion"
        );
    }
}

/// Non-billing response metadata from OpenRouter Responses API payloads and SSE events.
#[derive(Debug, Clone, Default)]
pub struct OpenRouterMeta {
    pub generation_id: Option<String>,
    pub provider: Option<String>,
    pub finish_reason: Option<String>,
    pub native_finish_reason: Option<String>,
}

impl OpenRouterMeta {
    pub fn observe(&mut self, root: &Value) {
        let resp = root.get("response").unwrap_or(root);
        if self.generation_id.is_none()
            && let Some(id) = non_empty_str(resp.get("id"))
        {
            self.generation_id = Some(id.to_string());
        }
        if self.provider.is_none()
            && let Some(provider) = non_empty_str(resp.get("provider"))
                .or_else(|| non_empty_str(root.get("provider")))
        {
            self.provider = Some(provider.to_string());
        }
        if let Some(status) = non_empty_str(resp.get("status")) {
            let reason = if status == "incomplete" {
                non_empty_str(resp.pointer("/incomplete_details/reason")).unwrap_or("incomplete")
            } else {
                status
            };
            self.finish_reason = Some(reason.to_string());
        }
        if let Some(native) = non_empty_str(resp.get("native_finish_reason")) {
            self.native_finish_reason = Some(native.to_string());
        }
    }
}

fn non_empty_str(value: Option<&Value>) -> Option<&str> {
    value.and_then(Value::as_str).filter(|s| !s.is_empty())
}

/// Parses an OpenRouter Responses API error (`response.failed`, plain `error` event, or `error` object).
#[must_use]
pub fn parse_error_payload(root: &Value) -> Option<OrchError> {
    let event_type = non_empty_str(root.get("type"));
    if event_type == Some("error") {
        let code_str = non_empty_str(root.get("code"));
        let code_num = root.get("code").and_then(Value::as_i64);
        let message = non_empty_str(root.get("message")).unwrap_or("Upstream LLM error");
        if matches!(code_num, Some(429 | 402))
            || matches!(code_str, Some("rate_limit" | "insufficient_credits"))
        {
            return Some(OrchError::rate_limited(
                format!("Model provider rejected the request: {message}"),
                error_codes::RATE_LIMITED,
            ));
        }
        return Some(OrchError::upstream(format!("LLM stream error: {message}")));
    }

    let resp = root.get("response").unwrap_or(root);
    let err = resp
        .get("error")
        .filter(|v| !v.is_null())
        .or_else(|| root.get("error").filter(|v| !v.is_null()))?;
    let code_num = err.get("code").and_then(Value::as_i64);
    let code_str = non_empty_str(err.get("code"));
    let error_type = non_empty_str(resp.get("error_type"))
        .or_else(|| non_empty_str(err.pointer("/metadata/error_type")));
    let message = non_empty_str(err.get("message")).unwrap_or("Upstream LLM error");
    if matches!(code_num, Some(429 | 402))
        || matches!(code_str, Some("rate_limit" | "insufficient_credits"))
        || matches!(error_type, Some("rate_limit" | "insufficient_credits"))
    {
        return Some(OrchError::rate_limited(
            format!("Model provider rejected the request: {message}"),
            error_codes::RATE_LIMITED,
        ));
    }
    Some(OrchError::upstream(format!("LLM stream error: {message}")))
}
