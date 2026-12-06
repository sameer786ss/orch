use rig::completion::PromptError;
use rig::error::{ErrorKind, ErrorReport, ProviderError};
use serde_json::Value;

pub fn is_context_overflow(error: &PromptError) -> bool {
    match error {
        PromptError::Report(report) => report.is_context_overflow(),
        PromptError::Provider(provider) => ErrorReport::from(provider).is_context_overflow(),
        _ => false,
    }
}

pub fn humanize_llm_error(error: &PromptError) -> String {
    if is_context_overflow(error) {
        return "The model's context window overflowed mid-run. The conversation will be compacted automatically before your next message is sent."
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
        PromptError::Provider(ProviderError::InvalidAuthentication(_)) => {
            "Authentication failed with the model provider. Please sign in again.".to_string()
        }
        PromptError::Report(report) => humanize_report(report),
        PromptError::Provider(provider) => humanize_report(&ErrorReport::from(provider)),
        other => extract_clean_message(&other.to_string())
            .unwrap_or_else(|| "The model request failed.".to_string()),
    }
}

fn humanize_report(report: &ErrorReport) -> String {
    if report.provider_response_status() == Some(http::StatusCode::UNAUTHORIZED) {
        return "Authentication failed with the model provider. Please sign in again.".to_string();
    }
    if report.kind == ErrorKind::Timeout {
        return "The model provider did not respond in time. Please retry.".to_string();
    }
    if let Ok(Some(json)) = report.provider_response_json()
        && let Some(msg) = extract_message_from_json(&json, 0)
    {
        return msg;
    }
    if let Some(body) = report.provider_response_body()
        && let Some(msg) = extract_clean_message(body)
    {
        return msg;
    }
    if let Some(msg) = extract_clean_message(&report.message) {
        return msg;
    }
    if report.provider_response_status() == Some(http::StatusCode::TOO_MANY_REQUESTS) {
        return "The model provider is temporarily rate limited. Please retry.".to_string();
    }
    "The model provider returned an error. Please retry.".to_string()
}

fn extract_message_from_json(value: &Value, depth: u8) -> Option<String> {
    if depth >= 4 {
        return None;
    }
    let candidates = [
        value.pointer("/error/message"),
        value.pointer("/0/error/message"),
        value.pointer("/error/detail"),
        value.get("error"),
        value.get("message"),
        value.get("detail"),
        value.pointer("/detail/message"),
    ];
    for candidate in candidates.into_iter().flatten() {
        if let Some(raw) = candidate.as_str()
            && let Some(msg) = clean_candidate(raw, depth + 1)
        {
            return Some(msg);
        }
    }
    None
}

fn extract_clean_message(raw: &str) -> Option<String> {
    clean_candidate(raw, 0)
}

fn clean_candidate(raw: &str, depth: u8) -> Option<String> {
    if depth >= 4 {
        return None;
    }
    let trimmed = strip_error_prefixes(raw.trim());
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        let parsed: Value = serde_json::from_str(trimmed).ok()?;
        return extract_message_from_json(&parsed, depth + 1);
    }
    if let Some(idx) = trimmed.find('{').or_else(|| trimmed.find('['))
        && let Ok(parsed) = serde_json::from_str::<Value>(&trimmed[idx..])
        && let Some(msg) = extract_message_from_json(&parsed, depth + 1)
    {
        return Some(msg);
    }
    Some(trimmed.to_string())
}

fn strip_error_prefixes(mut s: &str) -> &str {
    loop {
        let before = s;
        for prefix in [
            "ProviderResponseError:",
            "ProviderError:",
            "CompletionError:",
            "HttpError:",
        ] {
            if let Some(rest) = s.strip_prefix(prefix) {
                s = rest.trim_start();
            }
        }
        if let Some(after_status) = s.strip_prefix("status ") {
            let digits_end = after_status
                .bytes()
                .take_while(|b| b.is_ascii_digit())
                .count();
            if digits_end == 3
                && let Some(colon_idx) = after_status[digits_end..].find(':')
                && colon_idx <= 32
            {
                let rest = after_status[digits_end + colon_idx + 1..].trim_start();
                if !rest.is_empty() {
                    s = rest;
                }
            }
        }
        if s == before {
            return s;
        }
    }
}
