import { ORCH_VERSION } from "@orch/protocol";
import * as Sentry from "@sentry/node";

const isProd = (process.env.NODE_ENV || "production") === "production";

Sentry.init({
  dsn: process.env.SENTRY_DSN?.trim() || undefined,
  release: `orch-cloud@${ORCH_VERSION}`,
  environment: process.env.NODE_ENV || "production",
  tracesSampleRate: isProd ? 0.2 : 1.0,
  attachStacktrace: true,
  includeLocalVariables: false,
  integrations: [
    Sentry.pinoIntegration({ log: { levels: ["error", "fatal"] } }),
  ],
});
