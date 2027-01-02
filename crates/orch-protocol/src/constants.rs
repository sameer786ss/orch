use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::schemas::{ClientLimitsDto, ModelModalitiesDto, ModelOptionDto, ThinkingLevel};

pub const ORCH_VERSION: &str = env!("CARGO_PKG_VERSION");

pub const COMPACTION_THRESHOLD_PCT: i64 = 80;

pub const MAX_ATTACHMENT_SOURCE_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_ATTACHMENT_TOTAL_BYTES: usize = 15 * 1024 * 1024;
pub const MAX_ATTACHMENT_COUNT: usize = 20;
pub const MAX_ATTACHMENT_DATA_URL_CHARS: usize =
    (MAX_ATTACHMENT_SOURCE_BYTES * 4).div_ceil(3) + 256;

pub const TERMINAL_MIN_COLS: u16 = 20;
pub const TERMINAL_MAX_COLS: u16 = 240;
pub const TERMINAL_MIN_ROWS: u16 = 10;
pub const TERMINAL_MAX_ROWS: u16 = 100;

pub const MAX_DIR_ENTRIES: usize = 5_000;
pub const MAX_TOOL_DIR_ENTRIES: usize = 500;
pub const MAX_SEARCH_RESULTS: usize = 200;
pub const MAX_TEXT_FILE_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_WEB_SEARCH_RESULTS: usize = 5;

pub const STREAM_KEEPALIVE_SECS: u64 = 15;
pub const COMMAND_FOREGROUND_TIMEOUT_MS: u64 = 30_000;
pub const E2B_IDLE_PAUSE_SECS: u64 = 40;
pub const E2B_SANDBOX_SAFETY_TIMEOUT_SECS: u64 = 300;

pub const MONTHLY_BUDGET_MICRO_USD: i64 = 20_000_000;

pub const CLOUD_WORKSPACE_ROOT: &str = "/home/user/workspace";
pub const CLOUD_DEFAULT_WORKSPACE: &str = "cloud://default";
pub const LOCAL_DEFAULT_WORKSPACE: &str = "local://default";
pub const CLOUD_WORKSPACE_PREFIX: &str = "cloud://";
pub const DEFAULT_WORKSPACE_LABEL: &str = "Default";
pub const DEFAULT_THREAD_TITLE: &str = "New conversation";

pub const DEFAULT_CLOUD_API_URL: &str = "https://api.orch.live";
pub const DEFAULT_WEB_APP_URL: &str = "https://orch.live";
pub const DEFAULT_APP_URL: &str = "https://code.orch.live";
pub const ALLOWED_CORS_ORIGINS: &[&str] = &[DEFAULT_APP_URL, DEFAULT_WEB_APP_URL];
pub const DESKTOP_WEBVIEW_ORIGINS: &[&str] = &[
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
];

pub const OPENROUTER_BASE_URL: &str = "https://openrouter.ai/api/v1";

pub const UTILITY_MODEL_ID: &str = "google/gemini-3.5-flash-lite";
pub const UTILITY_MODEL_PROVIDER: &str = "google-ai-studio";
pub const UTILITY_MODEL_MAX_TOKENS: i64 = 8_192;
pub const UTILITY_COST_INPUT_MICRO_PER_M: i64 = 100_000;
pub const UTILITY_COST_OUTPUT_MICRO_PER_M: i64 = 400_000;

pub const THINKING_LEVELS: &[ThinkingLevel] = &[
    ThinkingLevel::Low,
    ThinkingLevel::Medium,
    ThinkingLevel::High,
];
pub const DEFAULT_THINKING_LEVEL: ThinkingLevel = ThinkingLevel::Medium;

