import { DEFAULT_WEB_APP_URL } from "./constants.ts";

const SECRET_PATTERNS: readonly RegExp[] = [
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/g,
  /(?:token|ticket|secret|password|apikey|api_key|authorization)=[^&\s]+/gi,
  /(?:nvapi|sk|tvly|e2b|ghp|gho|ghs|AIza)[A-Za-z0-9_\-]{12,}/g,
];

const SENSITIVE_KEY_RE =
  /(authorization|sec-websocket-protocol|token|secret|cookie|password|verifier|code_challenge|phone|otp|ticket|api[-_]?key)/i;

const SENSITIVE_QUERY_RE =
  /(code|state|token|verifier|challenge|phone|key|secret)/i;

export interface SentryScrubRequest {
  url?: string;
  query_string?: unknown;
  cookies?: unknown;
  headers?: Record<string, string>;
}

export interface SentryScrubEvent {
  message?: string;
  request?: SentryScrubRequest;
  exception?: {
    values?: Array<{ value?: string }>;
  };
  extra?: Record<string, unknown>;
}

export interface SentryScrubBreadcrumb {
  message?: string;
  data?: Record<string, unknown>;
}

export function scrubSecretText(input: string): string {
  let out = input;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, "[REDACTED]");
  }
  return out;
}

export function scrubSecretValue(value: unknown): unknown {
  if (typeof value === "string") return scrubSecretText(value);
  if (Array.isArray(value)) return value.map(scrubSecretValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? "[Filtered]" : scrubSecretValue(v);
    }
    return out;
  }
  return value;
}

export function scrubSentryUrl(
  raw: string,
  fallbackOrigin = DEFAULT_WEB_APP_URL,
): string {
  try {
    const parsed = new URL(raw, fallbackOrigin);
    const keys: string[] = [];
    parsed.searchParams.forEach((_val, key) => {
      keys.push(key);
    });
    for (const key of keys) {
      if (SENSITIVE_QUERY_RE.test(key)) {
        parsed.searchParams.set(key, "[Filtered]");
      }
    }
    const clean = /^https?:\/\//i.test(raw)
      ? parsed.toString()
      : `${parsed.pathname}${parsed.search}`;
    return scrubSecretText(clean);
  } catch {
    return scrubSecretText(raw);
  }
}

function scrubSentryRequest(
  request: SentryScrubRequest | undefined,
  fallbackOrigin?: string,
): void {
  if (!request) return;
  if (request.url) {
    request.url = scrubSentryUrl(request.url, fallbackOrigin);
  }
  if (typeof request.query_string === "string") {
    request.query_string = scrubSecretText(request.query_string);
  }
  if ("cookies" in request) {
    delete request.cookies;
  }
  if (request.headers) {
    const cleanHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(request.headers)) {
      cleanHeaders[k] = SENSITIVE_KEY_RE.test(k)
        ? "[Filtered]"
        : scrubSecretText(String(v));
    }
    request.headers = cleanHeaders;
  }
}

export function scrubSentryEvent<T extends SentryScrubEvent>(
  event: T,
  urlFallbackOrigin?: string,
): T {
  scrubSentryRequest(event.request, urlFallbackOrigin);
  if (event.message) {
    event.message = scrubSecretText(event.message);
  }
  if (event.exception?.values) {
    for (const ex of event.exception.values) {
      if (ex.value) ex.value = scrubSecretText(ex.value);
    }
  }
  if (event.extra) {
    event.extra = scrubSecretValue(event.extra) as Record<string, unknown>;
  }
  return event;
}

export function scrubSentryBreadcrumb<T extends SentryScrubBreadcrumb>(
  breadcrumb: T,
  urlFallbackOrigin?: string,
): T {
  if (breadcrumb.message) {
    breadcrumb.message = scrubSecretText(breadcrumb.message);
  }
  if (breadcrumb.data) {
    const cleaned = scrubSecretValue(breadcrumb.data) as Record<string, unknown>;
    if (typeof cleaned.url === "string") {
      cleaned.url = scrubSentryUrl(cleaned.url, urlFallbackOrigin);
    }
    if (typeof cleaned.from === "string") {
      cleaned.from = scrubSentryUrl(cleaned.from, urlFallbackOrigin);
    }
    if (typeof cleaned.to === "string") {
      cleaned.to = scrubSentryUrl(cleaned.to, urlFallbackOrigin);
    }
    breadcrumb.data = cleaned;
  }
  return breadcrumb;
}

export interface SentryScrubSpan {
  name?: string;
  transaction?: string;
  attributes?: Record<string, unknown>;
}

export function scrubSentrySpan<T extends SentryScrubSpan>(
  span: T,
  urlFallbackOrigin?: string,
): T {
  if (typeof span.name === "string") {
    span.name = scrubSecretText(span.name);
  }
  if (typeof span.transaction === "string") {
    span.transaction = scrubSecretText(span.transaction);
  }
  if (span.attributes) {
    const cleaned = scrubSecretValue(span.attributes) as Record<string, unknown>;
    for (const key of ["url.full", "http.url", "url.query", "http.query"] as const) {
      if (typeof cleaned[key] === "string") {
        cleaned[key] = scrubSentryUrl(cleaned[key], urlFallbackOrigin);
      }
    }
    span.attributes = cleaned;
  }
  return span;
}

export interface SentryScrubLog {
  body?: unknown;
  message?: unknown;
  attributes?: Record<string, unknown>;
}

export function scrubSentryLog<T extends SentryScrubLog>(
  log: T,
  urlFallbackOrigin?: string,
): T {
  if (typeof log.body === "string") {
    log.body = scrubSecretText(log.body);
  }
  if (typeof log.message === "string") {
    log.message = scrubSecretText(log.message);
  }
  if (log.attributes) {
    const cleaned = scrubSecretValue(log.attributes) as Record<string, unknown>;
    for (const key of ["url.full", "http.url", "url.query", "http.query"] as const) {
      if (typeof cleaned[key] === "string") {
        cleaned[key] = scrubSentryUrl(cleaned[key], urlFallbackOrigin);
      }
    }
    log.attributes = cleaned;
  }
  return log;
}

