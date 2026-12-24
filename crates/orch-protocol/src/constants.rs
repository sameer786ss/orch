use crate::schemas::{ModelOptionDto, ThinkingLevel};

pub const ORCH_VERSION: &str = env!("CARGO_PKG_VERSION");

pub const COMPACTION_THRESHOLD_RATIO: f64 = 0.80;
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
pub const MAX_SEARCH_RESULTS: usize = 200;
pub const MAX_TEXT_FILE_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_WEB_SEARCH_RESULTS: usize = 5;

pub const STREAM_KEEPALIVE_SECS: u64 = 15;
pub const COMMAND_FOREGROUND_TIMEOUT_MS: u64 = 30_000;
pub const E2B_IDLE_PAUSE_SECS: u64 = 40;
pub const E2B_SANDBOX_SAFETY_TIMEOUT_SECS: u64 = 300;
pub const MONTHLY_BUDGET_USD: f64 = 20.0;

pub const CLOUD_DEFAULT_WORKSPACE: &str = "cloud://default";
pub const LOCAL_DEFAULT_WORKSPACE: &str = "local://default";
pub const CLOUD_WORKSPACE_PREFIX: &str = "cloud://";
pub const DEFAULT_WORKSPACE_LABEL: &str = "Default";

pub const DEFAULT_CLOUD_API_URL: &str = "https://api.orch.live";
pub const DEFAULT_WEB_APP_URL: &str = "https://orch.live";
pub const DEFAULT_APP_URL: &str = "https://code.orch.live";
pub const ALLOWED_CORS_ORIGINS: &[&str] = &[DEFAULT_APP_URL, DEFAULT_WEB_APP_URL];

pub const NVIDIA_BASE_URL: &str = "https://integrate.api.nvidia.com/v1";
pub const GEMINI_OPENAI_BASE_URL: &str = "https://generativelanguage.googleapis.com/v1beta/openai";
pub const UTILITY_MODEL_ID: &str = "gemini-3.5-flash-lite";

pub const THINKING_LEVELS: &[ThinkingLevel] = &[
    ThinkingLevel::Low,
    ThinkingLevel::Medium,
    ThinkingLevel::High,
];
pub const DEFAULT_THINKING_LEVEL: ThinkingLevel = ThinkingLevel::Medium;

pub const RASTER_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "tiff",
];

pub const VISION_MIME_TYPES: &[&str] = &[
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
];

pub const IMAGE_VIEWER_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "tiff", "heic", "heif", "avif", "svg",
];

pub const VIDEO_EXTENSIONS: &[&str] = &["mp4", "webm", "mov", "avi", "mkv", "m4v"];
pub const AUDIO_EXTENSIONS: &[&str] = &["mp3", "wav", "flac", "aac", "m4a", "opus"];
pub const MARKDOWN_EXTENSIONS: &[&str] = &["md", "markdown", "mdown", "mkdn", "mdx"];
pub const PDF_EXTENSIONS: &[&str] = &["pdf"];
pub const BINARY_EXTENSIONS: &[&str] = &[
    "zip", "tar", "gz", "tgz", "bz2", "xz", "zst", "7z", "rar", "wasm", "ttf", "otf", "woff",
    "woff2", "db", "sqlite", "sqlite3", "bin", "exe", "dll", "so", "dylib", "o", "a", "lib",
    "class", "jar", "war", "pyc", "pyo", "dmg", "iso", "apk", "ipa", "doc", "docx", "xls",
    "xlsx", "ppt", "pptx",
];

/// Canonical MIME overrides for source/config/script formats where OS or `mime_guess` maps collide.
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
    let lower = ext.to_ascii_lowercase();
    CODE_MIME_TYPES
        .iter()
        .find(|(k, _)| *k == lower)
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
];

#[must_use]
pub fn is_skip_dir(name: &str) -> bool {
    SKIP_DIRS.contains(&name)
}

#[derive(Debug, Clone, Copy)]
pub struct StaticModelDefinition {
    pub id: &'static str,
    pub provider: &'static str,
    pub name: &'static str,
    pub reasoning: bool,
    pub vision: bool,
    pub context_window: i64,
    pub max_tokens: i64,
    pub thinking_levels: &'static [ThinkingLevel],
    pub cost_input_per_m: f64,
    pub cost_output_per_m: f64,
}