pub const IMAGE_ATTACHMENT_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif"];
pub const VISION_MIME_TYPES: &[&str] = &["image/png", "image/jpeg", "image/webp", "image/gif"];
pub const FILE_ATTACHMENT_MIME_TYPES: &[&str] = &["application/pdf"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttachmentModality {
    Text,
    Image,
    File,
}

#[must_use]
pub fn canonical_mime_essence(mime_type: &str) -> String {
    let raw = mime_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match raw.as_str() {
        "image/jpg" => "image/jpeg".to_string(),
        _ => raw,
    }
}

#[must_use]
pub fn is_vision_mime(mime_type: &str) -> bool {
    let essence = canonical_mime_essence(mime_type);
    VISION_MIME_TYPES.contains(&essence.as_str())
}

#[must_use]
pub fn is_pdf_mime(mime_type: &str) -> bool {
    let essence = canonical_mime_essence(mime_type);
    FILE_ATTACHMENT_MIME_TYPES.contains(&essence.as_str())
}

#[must_use]
pub fn is_text_attachment_mime(mime_type: &str) -> bool {
    let essence = canonical_mime_essence(mime_type);
    essence.starts_with("text/")
        || matches!(
            essence.as_str(),
            "application/json"
                | "application/yaml"
                | "application/toml"
                | "application/xml"
                | "application/sql"
                | "application/graphql"
                | "application/x-ndjson"
                | "image/svg+xml"
        )
}

#[must_use]
pub fn classify_attachment_modality(name: &str, mime_type: &str) -> Option<AttachmentModality> {
    let resolved = crate::view::resolve_file_mime(
        name,
        (!mime_type.trim().is_empty()).then_some(mime_type),
    );
    if is_vision_mime(&resolved) {
        return Some(AttachmentModality::Image);
    }
    if is_pdf_mime(&resolved) {
        return Some(AttachmentModality::File);
    }
    if is_text_attachment_mime(&resolved) {
        return Some(AttachmentModality::Text);
    }
    None
}

pub fn check_attachment_modality_for_model(
    name: &str,
    mime_type: &str,
    modalities: ModelModalitiesDto,
) -> Result<AttachmentModality, &'static str> {
    match classify_attachment_modality(name, mime_type) {
        Some(AttachmentModality::Text) => Ok(AttachmentModality::Text),
        Some(AttachmentModality::Image) => modalities
            .image
            .then_some(AttachmentModality::Image)
            .ok_or("The selected model does not support image attachments."),
        Some(AttachmentModality::File) => modalities
            .file
            .then_some(AttachmentModality::File)
            .ok_or("The selected model does not support PDF attachments."),
        None => Err("Unsupported attachment type."),
    }
}

pub const IMAGE_VIEWER_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "tiff", "heic", "heif", "avif", "svg",
];

pub const VIDEO_EXTENSIONS: &[&str] = &["mp4", "webm", "mov", "avi", "mkv", "m4v", "mpeg", "mpg"];
pub const AUDIO_EXTENSIONS: &[&str] = &["mp3", "wav", "flac", "aac", "m4a", "opus"];
pub const MARKDOWN_EXTENSIONS: &[&str] = &["md", "markdown", "mdown", "mkdn", "mdx"];
pub const PDF_EXTENSIONS: &[&str] = &["pdf"];
pub const BINARY_EXTENSIONS: &[&str] = &[
    "zip", "tar", "gz", "tgz", "bz2", "xz", "zst", "7z", "rar", "wasm", "ttf", "otf", "woff",
    "woff2", "db", "sqlite", "sqlite3", "bin", "exe", "dll", "so", "dylib", "o", "a", "lib",
    "class", "jar", "war", "pyc", "pyo", "dmg", "iso", "apk", "ipa", "doc", "docx", "xls",
    "xlsx", "ppt", "pptx",
];

