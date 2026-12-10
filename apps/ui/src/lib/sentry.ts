import * as Sentry from "@sentry/react";
import { GCP_FUNCTIONS_URL, IS_WEB, SENTRY_DSN_UI } from "./env";

const SECRET_QUERY_RE = /((?:ticket|token|code|code_verifier|refresh_token|access_token|id_token|api_key|secret)=)[^&\s]+/gi;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SENSITIVE_KEY_RE = /authorization|cookie|token|secret|password|ticket|verifier|api_key|apikey/i;

function scrubText(value: string): string {
  return value.replace(SECRET_QUERY_RE, "$1[REDACTED]").replace(BEARER_RE, "Bearer [REDACTED]");
}

function scrubRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = "[REDACTED]";
    } else if (typeof v === "string") {
      out[k] = scrubText(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function initSentry(): void {
  const isDev = import.meta.env.DEV;
  Sentry.init({
    dsn: SENTRY_DSN_UI,
    environment: import.meta.env.MODE,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
    },
    maxBreadcrumbs: 100,
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.browserProfilingIntegration(),
      Sentry.replayIntegration({
        maskAllText: false,
        blockAllMedia: false,
      }),
      Sentry.replayCanvasIntegration(),
      Sentry.httpClientIntegration({ failedRequestStatusCodes: [[500, 599]] }),
      Sentry.captureConsoleIntegration({ levels: ["error"] }),
    ],
    tracePropagationTargets: [
      GCP_FUNCTIONS_URL,
      /^https:\/\/orchapi\.duckdns\.org/,
      /^https:\/\/orch\.live/,
      /^\//,
    ],
    tracesSampleRate: isDev ? 1.0 : 0.5,
    profileSessionSampleRate: isDev ? 1.0 : 0.5,
    profileLifecycle: "trace",
    replaysSessionSampleRate: 0.1,
    replaysOnErrorSampleRate: 1.0,
    beforeBreadcrumb(breadcrumb) {
      if (breadcrumb.message) {
        breadcrumb.message = scrubText(breadcrumb.message);
      }
      if (breadcrumb.data && typeof breadcrumb.data === "object") {
        breadcrumb.data = scrubRecord(breadcrumb.data as Record<string, unknown>);
      }
      return breadcrumb;
    },
    beforeSend(event) {
      if (event.message) {
        event.message = scrubText(event.message);
      }
      if (event.exception?.values) {
        for (const ex of event.exception.values) {
          if (ex.value) ex.value = scrubText(ex.value);
        }
      }
      if (event.request) {
        if (event.request.url) event.request.url = scrubText(event.request.url);
        if (typeof event.request.query_string === "string") {
          event.request.query_string = scrubText(event.request.query_string);
        }
        delete event.request.cookies;
        if (event.request.headers) {
          const cleanHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(event.request.headers)) {
            cleanHeaders[k] = SENSITIVE_KEY_RE.test(k) ? "[REDACTED]" : scrubText(String(v));
          }
          event.request.headers = cleanHeaders;
        }
      }
      return event;
    },
  });
  Sentry.setTag("platform", IS_WEB ? "web" : "desktop");
}

export function setSentryUser(id: string | null): void {
  Sentry.setUser(id ? { id } : null);
}

export function getSentryTraceHeaders(): Record<string, string> {
  const traceData = Sentry.getTraceData();
  const headers: Record<string, string> = {};
  if (traceData["sentry-trace"]) headers["sentry-trace"] = traceData["sentry-trace"];
  if (traceData.baggage) headers.baggage = traceData.baggage;
  return headers;
}

export interface SentryOrchScopeUpdate {
  sessionId?: string;
  workspace?: string;
  workspaceId?: string | null;
  target?: string;
  model?: string | null;
  thinkingEffort?: string;
  contextTokens?: number;
}

const currentOrchScope: Record<string, unknown> = {};

export function syncSentryScopeContext(update: SentryOrchScopeUpdate): void {
  const scope = Sentry.getCurrentScope();
  if (update.sessionId !== undefined) {
    currentOrchScope.session_id = update.sessionId;
    scope.setTag("orch.session_id", update.sessionId);
  }
  if (update.workspace !== undefined) {
    currentOrchScope.workspace = update.workspace;
    scope.setTag("orch.workspace", update.workspace);
  }
  if (update.workspaceId !== undefined) {
    currentOrchScope.workspace_id = update.workspaceId ?? "";
    scope.setTag("orch.project_id", update.workspaceId ?? "scratch");
  }
  if (update.target !== undefined) {
    currentOrchScope.target = update.target;
    scope.setTag("orch.target", update.target);
  }
  if (update.model !== undefined) {
    currentOrchScope.model = update.model ?? "";
    if (update.model) scope.setTag("orch.model", update.model);
  }
  if (update.thinkingEffort !== undefined) {
    currentOrchScope.thinking_effort = update.thinkingEffort;
    scope.setTag("orch.thinking_effort", update.thinkingEffort);
  }
  if (update.contextTokens !== undefined) {
    currentOrchScope.context_tokens = update.contextTokens;
  }
  scope.setContext("orch_session", { ...currentOrchScope });
}

export function addSentryBreadcrumb(
  category: string,
  message: string,
  data?: Record<string, unknown>,
  level: Sentry.SeverityLevel = "info",
): void {
  Sentry.addBreadcrumb({
    category,
    message,
    data,
    level,
  });
}

export { Sentry };
