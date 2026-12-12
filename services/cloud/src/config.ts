import { DEFAULT_WEB_APP_URL, E2B_IDLE_PAUSE_SECS, MONTHLY_BUDGET_USD } from "@orch/protocol";

export interface CloudConfig {
  port: number;
  vertexProjectId: string;
  firebaseApiKey: string;
  databaseUrl: string;
  nvidiaApiKey: string;
  tavilyApiKey: string;
  assemblyAiApiKey: string;
  e2bApiKey: string;
  e2bTemplateId: string;
  composioApiKey: string;
  composioCallbackUrl: string;
  geminiApiKeys: string[];
  sentryDsn: string | null;
  androidUpdateRepo: string | null;
  githubToken: string | null;
  maxSandboxLeasesPerUser: number;
  maxSandboxLeasesTotal: number;
  e2bIdlePauseSecs: number;
  monthlyBudgetUsd: number;
}

function requiredEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return val;
}

function optionalInt(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadCloudConfig(): CloudConfig {
  const geminiRaw = process.env.GEMINI_API_KEYS?.trim() || "";
  const geminiApiKeys = geminiRaw
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);

  return {
    port: optionalInt("PORT", 8080),
    vertexProjectId: requiredEnv("VERTEX_PROJECT_ID"),
    firebaseApiKey: requiredEnv("FIREBASE_API_KEY"),
    databaseUrl: requiredEnv("DATABASE_URL"),
    nvidiaApiKey: requiredEnv("NVIDIA_API_KEY"),
    tavilyApiKey: requiredEnv("TAVILY_API_KEY"),
    assemblyAiApiKey: requiredEnv("ASSEMBLYAI_API_KEY"),
    e2bApiKey: requiredEnv("E2B_API_KEY"),
    e2bTemplateId: process.env.E2B_TEMPLATE_ID?.trim() || "base",
    composioApiKey: requiredEnv("COMPOSIO_API_KEY"),
    composioCallbackUrl:
      process.env.COMPOSIO_CALLBACK_URL?.trim() || `${DEFAULT_WEB_APP_URL}/oauth/composio`,
    geminiApiKeys,
    sentryDsn: process.env.SENTRY_DSN?.trim() || null,
    androidUpdateRepo: process.env.ORCH_ANDROID_UPDATE_REPO?.trim() || "sameer786ss/orch",
    githubToken: process.env.GITHUB_TOKEN?.trim() || null,
    maxSandboxLeasesPerUser: optionalInt("MAX_SANDBOX_LEASES_PER_USER", 4),
    maxSandboxLeasesTotal: optionalInt("MAX_SANDBOX_LEASES_TOTAL", 32),
    e2bIdlePauseSecs: optionalInt("E2B_IDLE_PAUSE_SECS", E2B_IDLE_PAUSE_SECS),
    monthlyBudgetUsd: Number.parseFloat(
      process.env.MONTHLY_BUDGET_USD?.trim() || String(MONTHLY_BUDGET_USD),
    ) || MONTHLY_BUDGET_USD,
  };
}
