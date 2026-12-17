import {
  DEFAULT_CLOUD_API_URL,
  ORCH_VERSION,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
  scrubSentrySpan,
} from "@orch/protocol";
import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: process.env.SENTRY_DSN?.trim() || undefined,
  release: `orch-cloud@${ORCH_VERSION}`,
  environment: process.env.NODE_ENV || "production",
  tracesSampleRate: 0.2,
  attachStacktrace: true,
  beforeSend(event) {
    return scrubSentryEvent(event, DEFAULT_CLOUD_API_URL);
  },
  beforeBreadcrumb(breadcrumb) {
    return scrubSentryBreadcrumb(breadcrumb, DEFAULT_CLOUD_API_URL);
  },
  beforeSendTransaction(transaction) {
    return scrubSentrySpan(transaction, DEFAULT_CLOUD_API_URL);
  },
});
