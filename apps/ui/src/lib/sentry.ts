import * as Sentry from "@sentry/react";

export function initSentry(): void {
  const dsn = (import.meta.env.SENTRY_DSN ?? "").trim();
  if (!dsn) return;

  const isWeb = __ORCH_IS_WEB__;

  Sentry.init({
    dsn,
    release: `${isWeb ? "orch-web" : "orch-desktop"}@${__ORCH_APP_VERSION__}`,
    environment: import.meta.env.PROD ? "production" : "development",
    attachStacktrace: true,
    maxBreadcrumbs: 100,
    ...(isWeb
      ? {}
      : {
          integrations: (defaults) => [
            ...defaults,
            Sentry.rewriteFramesIntegration({
              iteratee(frame) {
                if (frame.filename) {
                  frame.filename = frame.filename.replace(
                    /^(?:tauri:\/\/localhost|https?:\/\/tauri\.localhost)\//,
                    "app:///",
                  );
                }
                return frame;
              },
            }),
          ],
        }),
    beforeSend(event, hint) {
      const original = hint?.originalException;
      if (
        (original instanceof DOMException || original instanceof Error) &&
        original.name === "AbortError"
      ) {
        return null;
      }
      if (typeof original === "object" && original !== null) {
        const meta = original as { code?: unknown; status?: unknown };
        if (typeof meta.status === "number" && meta.status >= 400 && meta.status < 500) {
          return null;
        }
        if (typeof meta.code === "string" && meta.code) {
          event.tags = { ...event.tags, "orch.error_code": meta.code };
        }
        if (typeof meta.status === "number") {
          event.tags = { ...event.tags, "http.status_code": String(meta.status) };
        }
      }
      return event;
    },
  });

  Sentry.setTag("platform", isWeb ? "web" : "desktop");
}
