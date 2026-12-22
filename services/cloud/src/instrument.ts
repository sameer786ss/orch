import {
  DEFAULT_CLOUD_API_URL,
  ORCH_VERSION,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
  scrubSentryLog,
  scrubSentrySpan,
} from "@orch/protocol";
import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: process.env.SENTRY_DSN?.trim() || undefined,
  release: `orch-cloud@${ORCH_VERSION}`,
  environment: process.env.NODE_ENV || "production",
  tracesSampleRate: 0.2,
  attachStacktrace: true,
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
  },
  integrations: [
    Sentry.pinoIntegration({ log: { levels: ["info", "warn", "error", "fatal"] } }),
    Sentry.honoIntegration(),
    Sentry.openAIIntegration(),
  ],
  beforeSend(event) {
    return scrubSentryEvent(event, DEFAULT_CLOUD_API_URL);
  },
  beforeBreadcrumb(breadcrumb) {
    return scrubSentryBreadcrumb(breadcrumb, DEFAULT_CLOUD_API_URL);
  },
  beforeSendTransaction(transaction) {
    return scrubSentrySpan(transaction, DEFAULT_CLOUD_API_URL);
  },
  beforeSendLog(log) {
    return scrubSentryLog(log, DEFAULT_CLOUD_API_URL);
  },
});
