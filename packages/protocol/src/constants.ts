export const COMPACTION_TRIGGER_PERCENT = 80;
export const COMPACTION_KEEP_RECENT_TOKENS = 24_000;

export const MAX_ATTACHMENT_SOURCE_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENT_TOTAL_BYTES = 25 * 1024 * 1024;

export const MAX_DIR_ENTRIES = 5_000;
export const MAX_SEARCH_RESULTS = 200;
export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;

export const STREAM_KEEPALIVE_SECS = 15;
export const E2B_IDLE_PAUSE_SECS = 40;
export const MONTHLY_BUDGET_USD = 20;

export const CLOUD_SCRATCH_WORKSPACE = "cloud://scratch";
export const LOCAL_SCRATCH_WORKSPACE = "local://scratch";
export const CLOUD_WORKSPACE_PREFIX = "cloud://";
export const DEFAULT_CLOUD_API_URL = "https://orchapi.duckdns.org";
export const DEFAULT_WEB_APP_URL = "https://orch.live";

export const NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1";
export const UTILITY_MODEL_ID = "gemini-3.5-flash-lite";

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

export const COMPOSIO_FEATURED_TOOLKITS = [
  "github",
  "slack",
  "gmail",
  "googledrive",
  "googlecalendar",
  "notion",
  "linear",
  "jira",
] as const;

export interface StaticModelDefinition {
  id: string;
  provider: string;
  name: string;
  reasoning: boolean;
  vision: boolean;
  contextWindow: number;
  maxTokens: number;
  thinkingLevels: readonly ("off" | "minimal" | "low" | "medium" | "high")[];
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
    thinkingLevels: ["off", "low", "medium", "high"],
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
    thinkingLevels: ["off", "low", "medium", "high"],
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
    thinkingLevels: ["off", "low", "medium", "high"],
    costInputPerM: 2.0,
    costOutputPerM: 8.0,
  },
] as const;

export const DEFAULT_MODEL_ID = MODEL_CATALOG[0]!.id;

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

export function getModelPricing(modelId?: string): {
  costInputPerM: number;
  costOutputPerM: number;
} {
  const model = MODEL_CATALOG.find((m) => m.id === modelId) ?? MODEL_CATALOG[0]!;
  return {
    costInputPerM: model.costInputPerM,
    costOutputPerM: model.costOutputPerM,
  };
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