pub const MODEL_CATALOG: &[StaticModelDefinition] = &[StaticModelDefinition {
    id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    provider: "nvidia",
    name: "Nemotron 3.5 Super VL 120B",
    reasoning: true,
    vision: true,
    context_window: 262_144,
    max_tokens: 32_768,
    thinking_levels: THINKING_LEVELS,
    cost_input_per_m: 2.0,
    cost_output_per_m: 8.0,
}];

pub const DEFAULT_MODEL_ID: &str = MODEL_CATALOG[0].id;

#[must_use]
pub fn is_valid_model_id(model_id: Option<&str>) -> bool {
    let Some(id) = model_id else { return false };
    MODEL_CATALOG.iter().any(|m| m.id == id)
}

#[must_use]
pub fn find_model_definition(model_id: &str) -> Option<&'static StaticModelDefinition> {
    MODEL_CATALOG.iter().find(|m| m.id == model_id)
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
            vision: m.vision,
            context_window: m.context_window,
            max_tokens: m.max_tokens,
            thinking_levels: m.thinking_levels.to_vec(),
        })
        .collect()
}

#[must_use]
pub fn is_billed_model(model_id: Option<&str>) -> bool {
    is_valid_model_id(model_id)
}

#[must_use]
pub fn get_model_pricing(model_id: Option<&str>) -> (f64, f64) {
    let Some(model) = model_id.and_then(find_model_definition) else {
        return (0.0, 0.0);
    };
    (model.cost_input_per_m, model.cost_output_per_m)
}

#[must_use]
pub fn compute_turn_cost_usd(model_id: Option<&str>, input_tokens: i64, output_tokens: i64) -> f64 {
    let (cost_in, cost_out) = get_model_pricing(model_id);
    (input_tokens as f64 / 1_000_000.0) * cost_in
        + (output_tokens as f64 / 1_000_000.0) * cost_out
}

pub mod error_codes {
    pub const UNAUTHENTICATED: &str = "UNAUTHENTICATED";
    pub const GOOGLE_ACCOUNT_REQUIRED: &str = "GOOGLE_ACCOUNT_REQUIRED";
    pub const PHONE_VERIFICATION_REQUIRED: &str = "PHONE_VERIFICATION_REQUIRED";
    pub const PHONE_ALREADY_USED: &str = "PHONE_ALREADY_USED";
    pub const BUDGET_EXCEEDED: &str = "BUDGET_EXCEEDED";
    pub const BAD_REQUEST: &str = "BAD_REQUEST";
    pub const NOT_FOUND: &str = "NOT_FOUND";
    pub const CONFLICT: &str = "CONFLICT";
    pub const PAYLOAD_TOO_LARGE: &str = "PAYLOAD_TOO_LARGE";
    pub const UNAVAILABLE: &str = "UNAVAILABLE";
    pub const UPSTREAM_ERROR: &str = "UPSTREAM_ERROR";
    pub const INTERNAL_ERROR: &str = "INTERNAL_ERROR";

    pub const ALL: &[(&str, &str)] = &[
        ("UNAUTHENTICATED", UNAUTHENTICATED),
        ("GOOGLE_ACCOUNT_REQUIRED", GOOGLE_ACCOUNT_REQUIRED),
        ("PHONE_VERIFICATION_REQUIRED", PHONE_VERIFICATION_REQUIRED),
        ("PHONE_ALREADY_USED", PHONE_ALREADY_USED),
        ("BUDGET_EXCEEDED", BUDGET_EXCEEDED),
        ("BAD_REQUEST", BAD_REQUEST),
        ("NOT_FOUND", NOT_FOUND),
        ("CONFLICT", CONFLICT),
        ("PAYLOAD_TOO_LARGE", PAYLOAD_TOO_LARGE),
        ("UNAVAILABLE", UNAVAILABLE),
        ("UPSTREAM_ERROR", UPSTREAM_ERROR),
        ("INTERNAL_ERROR", INTERNAL_ERROR),
    ];
}
