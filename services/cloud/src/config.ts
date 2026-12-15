export interface CloudConfig {
  port: number;
  vertexProjectId: string;
  databaseUrl: string;
  nvidiaApiKey: string;
  tavilyApiKey: string;
  assemblyAiApiKey: string;
  e2bApiKey: string;
  e2bTemplateId: string;
  composioApiKey: string;
  geminiApiKeys: string[];
  sentryDsn: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
  actionTokenSecret: string;
  maxSandboxLeasesPerUser: number;
  maxSandboxLeasesTotal: number;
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
  const vapidPrivateKey = requiredEnv("VAPID_PRIVATE_KEY");

  return {
    port: optionalInt("PORT", 8080),
    vertexProjectId: requiredEnv("VERTEX_PROJECT_ID"),
    databaseUrl: requiredEnv("DATABASE_URL"),
    nvidiaApiKey: requiredEnv("NVIDIA_API_KEY"),
    tavilyApiKey: requiredEnv("TAVILY_API_KEY"),
    assemblyAiApiKey: requiredEnv("ASSEMBLYAI_API_KEY"),
    e2bApiKey: requiredEnv("E2B_API_KEY"),
    e2bTemplateId: process.env.E2B_TEMPLATE_ID?.trim() || "claude",
    composioApiKey: requiredEnv("COMPOSIO_API_KEY"),
    geminiApiKeys,
    sentryDsn: requiredEnv("SENTRY_DSN"),
    vapidPublicKey: requiredEnv("VAPID_PUBLIC_KEY"),
    vapidPrivateKey,
    vapidSubject: process.env.VAPID_SUBJECT?.trim() || "mailto:sameer@orch.live",
    actionTokenSecret: process.env.ACTION_TOKEN_SECRET?.trim() || vapidPrivateKey,
    maxSandboxLeasesPerUser: optionalInt("MAX_SANDBOX_LEASES_PER_USER", 4),
    maxSandboxLeasesTotal: optionalInt("MAX_SANDBOX_LEASES_TOTAL", 32),
  };
}
