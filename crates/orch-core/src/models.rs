pub use crate::wire::models::ModelInfo;
use rig::catalog::ModelSpec;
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
        let provider = ProviderId::catalog(rig::providers::openai::PROVIDER_NAME)?;
        let mut spec = ModelSpec::new(provider, self.id.to_string()).with_tools(true);
        spec.input.image = self.supports_images;
        if self.context_window > 0 {
            spec = spec.with_context_window(u32::try_from(self.context_window).unwrap_or(u32::MAX));
        }
        if self.max_tokens > 0 {
            spec = spec.with_max_output_tokens(u32::try_from(self.max_tokens).unwrap_or(u32::MAX));
        }
        Some(spec)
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

const THINKING_EFFORTS: &[&str] = &["minimal", "low", "medium", "high", "xhigh", "max"];

pub static MODELS: [StaticModelInfo; 1] = [StaticModelInfo {
    id: "muse-ember-1.0",
    name: "Swift",
    context_window: 200_000,
    max_tokens: 65_536,
    supports_images: true,
    thinking_efforts: THINKING_EFFORTS,
    rates: ModelRates {
        input_per_mtok: 5.0,
        output_per_mtok: 15.0,
    },
}];

pub fn resolve_static_model(id: &str) -> Option<&'static StaticModelInfo> {
    MODELS.iter().find(|m| m.id == id)
}

pub fn models_dto() -> Vec<ModelInfo> {
    MODELS.iter().map(StaticModelInfo::to_model_info).collect()
}

pub fn model_spec(model_id: &str) -> Option<ModelSpec> {
    resolve_static_model(model_id).and_then(StaticModelInfo::spec)
}
