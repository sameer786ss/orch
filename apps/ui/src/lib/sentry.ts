import * as Sentry from "@sentry/react";
import {
  DEFAULT_CLOUD_API_URL,
  scrubSecretText,
  scrubSecretValue,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
  scrubSentryLog,
  scrubSentrySpan,
} from "@orch/protocol";
import type { AppRuntime } from "./runtime/types";
import { initPlatformSentry } from "./sentryPlatform";
import { errorMessage } from "./transport";

const TRANSIENT_NETWORK_ERROR_RE =
  /^(?:TypeError: )?(?:Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.|network error)$/;

function isTransientNetworkError(error: unknown): boolean {
  return error instanceof TypeError && TRANSIENT_NETWORK_ERROR_RE.test(error.message);
}

export function initSentry(
  runtime: Pick<AppRuntime, "sentryRelease" | "sentryPlatform" | "sentryRuntime">,
): void {
  const dsn = (import.meta.env.SENTRY_DSN ?? "").trim();
  const traceTargets: Array<string | RegExp> = [DEFAULT_CLOUD_API_URL];

  initPlatformSentry(
    {
      dsn,
      release: runtime.sentryRelease,
      environment: import.meta.env.PROD ? "production" : "development",
      attachStacktrace: true,
      ignoreErrors: [TRANSIENT_NETWORK_ERROR_RE],
      tracesSampleRate: import.meta.env.PROD ? 0.2 : 1.0,
      tracePropagationTargets: traceTargets,
      integrations: [
        Sentry.browserTracingIntegration(),
        Sentry.httpClientIntegration({
          failedRequestStatusCodes: [[500, 599]],
          failedRequestTargets: traceTargets,
        }),
        Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] }),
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
      beforeSendLog(log) {
        return scrubSentryLog(log);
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
  if (isAbortError(error) || isTransientNetworkError(error)) return;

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
  } else {
    normalized = new Error(errorMessage(error));
    if (typeof error === "object" && error !== null) {
      const obj = error as { code?: unknown; status?: unknown };
      if (typeof obj.code === "string" && obj.code) errorCode = obj.code;
      if (inferredStatus === undefined && typeof obj.status === "number") {
        inferredStatus = obj.status;
      }
    }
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
