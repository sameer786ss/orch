import { ORCH_VERSION } from '@orch/protocol'
import * as Sentry from '@sentry/nextjs'

export function resolveWebSentryDsn(): string {
  return (process.env.NEXT_PUBLIC_SENTRY_DSN ?? process.env.SENTRY_DSN ?? '').trim()
}

export function createWebSentryOptions(
  dsn: string,
): Pick<
  Sentry.BrowserOptions,
  | 'dsn'
  | 'release'
  | 'environment'
  | 'sendDefaultPii'
  | 'enableLogs'
  | 'attachStacktrace'
  | 'tracesSampleRate'
  | 'initialScope'
> {
  const isProd = process.env.NODE_ENV === 'production'
  return {
    dsn,
    release: `orch-site@${ORCH_VERSION}`,
    environment: isProd ? 'production' : 'development',
    sendDefaultPii: true,
    enableLogs: true,
    attachStacktrace: true,
    tracesSampleRate: 1.0,
    initialScope: {
      tags: {
        runtime: 'web-auth',
        surface: 'orch.live',
      },
    },
  }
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
    data,
    level,
  })
}

export function captureWebError(err: unknown, context: WebSentryContext): void {
  if (!Sentry.getClient()) return
  if (err instanceof DOMException && err.name === 'AbortError') return
  const errorObj = err instanceof Error ? err : new Error(String(err), { cause: err })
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
    if (!(err instanceof Error) && err !== undefined) {
      scope.setExtra('rawError', err)
    }
    if (context.tags) {
      for (const [k, v] of Object.entries(context.tags)) {
        if (v !== undefined) scope.setTag(k, String(v))
      }
    }
    if (context.extra) {
      for (const [k, v] of Object.entries(context.extra)) {
        scope.setExtra(k, v)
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
        scope.setExtra(k, v)
      }
    }
    Sentry.captureMessage(message)
  })
}
