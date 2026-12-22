import * as Sentry from "@sentry/react-native";
import type { Breadcrumb, ErrorEvent, SeverityLevel } from "@sentry/react-native";
import { ENV } from "../config/env";

const SECRET_QUERY_REGEX =
  /(^|[?&;\s"',])(ticket|token|code|code_verifier|code_challenge|refresh_token|access_token|id_token|api_key|apikey|secret|password|state|actionToken|fcmToken)=[^&\s"',;}\])]+/gi;
const BEARER_REGEX = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SENSITIVE_KEY_TOKENS = [
  "authorization",
  "cookie",
  "token",
  "secret",
  "password",
  "ticket",
  "verifier",
  "challenge",
  "api_key",
  "apikey",
];

let initialized = false;

function scrubSecretText(input: string): string {
  return input
    .replace(SECRET_QUERY_REGEX, (_, prefix: string, key: string) => `${prefix}${key}=[REDACTED]`)
    .replace(BEARER_REGEX, "Bearer [REDACTED]");
}

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  return SENSITIVE_KEY_TOKENS.some((token) => lower.includes(token));
}

function scrubValue(value: unknown): unknown {
  if (typeof value === "string") return scrubSecretText(value);
  if (Array.isArray(value)) return value.map(scrubValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSensitiveKey(k) ? "[REDACTED]" : scrubValue(v);
    }
    return out;
  }
  return value;
}

function scrubRecord(record: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!record) return undefined;
  return scrubValue(record) as Record<string, unknown>;
}

function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
  if (breadcrumb.message) {
    breadcrumb.message = scrubSecretText(breadcrumb.message);
  }
  if (breadcrumb.data) {
    breadcrumb.data = scrubRecord(breadcrumb.data);
  }
  return breadcrumb;
}

function scrubEvent(event: ErrorEvent): ErrorEvent {
  if (event.message) {
    event.message = scrubSecretText(event.message);
  }
  if (event.exception?.values) {
    for (const ex of event.exception.values) {
      if (ex.value) ex.value = scrubSecretText(ex.value);
    }
  }
  if (event.request) {
    if (event.request.url) event.request.url = scrubSecretText(event.request.url);
    if (typeof event.request.query_string === "string") {
      event.request.query_string = scrubSecretText(event.request.query_string);
    }
    event.request.cookies = undefined;
    if (event.request.headers) {
      event.request.headers = scrubRecord(event.request.headers) as Record<string, string>;
    }
  }
  if (event.tags) {
    event.tags = scrubRecord(event.tags) as Record<string, string>;
  }
  if (event.extra) {
    event.extra = scrubRecord(event.extra);
  }
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map(scrubBreadcrumb);
  }
  return event;
}

export function initSentry(): void {
  if (initialized || !ENV.sentryDsn) return;
  initialized = true;
  let apiHost = "api.orch.live";
  try {
    apiHost = new URL(ENV.cloudApiUrl).host || apiHost;
  } catch {
    apiHost = "api.orch.live";
  }

  Sentry.init({
    dsn: ENV.sentryDsn,
    release: `com.orch.app@${ENV.versionName}+${ENV.versionCode}`,
    environment: __DEV__ ? "development" : "production",
    sendDefaultPii: false,
    tracesSampleRate: __DEV__ ? 1.0 : 0.2,
    tracePropagationTargets: [apiHost],
    maxBreadcrumbs: 100,
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (breadcrumb) => scrubBreadcrumb(breadcrumb),
  });
}

export function setSentryUser(userId: string | null): void {
  if (!initialized) return;
  Sentry.setUser(userId ? { id: userId } : null);
}

export function addSentryBreadcrumb(
  category: string,
  message: string,
  data?: Record<string, unknown>,
  level: SeverityLevel = "info",
): void {
  if (!initialized) return;
  Sentry.addBreadcrumb({
    category,
    message: scrubSecretText(message),
    data: scrubRecord(data),
    level,
  });
}

export function captureSentryError(
  err: unknown,
  ctx: {
    area: string;
    action: string;
    status?: number;
    extra?: Record<string, unknown>;
  },
): void {
  if (!initialized) return;
  Sentry.withScope((scope) => {
    scope.setTag("area", ctx.area);
    scope.setTag("action", ctx.action);
    if (ctx.status !== undefined) {
      scope.setTag("http.status", String(ctx.status));
    }
    if (ctx.extra) {
      scope.setExtras(scrubRecord(ctx.extra) ?? {});
    }
    Sentry.captureException(err instanceof Error ? err : new Error(String(err)));
  });
}

export function captureSentryMessage(
  message: string,
  ctx: {
    area: string;
    action: string;
    level?: SeverityLevel;
    extra?: Record<string, unknown>;
  },
): void {
  if (!initialized) return;
  Sentry.withScope((scope) => {
    scope.setLevel(ctx.level ?? "warning");
    scope.setTag("area", ctx.area);
    scope.setTag("action", ctx.action);
    if (ctx.extra) {
      scope.setExtras(scrubRecord(ctx.extra) ?? {});
    }
    Sentry.captureMessage(scrubSecretText(message));
  });
}
