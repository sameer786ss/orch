import * as Sentry from "@sentry/react";
import { IS_WEB, SENTRY_DSN_UI } from "./env";

export function initSentry(): void {
  Sentry.init({
    dsn: SENTRY_DSN_UI,
    environment: import.meta.env.MODE,
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.httpClientIntegration({ failedRequestStatusCodes: [[500, 599]] }),
      Sentry.captureConsoleIntegration({ levels: ["error"] }),
    ],
    tracesSampleRate: 0.2,
  });
  Sentry.setTag("platform", IS_WEB ? "web" : "desktop");
}

export function setSentryUser(id: string | null): void {
  Sentry.setUser(id ? { id } : null);
}
