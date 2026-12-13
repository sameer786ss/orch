import * as Sentry from "@sentry/react";
import { scrubSecretText } from "@orch/protocol";
import { CLOUD_API_URL, IS_WEB, SENTRY_DSN } from "./env";

const SENSITIVE_KEY_RE =
  /authorization|cookie|token|secret|password|ticket|verifier|api_key|apikey/i;

function scrubRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = "[REDACTED]";
    } else if (typeof v === "string") {
      out[k] = scrubSecretText(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function scrubRequestFields(request: Sentry.RequestEventData | undefined): void {
  if (!request) return;
  if (request.url) request.url = scrubSecretText(request.url);
  if (typeof request.query_string === "string") {
    request.query_string = scrubSecretText(request.query_string);
  }
  delete request.cookies;
  if (request.headers) {
    const cleanHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(request.headers)) {
      cleanHeaders[k] = SENSITIVE_KEY_RE.test(k) ? "[REDACTED]" : scrubSecretText(String(v));
    }
    request.headers = cleanHeaders;
  }
}

export function initSentry(): void {
  const traceTargets: Array<string | RegExp> = [/^http:\/\/127\.0\.0\.1:\d+/];
  if (CLOUD_API_URL) {
    traceTargets.push(CLOUD_API_URL);
  }

  Sentry.init({
    dsn: SENTRY_DSN,
    release: `orch-${IS_WEB ? "web" : "desktop"}@${__ORCH_APP_VERSION__}`,
    environment: import.meta.env.MODE,
    attachStacktrace: true,
    tracesSampleRate: import.meta.env.PROD ? 0.2 : 1.0,
    tracePropagationTargets: traceTargets,
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.httpClientIntegration({
        failedRequestStatusCodes: [[500, 599]],
        failedRequestTargets: traceTargets,
      }),
    ],
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
    },
    maxBreadcrumbs: 100,
    beforeBreadcrumb(breadcrumb) {
      if (breadcrumb.message) {
        breadcrumb.message = scrubSecretText(breadcrumb.message);
      }
      if (breadcrumb.data && typeof breadcrumb.data === "object") {
        breadcrumb.data = scrubRecord(breadcrumb.data as Record<string, unknown>);
      }
      return breadcrumb;
    },
    beforeSend(event) {
      if (event.message) {
        event.message = scrubSecretText(event.message);
      }
      if (event.exception?.values) {
        for (const ex of event.exception.values) {
          if (ex.value) ex.value = scrubSecretText(ex.value);
        }
      }
      scrubRequestFields(event.request);
      return event;
    },
    beforeSendTransaction(event) {
      scrubRequestFields(event.request);
      return event;
    },
  });
  Sentry.setTag("platform", IS_WEB ? "web" : "desktop");
  Sentry.setTag("runtime", IS_WEB ? "browser" : "electron-renderer");
}

export function setSentryUser(id: string | null): void {
  Sentry.setUser(id ? { id } : null);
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

export interface CaptureErrorContext {
  area: string;
  action: string;
  status?: number;
  level?: Sentry.SeverityLevel;
  extra?: Record<string, unknown>;
}

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") return true;
  if (error instanceof Error && error.name === "AbortError") return true;
  return false;
}

export function captureSentryError(error: unknown, context: CaptureErrorContext): void {
  if (isAbortError(error)) return;

  let normalized: Error;
  let errorCode: string | undefined;
  let inferredStatus = context.status;

  if (error instanceof Error) {
    normalized = error;
    const maybeObj = error as Error & { code?: unknown; status?: unknown };
    if (typeof maybeObj.code === "string" && maybeObj.code) errorCode = maybeObj.code;
    if (inferredStatus === undefined && typeof maybeObj.status === "number") {
      inferredStatus = maybeObj.status;
    }
  } else if (typeof error === "object" && error !== null) {
    const obj = error as { error?: unknown; message?: unknown; code?: unknown; status?: unknown };
    const msg =
      (typeof obj.error === "string" && obj.error) ||
      (typeof obj.message === "string" && obj.message) ||
      "Unexpected error";
    normalized = new Error(msg);
    if (typeof obj.code === "string" && obj.code) errorCode = obj.code;
    if (inferredStatus === undefined && typeof obj.status === "number") {
      inferredStatus = obj.status;
    }
  } else {
    normalized = new Error(typeof error === "string" && error ? error : "Unexpected error");
  }

  Sentry.withScope((scope) => {
    scope.setLevel(context.level ?? "error");
    scope.setTag("orch.area", context.area);
    scope.setTag("orch.action", context.action);
    if (errorCode) scope.setTag("orch.error_code", errorCode);
    if (inferredStatus !== undefined) scope.setTag("http.status_code", String(inferredStatus));
    if (context.extra) {
      scope.setExtras(scrubRecord(context.extra));
    }
    Sentry.captureException(normalized);
  });
}

export function captureSentryMessage(
  message: string,
  context: CaptureErrorContext,
): void {
  Sentry.withScope((scope) => {
    scope.setLevel(context.level ?? "warning");
    scope.setTag("orch.area", context.area);
    scope.setTag("orch.action", context.action);
    if (context.status !== undefined) scope.setTag("http.status_code", String(context.status));
    if (context.extra) {
      scope.setExtras(scrubRecord(context.extra));
    }
    Sentry.captureMessage(scrubSecretText(message));
  });
}

export { Sentry };
