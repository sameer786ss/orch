import { DEFAULT_CLOUD_API_URL } from '@orch/protocol'
import * as Sentry from '@sentry/nextjs'
import { createWebSentryOptions, resolveWebSentryDsn } from '@/lib/sentry'

const dsn = resolveWebSentryDsn()
if (dsn && !Sentry.getClient()) {
  const cloudApiOrigin = new URL(DEFAULT_CLOUD_API_URL).origin
  Sentry.init({
    ...createWebSentryOptions('web-auth', dsn),
    tracePropagationTargets: [cloudApiOrigin, /^\//],
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.httpClientIntegration({
        failedRequestStatusCodes: [[500, 599]],
        failedRequestTargets: [cloudApiOrigin, /^\//],
      }),
      Sentry.consoleLoggingIntegration({ levels: ['warn', 'error'] }),
    ],
  })
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart
