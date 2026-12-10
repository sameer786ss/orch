use orch_core::models::ModelInfo;

const THINKING_EFFORTS: &[&str] = &["low", "medium", "high"];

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

const NVIDIA_ICON_URL: &str = "https://cdn.jsdelivr.net/npm/@lobehub/icons-static-svg/icons/nvidia-color.svg";

#[derive(Debug, Clone, Copy)]
pub struct ServerModelInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub icon_url: Option<&'static str>,
    pub context_window: u64,
    pub supports_images: bool,
    pub thinking_efforts: &'static [&'static str],
    pub rates: ModelRates,
}

impl ServerModelInfo {
    pub fn to_model_info(&self) -> ModelInfo {
        ModelInfo {
            id: self.id.to_string(),
            name: self.name.to_string(),
            context_window: self.context_window,
            supports_images: self.supports_images,
            thinking_efforts: self.thinking_efforts.iter().map(|s| (*s).to_string()).collect(),
            icon_url: self.icon_url.map(str::to_string),
        }
    }
}

pub static SERVER_MODELS: [ServerModelInfo; 3] = [
    ServerModelInfo {
        id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
        name: "Nemotron 3.5 Super VL",
        icon_url: Some(NVIDIA_ICON_URL),
        context_window: 262_144,
        supports_images: true,
        thinking_efforts: THINKING_EFFORTS,
        rates: ModelRates {
            input_per_mtok: 2.0,
            output_per_mtok: 8.0,
        },
    },
    ServerModelInfo {
        id: "nvidia/nemotron-3.5-lightning-30b-a3b",
        name: "Nemotron 3.5 Lightning",
        icon_url: Some(NVIDIA_ICON_URL),
        context_window: 1_048_576,
        supports_images: false,
        thinking_efforts: THINKING_EFFORTS,
        rates: ModelRates {
            input_per_mtok: 2.0,
            output_per_mtok: 8.0,
        },
    },
    ServerModelInfo {
        id: "nvidia/nemotron-3-ultra-550b-a55b",
        name: "Nemotron 3 Ultra",
        icon_url: Some(NVIDIA_ICON_URL),
        context_window: 1_048_576,
        supports_images: false,
        thinking_efforts: THINKING_EFFORTS,
        rates: ModelRates {
            input_per_mtok: 2.0,
            output_per_mtok: 8.0,
        },
    },
];

pub fn resolve_server_model(id: &str) -> Option<&'static ServerModelInfo> {
    SERVER_MODELS.iter().find(|m| m.id == id)
}

pub fn server_models_dto() -> Vec<ModelInfo> {
    SERVER_MODELS.iter().map(ServerModelInfo::to_model_info).collect()
}
