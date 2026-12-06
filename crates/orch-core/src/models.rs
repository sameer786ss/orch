pub use crate::wire::models::ModelInfo;
use rig::catalog::{ModelSpec, ReasoningSupport};
use rig::completion::Effort;
use rig::providers::registry::ProviderId;

pub const DEFAULT_MAX_OUTPUT_TOKENS: u64 = 65_536;

pub fn model_spec_from_info(model: &ModelInfo) -> Option<ModelSpec> {
    let efforts: Vec<&str> = model.thinking_efforts.iter().map(String::as_str).collect();
    model_spec_with_limits(
        &model.id,
        model.supports_images,
        model.context_window,
        DEFAULT_MAX_OUTPUT_TOKENS,
        &efforts,
    )
}

fn effort_from_str(s: &str) -> Option<Effort> {
    match s.trim().to_ascii_lowercase().as_str() {
        "low" => Some(Effort::Low),
        "medium" => Some(Effort::Medium),
        "high" => Some(Effort::High),
        _ => None,
    }
}

fn model_spec_with_limits(
    id: &str,
    supports_images: bool,
    context_window: u64,
    max_tokens: u64,
    thinking_efforts: &[&str],
) -> Option<ModelSpec> {
    let provider = ProviderId::catalog(rig::providers::openai::PROVIDER_NAME)?;
    let mut spec = ModelSpec::new(provider, id.to_string()).with_tools(true);
    spec.input.image = supports_images;
    if context_window > 0 {
        spec = spec.with_context_window(u32::try_from(context_window).unwrap_or(u32::MAX));
    }
    if max_tokens > 0 {
        spec = spec.with_max_output_tokens(u32::try_from(max_tokens).unwrap_or(u32::MAX));
    }
    let levels: Vec<Effort> = thinking_efforts
        .iter()
        .filter_map(|e| effort_from_str(e))
        .collect();
    if !levels.is_empty() {
        let default = levels.first().copied();
        spec = spec.with_reasoning(ReasoningSupport::Listed {
            levels,
            budget: None,
            can_disable: false,
            default,
        });
    }
    Some(spec)
}

pub fn utility_model_spec(id: &str) -> Option<ModelSpec> {
    let provider = ProviderId::catalog(rig::providers::gemini::PROVIDER_NAME)?;
    Some(
        ModelSpec::new(provider, id.to_string())
            .with_context_window(1_048_576)
            .with_max_output_tokens(DEFAULT_MAX_OUTPUT_TOKENS as u32)
            .with_reasoning(ReasoningSupport::Listed {
                levels: vec![Effort::Minimal, Effort::Low, Effort::Medium, Effort::High],
                budget: None,
                can_disable: false,
                default: Some(Effort::Minimal),
            }),
    )
}
