import { ORCH_VERSION } from "@orch/protocol";
import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: process.env.SENTRY_DSN?.trim() || undefined,
  release: `orch-cloud@${ORCH_VERSION}`,
  environment: process.env.NODE_ENV || "production",
  sendDefaultPii: true,
  enableLogs: true,
  tracesSampleRate: 1.0,
  attachStacktrace: true,
  includeLocalVariables: true,
  integrations: [
    Sentry.pinoIntegration({ log: { levels: ["info", "warn", "error", "fatal"] } }),
    Sentry.honoIntegration(),
    Sentry.openAIIntegration(),
  ],
});
