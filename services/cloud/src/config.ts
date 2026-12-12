import { DEFAULT_WEB_APP_URL, E2B_IDLE_PAUSE_SECS, MONTHLY_BUDGET_USD } from "@orch/protocol";

export interface CloudConfig {
  port: number;
  allowedOrigins: string[];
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
  sentryDsn: string;
  wsTicketSecret: string;
  androidUpdateRepo: string;
  githubToken: string;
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
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer for environment variable: ${name}`);
  }
  return parsed;
}

function parseCsvList(raw: string): string[] {
  return raw
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

export function loadCloudConfig(): CloudConfig {
  const geminiApiKeys = parseCsvList(requiredEnv("GEMINI_API_KEYS"));
  if (geminiApiKeys.length === 0) {
    throw new Error("GEMINI_API_KEYS must contain at least one API key");
  }

  const configuredOrigins = parseCsvList(
    process.env.ALLOWED_ORIGINS?.trim() || "https://code.orch.live,https://orch.live,orch://app",
  );
  const allowedOrigins = Array.from(new Set([...configuredOrigins, "orch://app"]));
  if (allowedOrigins.length === 0) {
    throw new Error("ALLOWED_ORIGINS must contain at least one origin");
  }

  const budgetRaw = process.env.MONTHLY_BUDGET_USD?.trim();
  const monthlyBudgetUsd = budgetRaw ? Number.parseFloat(budgetRaw) : MONTHLY_BUDGET_USD;
  if (!Number.isFinite(monthlyBudgetUsd) || monthlyBudgetUsd <= 0) {
    throw new Error("Invalid positive number for environment variable: MONTHLY_BUDGET_USD");
  }

  return {
    port: optionalInt("PORT", 8080),
    allowedOrigins,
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
    sentryDsn: requiredEnv("SENTRY_DSN"),
    wsTicketSecret: requiredEnv("WS_TICKET_SECRET"),
    androidUpdateRepo: process.env.ORCH_ANDROID_UPDATE_REPO?.trim() || "sameer786ss/orch",
    githubToken: requiredEnv("GITHUB_TOKEN"),
    maxSandboxLeasesPerUser: optionalInt("MAX_SANDBOX_LEASES_PER_USER", 4),
    maxSandboxLeasesTotal: optionalInt("MAX_SANDBOX_LEASES_TOTAL", 32),
    e2bIdlePauseSecs: optionalInt("E2B_IDLE_PAUSE_SECS", E2B_IDLE_PAUSE_SECS),
    monthlyBudgetUsd,
  };
}
