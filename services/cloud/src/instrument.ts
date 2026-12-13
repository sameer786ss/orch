import {
  scrubSentryBreadcrumb,
  scrubSentryEvent,
  scrubSentryTransaction,
} from "@orch/protocol";
import * as Sentry from "@sentry/node";

const dsn = process.env.SENTRY_DSN?.trim();

if (dsn) {
  Sentry.init({
    dsn,
    release: `orch@${process.env.ORCH_RELEASE?.trim() || "1.1.0"}`,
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
      return scrubSentryEvent(event);
    },
    beforeBreadcrumb(breadcrumb) {
      return scrubSentryBreadcrumb(breadcrumb);
    },
    beforeSendTransaction(event) {
      return scrubSentryTransaction(event);
    },
  });
}
