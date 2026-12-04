pub use crate::wire::models::ModelInfo;
use rig::catalog::{ModelSpec, ReasoningSupport};
use rig::completion::Effort;
use rig::providers::registry::ProviderId;

#[derive(Debug, Clone, Copy)]
pub struct ModelRates {
    pub input_per_mtok: f64,
    pub output_per_mtok: f64,
}

impl ModelRates {
    pub fn cost_usd(self, input_tokens: u64, output_tokens: u64) -> f64 {
        (input_tokens as f64 * self.input_per_mtok
            + output_tokens as f64 * self.output_per_mtok)
            / 1_000_000.0
    }
}

#[derive(Debug, Clone, Copy)]
pub struct StaticModelInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub context_window: u64,
    pub max_tokens: u64,
    pub supports_images: bool,
    pub thinking_efforts: &'static [&'static str],
    pub rates: ModelRates,
}

impl StaticModelInfo {
    pub fn spec(&self) -> Option<ModelSpec> {
        model_spec_with_limits(
            self.id,
            self.supports_images,
            self.context_window,
            self.max_tokens,
            self.thinking_efforts,
        )
    }

    pub fn to_model_info(&self) -> ModelInfo {
        ModelInfo {
            id: self.id.to_string(),
            name: self.name.to_string(),
            context_window: self.context_window,
            supports_images: self.supports_images,
            thinking_efforts: self.thinking_efforts.iter().map(|s| (*s).to_string()).collect(),
        }
    }
}

pub fn model_spec_from_info(model: &ModelInfo) -> Option<ModelSpec> {
    let max_tokens = resolve_static_model(&model.id).map_or(0, |m| m.max_tokens);
    let efforts: Vec<&str> = model.thinking_efforts.iter().map(String::as_str).collect();
    model_spec_with_limits(
        &model.id,
        model.supports_images,
        model.context_window,
        max_tokens,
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

pub const THINKING_EFFORTS: &[&str] = &["low", "medium", "high"];

pub static MODELS: [StaticModelInfo; 5] = [
    StaticModelInfo {
        id: "deepseek-ai/deepseek-v4.1-flash-1017-maas",
        name: "DeepSeek V4.1 Flash",
        context_window: 200_000,
        max_tokens: 65_536,
        supports_images: false,
        thinking_efforts: THINKING_EFFORTS,
        rates: ModelRates {
            input_per_mtok: 15.0,
            output_per_mtok: 25.0,
        },
    },
    StaticModelInfo {
        id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
        name: "Nemotron 3.5 Super VL",
        context_window: 262_144,
        max_tokens: 65_536,
        supports_images: true,
        thinking_efforts: THINKING_EFFORTS,
        rates: ModelRates {
            input_per_mtok: 5.0,
            output_per_mtok: 15.0,
        },
    },
    StaticModelInfo {
        id: "moonshotai/kimi-k3.1-pro",
        name: "Kimi K3.1 Pro",
        context_window: 1_048_576,
        max_tokens: 65_536,
        supports_images: true,
        thinking_efforts: THINKING_EFFORTS,
        rates: ModelRates {
            input_per_mtok: 5.0,
            output_per_mtok: 15.0,
        },
    },
    StaticModelInfo {
        id: "minimaxai/minimax-m3.1-flash",
        name: "MiniMax M3.1 Flash",
        context_window: 262_144,
        max_tokens: 65_536,
        supports_images: false,
        thinking_efforts: THINKING_EFFORTS,
        rates: ModelRates {
            input_per_mtok: 5.0,
            output_per_mtok: 15.0,
        },
    },
    StaticModelInfo {
        id: "mistralai/mistral-large-4-1t-a52b",
        name: "Mistral Large 4",
        context_window: 262_144,
        max_tokens: 65_536,
        supports_images: true,
        thinking_efforts: THINKING_EFFORTS,
        rates: ModelRates {
            input_per_mtok: 5.0,
            output_per_mtok: 15.0,
        },
    },
];

pub fn resolve_static_model(id: &str) -> Option<&'static StaticModelInfo> {
    MODELS.iter().find(|m| m.id == id)
}

pub fn models_dto() -> Vec<ModelInfo> {
    MODELS.iter().map(StaticModelInfo::to_model_info).collect()
}

pub fn model_spec(model_id: &str) -> Option<ModelSpec> {
    resolve_static_model(model_id).and_then(StaticModelInfo::spec)
}
