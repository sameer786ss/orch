import { scrubSecretText } from "@orch/protocol";
import * as Sentry from "@sentry/node";

const SENSITIVE_KEY_RE =
  /(authorization|token|secret|cookie|password|verifier|api[-_]?key|ticket)/i;

function scrubValue(value: unknown): unknown {
  if (typeof value === "string") return scrubSecretText(value);
  if (Array.isArray(value)) return value.map(scrubValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? "[Filtered]" : scrubValue(v);
    }
    return out;
  }
  return value;
}

const dsn = process.env.SENTRY_DSN?.trim();

if (dsn) {
  Sentry.init({
    dsn,
    release: `orch-cloud@${process.env.ORCH_RELEASE?.trim() || "2.0.0"}`,
    environment: process.env.NODE_ENV?.trim() || "production",
    tracesSampleRate: 0.2,
    attachStacktrace: true,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
    },
    initialScope: {
      tags: {
        service: "orch-cloud",
        runtime: "node",
      },
    },
    beforeSend(event) {
      if (event.request?.headers) {
        delete event.request.headers.authorization;
        delete event.request.headers.Authorization;
        delete event.request.headers.cookie;
        delete event.request.headers.Cookie;
        delete event.request.headers["x-api-key"];
      }
      if (event.request?.url) {
        event.request.url = scrubSecretText(event.request.url);
      }
      if (event.message) {
        event.message = scrubSecretText(event.message);
      }
      if (event.exception?.values) {
        for (const ex of event.exception.values) {
          if (ex.value) ex.value = scrubSecretText(ex.value);
        }
      }
      if (event.extra) {
        event.extra = scrubValue(event.extra) as Record<string, unknown>;
      }
      return event;
    },
    beforeBreadcrumb(breadcrumb) {
      if (breadcrumb.message) {
        breadcrumb.message = scrubSecretText(breadcrumb.message);
      }
      if (breadcrumb.data) {
        breadcrumb.data = scrubValue(breadcrumb.data) as Record<string, unknown>;
      }
      return breadcrumb;
    },
    beforeSendTransaction(event) {
      if (event.request?.url) {
        event.request.url = scrubSecretText(event.request.url);
      }
      return event;
    },
  });
}