pub const CODE_MIME_TYPES: &[(&str, &str)] = &[
    ("ts", "text/typescript"),
    ("tsx", "text/tsx"),
    ("mts", "text/typescript"),
    ("cts", "text/typescript"),
    ("js", "text/javascript"),
    ("jsx", "text/jsx"),
    ("mjs", "text/javascript"),
    ("cjs", "text/javascript"),
    ("html", "text/html"),
    ("htm", "text/html"),
    ("css", "text/css"),
    ("scss", "text/x-scss"),
    ("sass", "text/x-sass"),
    ("less", "text/x-less"),
    ("styl", "text/plain"),
    ("pcss", "text/css"),
    ("vue", "text/plain"),
    ("svelte", "text/plain"),
    ("astro", "text/plain"),
    ("json", "application/json"),
    ("jsonc", "application/json"),
    ("json5", "application/json"),
    ("jsonl", "application/x-ndjson"),
    ("ndjson", "application/x-ndjson"),
    ("yaml", "application/yaml"),
    ("yml", "application/yaml"),
    ("toml", "application/toml"),
    ("xml", "application/xml"),
    ("xsl", "application/xml"),
    ("xslt", "application/xml"),
    ("xsd", "application/xml"),
    ("plist", "application/xml"),
    ("csproj", "application/xml"),
    ("fsproj", "application/xml"),
    ("vbproj", "application/xml"),
    ("props", "application/xml"),
    ("targets", "application/xml"),
    ("xcconfig", "text/plain"),
    ("pbxproj", "text/plain"),
    ("csv", "text/csv"),
    ("tsv", "text/tab-separated-values"),
    ("ini", "text/plain"),
    ("cfg", "text/plain"),
    ("conf", "text/plain"),
    ("cnf", "text/plain"),
    ("env", "text/plain"),
    ("properties", "text/plain"),
    ("lock", "text/plain"),
    ("log", "text/plain"),
    ("txt", "text/plain"),
    ("text", "text/plain"),
    ("diff", "text/x-diff"),
    ("patch", "text/x-diff"),
    ("sh", "text/x-shellscript"),
    ("bash", "text/x-shellscript"),
    ("zsh", "text/x-shellscript"),
    ("fish", "text/x-shellscript"),
    ("csh", "text/x-shellscript"),
    ("ksh", "text/x-shellscript"),
    ("ash", "text/x-shellscript"),
    ("dash", "text/x-shellscript"),
    ("ps1", "text/plain"),
    ("psm1", "text/plain"),
    ("psd1", "text/plain"),
    ("bat", "text/plain"),
    ("cmd", "text/plain"),
    ("awk", "text/plain"),
    ("sed", "text/plain"),
    ("py", "text/x-python"),
    ("pyi", "text/x-python"),
    ("pyw", "text/x-python"),
    ("pyx", "text/x-python"),
    ("pxd", "text/x-python"),
    ("rb", "text/x-ruby"),
    ("erb", "text/plain"),
    ("rake", "text/x-ruby"),
    ("gemspec", "text/x-ruby"),
    ("ru", "text/x-ruby"),
    ("go", "text/x-go"),
    ("mod", "text/plain"),
    ("sum", "text/plain"),
    ("work", "text/plain"),
    ("rs", "text/x-rust"),
    ("ron", "text/plain"),
    ("java", "text/x-java-source"),
    ("kt", "text/x-kotlin"),
    ("kts", "text/x-kotlin"),
    ("scala", "text/x-scala"),
    ("sc", "text/x-scala"),
    ("sbt", "text/x-scala"),
    ("groovy", "text/x-groovy"),
    ("gradle", "text/x-groovy"),
    ("clj", "text/x-clojure"),
    ("cljs", "text/x-clojure"),
    ("cljc", "text/x-clojure"),
    ("edn", "text/plain"),
    ("c", "text/x-c"),
    ("h", "text/x-c"),
    ("cc", "text/x-c++"),
    ("cpp", "text/x-c++"),
    ("cxx", "text/x-c++"),
    ("hh", "text/x-c++"),
    ("hpp", "text/x-c++"),
    ("hxx", "text/x-c++"),
    ("inl", "text/x-c++"),
    ("ipp", "text/x-c++"),
    ("m", "text/x-objectivec"),
    ("mm", "text/x-objectivec"),
    ("swift", "text/x-swift"),
    ("cs", "text/x-csharp"),
    ("csx", "text/x-csharp"),
    ("fs", "text/plain"),
    ("fsi", "text/plain"),
    ("fsx", "text/plain"),
    ("vb", "text/plain"),
    ("php", "text/x-php"),
    ("phtml", "text/x-php"),
    ("pl", "text/x-perl"),
    ("pm", "text/x-perl"),
    ("pod", "text/plain"),
    ("r", "text/x-r"),
    ("rmd", "text/markdown"),
    ("jl", "text/plain"),
    ("lua", "text/x-lua"),
    ("dart", "text/x-dart"),
    ("ex", "text/x-elixir"),
    ("exs", "text/x-elixir"),
    ("eex", "text/plain"),
    ("heex", "text/plain"),
    ("erl", "text/x-erlang"),
    ("hrl", "text/x-erlang"),
    ("hs", "text/x-haskell"),
    ("lhs", "text/x-haskell"),
    ("ml", "text/x-ocaml"),
    ("mli", "text/x-ocaml"),
    ("elm", "text/plain"),
    ("purs", "text/plain"),
    ("zig", "text/plain"),
    ("nim", "text/plain"),
    ("nims", "text/plain"),
    ("cr", "text/plain"),
    ("v", "text/plain"),
    ("sv", "text/plain"),
    ("svh", "text/plain"),
    ("vhd", "text/plain"),
    ("vhdl", "text/plain"),
    ("sol", "text/plain"),
    ("move", "text/plain"),
    ("cairo", "text/plain"),
    ("wgsl", "text/plain"),
    ("glsl", "text/plain"),
    ("vert", "text/plain"),
    ("frag", "text/plain"),
    ("hlsl", "text/plain"),
    ("metal", "text/plain"),
    ("sql", "application/sql"),
    ("ddl", "application/sql"),
    ("dml", "application/sql"),
    ("prisma", "text/plain"),
    ("graphql", "application/graphql"),
    ("gql", "application/graphql"),
    ("proto", "text/plain"),
    ("tf", "text/plain"),
    ("tfvars", "text/plain"),
    ("hcl", "text/plain"),
    ("nix", "text/plain"),
    ("cmake", "text/plain"),
    ("mk", "text/plain"),
    ("bicep", "text/plain"),
    ("cue", "text/plain"),
    ("dhall", "text/plain"),
    ("tex", "text/x-tex"),
    ("latex", "text/x-tex"),
    ("ltx", "text/x-tex"),
    ("bib", "text/x-bibtex"),
    ("sty", "text/plain"),
    ("cls", "text/plain"),
    ("typ", "text/plain"),
    ("tcl", "text/x-tcl"),
    ("org", "text/plain"),
    ("rst", "text/x-rst"),
    ("adoc", "text/asciidoc"),
    ("asciidoc", "text/asciidoc"),
];

