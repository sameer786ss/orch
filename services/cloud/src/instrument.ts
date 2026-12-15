import { scrubSentryBreadcrumb, scrubSentryEvent, scrubSentrySpan } from "@orch/protocol";
import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: process.env.SENTRY_DSN?.trim() || undefined,
  release: `orch-cloud@1.1.0`,
  environment: process.env.NODE_ENV || "production",
  tracesSampleRate: 0.2,
  attachStacktrace: true,
  beforeSend(event) {
    return scrubSentryEvent(event, "https://api.orch.live");
  },
  beforeBreadcrumb(breadcrumb) {
    return scrubSentryBreadcrumb(breadcrumb, "https://api.orch.live");
  },
  beforeSendTransaction(transaction) {
    return scrubSentrySpan(transaction as never, "https://api.orch.live") as never;
  },
});
