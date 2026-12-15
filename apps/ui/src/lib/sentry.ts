import * as Sentry from "@sentry/react";
import {
  DEFAULT_CLOUD_API_URL,
  scrubSecretText,
  scrubSecretValue,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
  scrubSentrySpan,
} from "@orch/protocol";
import type { AppRuntime } from "./runtime/types";
import { initPlatformSentry } from "./sentryPlatform";

export function initSentry(
  runtime: Pick<AppRuntime, "sentryRelease" | "sentryPlatform" | "sentryRuntime">,
): void {
  const dsn = (import.meta.env.SENTRY_DSN ?? "").trim();
  const traceTargets: Array<string | RegExp> = [DEFAULT_CLOUD_API_URL];

  initPlatformSentry(
    {
      dsn,
      release: runtime.sentryRelease,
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
        return scrubSentryBreadcrumb(breadcrumb);
      },
      beforeSend(event) {
        return scrubSentryEvent(event);
      },
      beforeSendSpan(span) {
        return scrubSentrySpan(span);
      },
    },
    Sentry.init,
  );
  Sentry.setTag("platform", runtime.sentryPlatform);
  Sentry.setTag("runtime", runtime.sentryRuntime);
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
    scope.setTag("orch.workspace_id", update.workspaceId ?? "default");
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
      scope.setExtras(scrubSecretValue(context.extra) as Record<string, unknown>);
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
      scope.setExtras(scrubSecretValue(context.extra) as Record<string, unknown>);
    }
    Sentry.captureMessage(scrubSecretText(message));
  });
}

export { Sentry };
