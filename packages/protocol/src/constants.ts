export const COMPACTION_THRESHOLD_RATIO = 0.80;
export const COMPACTION_THRESHOLD_PCT = 80;

export const MAX_ATTACHMENT_SOURCE_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENT_TOTAL_BYTES = 15 * 1024 * 1024;

export const MAX_DIR_ENTRIES = 5_000;
export const MAX_SEARCH_RESULTS = 200;
export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_WEB_SEARCH_RESULTS = 5;

export const STREAM_KEEPALIVE_SECS = 15;
export const COMMAND_FOREGROUND_TIMEOUT_MS = 30_000;
export const E2B_IDLE_PAUSE_SECS = 40;
export const MONTHLY_BUDGET_USD = 20;

export const CLOUD_DEFAULT_WORKSPACE = "cloud://default";
export const LOCAL_DEFAULT_WORKSPACE = "local://default";
export const CLOUD_WORKSPACE_PREFIX = "cloud://";
export const DEFAULT_WORKSPACE_LABEL = "Default";

export const DEFAULT_CLOUD_API_URL = "https://api.orch.live";
export const DEFAULT_WEB_APP_URL = "https://orch.live";
export const DEFAULT_APP_URL = "https://code.orch.live";

export const NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1";
export const GEMINI_OPENAI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
export const UTILITY_MODEL_ID = "gemini-3.5-flash-lite";

export const THINKING_LEVELS = ["low", "medium", "high"] as const;
export type CanonicalThinkingLevel = (typeof THINKING_LEVELS)[number];
export const DEFAULT_THINKING_LEVEL: CanonicalThinkingLevel = "medium";

export const RASTER_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "bmp",
  "ico",
  "tiff",
] as const;

export const VISION_MIME_TYPES = new Set<string>([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export const IMAGE_VIEWER_EXTENSIONS = [
  ...RASTER_EXTENSIONS,
  "heic",
  "heif",
  "avif",
  "svg",
] as const;

export const VIDEO_EXTENSIONS = ["mp4", "webm", "mov", "avi", "mkv", "m4v"] as const;
export const AUDIO_EXTENSIONS = ["mp3", "wav", "flac", "aac", "m4a", "opus"] as const;
export const MARKDOWN_EXTENSIONS = ["md", "markdown", "mdown", "mkdn", "mdx"] as const;
export const PDF_EXTENSIONS = ["pdf"] as const;
export const BINARY_EXTENSIONS = [
  "zip",
  "tar",
  "gz",
  "bz2",
  "7z",
  "rar",
  "wasm",
  "ttf",
  "otf",
  "woff",
  "woff2",
  "db",
  "sqlite",
  "sqlite3",
  "bin",
  "exe",
  "dll",
  "so",
  "dylib",
  "docx",
  "xlsx",
  "pptx",
] as const;

export const SKIP_DIRS = new Set<string>([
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
]);

export interface StaticModelDefinition {
  id: string;
  provider: string;
  name: string;
  reasoning: boolean;
  vision: boolean;
  contextWindow: number;
  maxTokens: number;
  thinkingLevels: readonly CanonicalThinkingLevel[];
  costInputPerM: number;
  costOutputPerM: number;
}

export const MODEL_CATALOG: readonly StaticModelDefinition[] = [
  {
    id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    provider: "nvidia",
    name: "Nemotron 3.5 Super VL 120B",
    reasoning: true,
    vision: true,
    contextWindow: 262_144,
    maxTokens: 32_768,
    thinkingLevels: THINKING_LEVELS,
    costInputPerM: 2.0,
    costOutputPerM: 8.0,
  },
  {
    id: "nvidia/nemotron-3.5-lightning-30b-a3b",
    provider: "nvidia",
    name: "Nemotron 3.5 Lightning 30B",
    reasoning: true,
    vision: false,
    contextWindow: 1_048_576,
    maxTokens: 32_768,
    thinkingLevels: THINKING_LEVELS,
    costInputPerM: 2.0,
    costOutputPerM: 8.0,
  },
  {
    id: "nvidia/nemotron-3-ultra-550b-a55b",
    provider: "nvidia",
    name: "Nemotron 3 Ultra 550B",
    reasoning: true,
    vision: false,
    contextWindow: 1_048_576,
    maxTokens: 32_768,
    thinkingLevels: THINKING_LEVELS,
    costInputPerM: 2.0,
    costOutputPerM: 8.0,
  },
] as const;

export const DEFAULT_MODEL_ID = MODEL_CATALOG[0]!.id;

export function findModelDefinition(modelId?: string | null): StaticModelDefinition {
  return MODEL_CATALOG.find((m) => m.id === modelId) ?? MODEL_CATALOG[0]!;
}

export function toModelOptionDtos() {
  return MODEL_CATALOG.map((m) => ({
    id: m.id,
    provider: m.provider,
    name: m.name,
    reasoning: m.reasoning,
    vision: m.vision,
    contextWindow: m.contextWindow,
    maxTokens: m.maxTokens,
    thinkingLevels: [...m.thinkingLevels],
  }));
}

export function isBilledModel(modelId?: string | null): boolean {
  return MODEL_CATALOG.some((m) => m.id === modelId);
}

export function getModelPricing(modelId?: string): {
  costInputPerM: number;
  costOutputPerM: number;
} {
  const model = MODEL_CATALOG.find((m) => m.id === modelId);
  if (!model) {
    return { costInputPerM: 0, costOutputPerM: 0 };
  }
  return {
    costInputPerM: model.costInputPerM,
    costOutputPerM: model.costOutputPerM,
  };
}

export function computeTurnCostUsd(
  modelId: string | undefined,
  inputTokens: number,
  outputTokens: number,
): number {
  const pricing = getModelPricing(modelId);
  return (
    (inputTokens / 1_000_000) * pricing.costInputPerM +
    (outputTokens / 1_000_000) * pricing.costOutputPerM
  );
}

export const ERROR_CODES = {
  UNAUTHENTICATED: "UNAUTHENTICATED",
  GOOGLE_ACCOUNT_REQUIRED: "GOOGLE_ACCOUNT_REQUIRED",
  PHONE_VERIFICATION_REQUIRED: "PHONE_VERIFICATION_REQUIRED",
  PHONE_ALREADY_USED: "PHONE_ALREADY_USED",
  BUDGET_EXCEEDED: "BUDGET_EXCEEDED",
  BAD_REQUEST: "BAD_REQUEST",
  NOT_FOUND: "NOT_FOUND",
  CONFLICT: "CONFLICT",
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
  UNAVAILABLE: "UNAVAILABLE",
  UPSTREAM_ERROR: "UPSTREAM_ERROR",
  INTERNAL_ERROR: "INTERNAL_ERROR",
} as const;