#[must_use]
pub fn code_mime_type(ext: &str) -> Option<&'static str> {
    CODE_MIME_TYPES
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(ext))
        .map(|(_, v)| *v)
}

#[must_use]
pub fn is_text_extension(ext: &str) -> bool {
    code_mime_type(ext).is_some()
}

pub const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".turbo",
    "__pycache__",
    ".venv",
    "venv",
    ".gradle",
    ".pnpm-store",
    ".nuxt",
    ".cache",
    ".parcel-cache",
    ".vite",
    "coverage",
    "Pods",
    "DerivedData",
];

#[derive(Debug, Clone, Copy)]
pub struct StaticModelDefinition {
    pub id: &'static str,
    pub provider: &'static str,
    pub name: &'static str,
    pub reasoning: bool,
    pub modalities: ModelModalitiesDto,
    pub structured_outputs: bool,
    pub context_window: i64,
    pub max_tokens: i64,
    pub thinking_levels: &'static [ThinkingLevel],
    pub cost_input_micro_per_m: i64,
    pub cost_output_micro_per_m: i64,
}

pub const MODEL_CATALOG: &[StaticModelDefinition] = &[
    StaticModelDefinition {
        id: "nvidia/nemotron-3.5-super-vl:free",
        provider: "nvidia",
        name: "Nemotron 3.5 Super VL 120B",
        reasoning: true,
        modalities: ModelModalitiesDto {
            image: true,
            file: false,
        },
        structured_outputs: true,
        context_window: 1_048_576,
        max_tokens: 32_768,
        thinking_levels: THINKING_LEVELS,
        cost_input_micro_per_m: 1_000_000,
        cost_output_micro_per_m: 8_000_000,
    },
    StaticModelDefinition {
        id: "meta/muse-ember-1.1",
        provider: "google-vertex",
        name: "Muse Ember 1.1",
        reasoning: true,
        modalities: ModelModalitiesDto {
            image: true,
            file: false,
        },
        structured_outputs: true,
        context_window: 1_048_576,
        max_tokens: 32_768,
        thinking_levels: THINKING_LEVELS,
        cost_input_micro_per_m: 2_000_000,
        cost_output_micro_per_m: 8_000_000,
    },
    StaticModelDefinition {
        id: "z-ai/glm-4.7-flash",
        provider: "z-ai",
        name: "GLM 4.7 Flash",
        reasoning: true,
        modalities: ModelModalitiesDto {
            image: false,
            file: false,
        },
        structured_outputs: true,
        context_window: 131_072,
        max_tokens: 117_964,
        thinking_levels: THINKING_LEVELS,
        cost_input_micro_per_m: 60_500,
        cost_output_micro_per_m: 400_000,
    },
];

pub const DEFAULT_MODEL_ID: &str = MODEL_CATALOG[0].id;

