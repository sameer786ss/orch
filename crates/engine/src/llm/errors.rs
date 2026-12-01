use rig::completion::PromptError;
use rig::error::{ErrorReport, ProviderError};

pub fn is_context_overflow(error: &PromptError) -> bool {
    match error {
        PromptError::Report(report) => report.is_context_overflow(),
        PromptError::Provider(provider) => ErrorReport::from(provider).is_context_overflow(),
        _ => false,
    }
}

pub fn humanize_llm_error(error: &PromptError) -> String {
    if is_context_overflow(error) {
        return "The model's context window overflowed mid-run. The conversation will be compacted automatically before your next message is sent. If this keeps happening, try starting a new chat."
            .to_string();
    }
    match error {
        PromptError::Cancelled { reason, .. } => {
            if reason.is_empty() || reason == "cancelled" {
                "The run was cancelled.".to_string()
            } else {
                format!("The run was cancelled: {reason}")
            }
        }
        PromptError::MaxTurns { max_turns, .. } => format!("The agent reached the maximum turn limit of {max_turns}."),
        PromptError::UnknownToolCall { tool_name, .. } => format!("The model tried to call an unknown tool: `{tool_name}`."),
        PromptError::Memory { error, .. } => format!("Conversation storage error: {error}"),
        PromptError::Provider(ProviderError::InvalidAuthentication(_)) => {
            "Authentication failed with the model provider. Please sign in again.".to_string()
        }
        PromptError::Provider(ProviderError::CacheExpired { name, .. }) => {
            format!("The cached context `{name}` has expired or was deleted. Please retry.")
        }
        PromptError::Provider(ProviderError::Truncated) => {
            "The model response stream was interrupted before completion. Please retry.".to_string()
        }
        PromptError::Provider(ProviderError::Http(http_err)) => {
            let desc = http_err.to_string();
            if desc.to_lowercase().contains("timeout") {
                "The model provider did not respond in time. Please retry.".to_string()
            } else {
                format!("Network error: {desc}")
            }
        }
        PromptError::Provider(ProviderError::UnsupportedOption(opt)) => format!("Unsupported model parameter: {opt}"),
        _ => {
            if let Ok(Some(json)) = error.provider_response_json()
                && let Some(msg) = extract_json_error_message(&json)
            {
                return if error.provider_response_status() == Some(http::StatusCode::TOO_MANY_REQUESTS) {
                    format!("The model provider is rate limiting requests: {msg}")
                } else {
                    msg
                };
            }
            if let Some(status) = error.provider_response_status() {
                if status == http::StatusCode::TOO_MANY_REQUESTS {
                    return "The model provider is rate limiting requests. Please retry shortly.".to_string();
                } else if status == http::StatusCode::UNAUTHORIZED || status == http::StatusCode::FORBIDDEN {
                    return "Authentication failed with the model provider. Please sign in again.".to_string();
                } else if status.is_server_error() {
                    return "The model provider encountered an internal error. Please retry.".to_string();
                }
            }
            if let Some(body) = error.provider_response_body() {
                let trimmed = body.trim();
                if !trimmed.is_empty() && !trimmed.starts_with('{') {
                    return trimmed.to_string();
                }
            }
            match error {
                PromptError::Report(r) => r.message.clone(),
                PromptError::Provider(p) => ErrorReport::from(p).message,
                _ => error.to_string(),
            }
        }
    }
}

fn extract_json_error_message(val: &serde_json::Value) -> Option<String> {
    [
        val.get("error").and_then(|e| e.get("message")).and_then(|m| m.as_str()),
        val.get("error").and_then(|e| e.as_str()),
        val.get("message").and_then(|m| m.as_str()),
        val.get("detail").and_then(|m| m.as_str()),
    ]
    .into_iter()
    .flatten()
    .map(str::trim)
    .find(|msg| !msg.is_empty())
    .map(str::to_string)
}
