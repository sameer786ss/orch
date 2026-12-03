use rig::completion::PromptError;
use rig::error::{ErrorKind, ErrorReport, ProviderError};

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
        PromptError::Report(report) if report.provider_response_status() == Some(http::StatusCode::UNAUTHORIZED) => {
            "Authentication failed with the model provider. Please sign in again.".to_string()
        }
        PromptError::Report(report) if report.kind == ErrorKind::Timeout => {
            "The model provider did not respond in time. Please retry.".to_string()
        }
        PromptError::Report(report) => report.message.clone(),
        PromptError::Provider(provider) => ErrorReport::from(provider).message,
        other => other.to_string(),
    }
}