#[must_use]
pub fn find_model_definition(model_id: &str) -> Option<&'static StaticModelDefinition> {
    MODEL_CATALOG.iter().find(|m| m.id == model_id)
}

#[must_use]
pub fn is_valid_model_id(model_id: &str) -> bool {
    find_model_definition(model_id).is_some()
}

#[must_use]
pub fn to_model_option_dtos() -> Vec<ModelOptionDto> {
    MODEL_CATALOG
        .iter()
        .map(|m| ModelOptionDto {
            id: m.id.to_string(),
            provider: m.provider.to_string(),
            name: m.name.to_string(),
            reasoning: m.reasoning,
            modalities: m.modalities,
            structured_outputs: m.structured_outputs,
            context_window: m.context_window,
            max_tokens: m.max_tokens,
            thinking_levels: m.thinking_levels.to_vec(),
        })
        .collect()
}

#[must_use]
pub fn all_text_attachment_extensions() -> Vec<String> {
    MARKDOWN_EXTENSIONS
        .iter()
        .copied()
        .chain(CODE_MIME_TYPES.iter().map(|(ext, _)| *ext))
        .map(str::to_string)
        .collect()
}

#[must_use]
pub fn client_limits_dto() -> ClientLimitsDto {
    ClientLimitsDto {
        max_attachment_total_bytes: MAX_ATTACHMENT_TOTAL_BYTES as i64,
        max_attachment_file_bytes: MAX_ATTACHMENT_SOURCE_BYTES as i64,
        max_text_attachment_bytes: MAX_TEXT_FILE_BYTES as i64,
        max_attachment_count: MAX_ATTACHMENT_COUNT as i64,
        image_extensions: IMAGE_ATTACHMENT_EXTENSIONS.iter().map(|s| (*s).to_string()).collect(),
        file_extensions: PDF_EXTENSIONS.iter().map(|s| (*s).to_string()).collect(),
        text_extensions: all_text_attachment_extensions(),
    }
}

#[must_use]
pub fn model_pricing_micro(model_id: &str) -> Option<(i64, i64)> {
    if model_id == UTILITY_MODEL_ID {
        return Some((UTILITY_COST_INPUT_MICRO_PER_M, UTILITY_COST_OUTPUT_MICRO_PER_M));
    }
    find_model_definition(model_id).map(|m| (m.cost_input_micro_per_m, m.cost_output_micro_per_m))
}

#[must_use]
pub fn turn_cost_micro_usd(model_id: &str, input_tokens: i64, output_tokens: i64) -> i64 {
    let Some((cost_in, cost_out)) = model_pricing_micro(model_id) else {
        return 0;
    };
    let total = i128::from(input_tokens.max(0)) * i128::from(cost_in)
        + i128::from(output_tokens.max(0)) * i128::from(cost_out);
    i64::try_from((total + 999_999) / 1_000_000).unwrap_or(i64::MAX)
}

#[must_use]
pub fn estimate_tokens(chars: usize) -> i64 {
    i64::try_from(chars.div_ceil(4)).unwrap_or(i64::MAX)
}

pub mod error_codes {
    pub const UNAUTHENTICATED: &str = "UNAUTHENTICATED";
    pub const FORBIDDEN: &str = "FORBIDDEN";
    pub const GOOGLE_ACCOUNT_REQUIRED: &str = "GOOGLE_ACCOUNT_REQUIRED";
    pub const PHONE_VERIFICATION_REQUIRED: &str = "PHONE_VERIFICATION_REQUIRED";
    pub const PHONE_ALREADY_USED: &str = "PHONE_ALREADY_USED";
    pub const BUDGET_EXCEEDED: &str = "BUDGET_EXCEEDED";
    pub const RATE_LIMITED: &str = "RATE_LIMITED";
    pub const BAD_REQUEST: &str = "BAD_REQUEST";
    pub const NOT_FOUND: &str = "NOT_FOUND";
    pub const CONFLICT: &str = "CONFLICT";
    pub const PAYLOAD_TOO_LARGE: &str = "PAYLOAD_TOO_LARGE";
    pub const UNAVAILABLE: &str = "UNAVAILABLE";
    pub const UPSTREAM_ERROR: &str = "UPSTREAM_ERROR";
    pub const INTERNAL_ERROR: &str = "INTERNAL_ERROR";

