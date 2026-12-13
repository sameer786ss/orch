import {
  DEFAULT_CLOUD_API_URL,
  scrubSecretText,
  scrubSecretValue,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
  scrubSentryTransaction,
} from '@orch/protocol'
import * as Sentry from '@sentry/nextjs'

function resolveDsn(): string {
  return (process.env.NEXT_PUBLIC_SENTRY_DSN ?? process.env.SENTRY_DSN ?? '').trim()
}

function createBaseOptions(
  runtimeTag: string,
  dsn: string,
): Pick<
  Sentry.BrowserOptions,
  | 'dsn'
  | 'release'
  | 'environment'
  | 'attachStacktrace'
  | 'tracesSampleRate'
  | 'initialScope'
  | 'beforeSend'
  | 'beforeBreadcrumb'
  | 'beforeSendTransaction'
> {
  const isProd = process.env.NODE_ENV === 'production'
  return {
    dsn,
    release: 'orch@1.1.0',
    environment: isProd ? 'production' : 'development',
    attachStacktrace: true,
    tracesSampleRate: isProd ? 0.2 : 1.0,
    initialScope: {
      tags: {
        runtime: runtimeTag,
        surface: 'orch.live',
      },
    },
    beforeSend(event) {
      return scrubSentryEvent(event)
    },
    beforeBreadcrumb(breadcrumb) {
      return scrubSentryBreadcrumb(breadcrumb)
    },
    beforeSendTransaction(event) {
      return scrubSentryTransaction(event)
    },
  }
}

export function initWebBrowserSentry(): void {
  const dsn = resolveDsn()
  if (!dsn || Sentry.getClient()) return

  const cloudApiOrigin = new URL(DEFAULT_CLOUD_API_URL).origin

  Sentry.init({
    ...createBaseOptions('web-auth', dsn),
    tracePropagationTargets: [cloudApiOrigin, /^\//],
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.httpClientIntegration({
        failedRequestStatusCodes: [[500, 599]],
        failedRequestTargets: [cloudApiOrigin, /^\//],
      }),
    ],
  })
}

export function initWebRuntimeSentry(runtimeTag: 'nextjs-server' | 'nextjs-edge'): void {
  const dsn = resolveDsn()
  if (!dsn || Sentry.getClient()) return
  Sentry.init(createBaseOptions(runtimeTag, dsn))
}

export interface WebSentryContext {
  area: string
  action: string
  tags?: Record<string, string | number | boolean | undefined>
  extra?: Record<string, unknown>
  level?: Sentry.SeverityLevel
}

export function addWebBreadcrumb(
  category: string,
  message: string,
  data?: Record<string, unknown>,
  level: Sentry.SeverityLevel = 'info',
): void {
  if (!Sentry.getClient()) return
  Sentry.addBreadcrumb({
    category,
    message,
    data: data ? (scrubSecretValue(data) as Record<string, unknown>) : undefined,
    level,
  })
}

export function captureWebError(err: unknown, context: WebSentryContext): void {
  if (!Sentry.getClient()) return
  if (err instanceof DOMException && err.name === 'AbortError') return
  const errorObj = err instanceof Error ? err : new Error(String(err))
  const code =
    typeof (err as { code?: unknown })?.code === 'string'
      ? (err as { code: string }).code
      : undefined
  const status =
    typeof (err as { status?: unknown })?.status === 'number'
      ? (err as { status: number }).status
      : undefined

  Sentry.withScope((scope) => {
    scope.setLevel(context.level ?? 'error')
    scope.setTag('orch.area', context.area)
    scope.setTag('orch.action', context.action)
    if (code) scope.setTag('orch.error_code', code)
    if (status !== undefined) scope.setTag('http.status_code', String(status))
    if (context.tags) {
      for (const [k, v] of Object.entries(context.tags)) {
        if (v !== undefined) scope.setTag(k, String(v))
      }
    }
    if (context.extra) {
      for (const [k, v] of Object.entries(context.extra)) {
        scope.setExtra(k, scrubSecretValue(v))
      }
    }
    Sentry.captureException(errorObj)
  })
}

export function captureWebMessage(message: string, context: WebSentryContext): void {
  if (!Sentry.getClient()) return
  Sentry.withScope((scope) => {
    scope.setLevel(context.level ?? 'warning')
    scope.setTag('orch.area', context.area)
    scope.setTag('orch.action', context.action)
    if (context.tags) {
      for (const [k, v] of Object.entries(context.tags)) {
        if (v !== undefined) scope.setTag(k, String(v))
      }
    }
    if (context.extra) {
      for (const [k, v] of Object.entries(context.extra)) {
        scope.setExtra(k, scrubSecretValue(v))
      }
    }
    Sentry.captureMessage(scrubSecretText(message))
  })
}