    pub const ALL: &[&str] = &[
        UNAUTHENTICATED,
        FORBIDDEN,
        GOOGLE_ACCOUNT_REQUIRED,
        PHONE_VERIFICATION_REQUIRED,
        PHONE_ALREADY_USED,
        BUDGET_EXCEEDED,
        RATE_LIMITED,
        BAD_REQUEST,
        NOT_FOUND,
        CONFLICT,
        PAYLOAD_TOO_LARGE,
        UNAVAILABLE,
        UPSTREAM_ERROR,
        INTERNAL_ERROR,
    ];

    #[must_use]
    pub fn lookup(code: &str) -> Option<&'static str> {
        ALL.iter().copied().find(|c| *c == code)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientConstantsDto {
    pub orch_version: String,
    pub compaction_threshold_pct: i64,
    pub attachment_limits: ClientLimitsDto,
    pub terminal_min_cols: i32,
    pub terminal_max_cols: i32,
    pub terminal_min_rows: i32,
    pub terminal_max_rows: i32,
    pub cloud_workspace_root: String,
    pub cloud_default_workspace: String,
    pub local_default_workspace: String,
    pub cloud_workspace_prefix: String,
    pub default_workspace_label: String,
    pub default_thread_title: String,
    pub default_cloud_api_url: String,
    pub default_web_app_url: String,
    pub default_app_url: String,
    pub default_model_id: String,
    pub default_thinking_level: ThinkingLevel,
    pub image_viewer_extensions: Vec<String>,
    pub video_extensions: Vec<String>,
    pub audio_extensions: Vec<String>,
    pub markdown_extensions: Vec<String>,
    pub pdf_extensions: Vec<String>,
    pub binary_extensions: Vec<String>,
    pub text_extensions: Vec<String>,
    pub code_mime_types: BTreeMap<String, String>,
    pub model_catalog: Vec<ModelOptionDto>,
}

#[must_use]
pub fn client_constants_dto() -> ClientConstantsDto {
    ClientConstantsDto {
        orch_version: ORCH_VERSION.to_string(),
        compaction_threshold_pct: COMPACTION_THRESHOLD_PCT,
        attachment_limits: client_limits_dto(),
        terminal_min_cols: i32::from(TERMINAL_MIN_COLS),
        terminal_max_cols: i32::from(TERMINAL_MAX_COLS),
        terminal_min_rows: i32::from(TERMINAL_MIN_ROWS),
        terminal_max_rows: i32::from(TERMINAL_MAX_ROWS),
        cloud_workspace_root: CLOUD_WORKSPACE_ROOT.to_string(),
        cloud_default_workspace: CLOUD_DEFAULT_WORKSPACE.to_string(),
        local_default_workspace: LOCAL_DEFAULT_WORKSPACE.to_string(),
        cloud_workspace_prefix: CLOUD_WORKSPACE_PREFIX.to_string(),
        default_workspace_label: DEFAULT_WORKSPACE_LABEL.to_string(),
        default_thread_title: DEFAULT_THREAD_TITLE.to_string(),
        default_cloud_api_url: DEFAULT_CLOUD_API_URL.to_string(),
        default_web_app_url: DEFAULT_WEB_APP_URL.to_string(),
        default_app_url: DEFAULT_APP_URL.to_string(),
        default_model_id: DEFAULT_MODEL_ID.to_string(),
        default_thinking_level: DEFAULT_THINKING_LEVEL,
        image_viewer_extensions: IMAGE_VIEWER_EXTENSIONS
            .iter()
            .map(|s| (*s).to_string())
            .collect(),
        video_extensions: VIDEO_EXTENSIONS.iter().map(|s| (*s).to_string()).collect(),
        audio_extensions: AUDIO_EXTENSIONS.iter().map(|s| (*s).to_string()).collect(),
        markdown_extensions: MARKDOWN_EXTENSIONS.iter().map(|s| (*s).to_string()).collect(),
        pdf_extensions: PDF_EXTENSIONS.iter().map(|s| (*s).to_string()).collect(),
        binary_extensions: BINARY_EXTENSIONS.iter().map(|s| (*s).to_string()).collect(),
        text_extensions: CODE_MIME_TYPES.iter().map(|(ext, _)| (*ext).to_string()).collect(),
        code_mime_types: CODE_MIME_TYPES
            .iter()
            .map(|(ext, mime)| ((*ext).to_string(), (*mime).to_string()))
            .collect(),
        model_catalog: to_model_option_dtos(),
    }
}
