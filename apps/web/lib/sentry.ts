import { DEFAULT_CLOUD_API_URL, scrubSecretText } from '@orch/protocol'
import * as Sentry from '@sentry/react'

const SENSITIVE_KEY_PATTERN =
  /(authorization|token|secret|cookie|password|verifier|code_challenge|phone|otp|api[-_]?key)/i

let initialized = false

function scrubUrl(raw: string): string {
  try {
    const parsed = new URL(raw, 'https://orch.live')
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (/(code|state|token|verifier|challenge|phone|key|secret)/i.test(key)) {
        parsed.searchParams.set(key, '[Filtered]')
      }
    }
    return raw.startsWith('http') ? parsed.toString() : `${parsed.pathname}${parsed.search}`
  } catch {
    return scrubSecretText(raw)
  }
}

function scrubValue(value: unknown): unknown {
  if (typeof value === 'string') return scrubSecretText(value)
  if (Array.isArray(value)) return value.map(scrubValue)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY_PATTERN.test(k) ? '[Filtered]' : scrubValue(v)
    }
    return out
  }
  return value
}

export function initWebSentry(): void {
  if (initialized || typeof window === 'undefined') return
  initialized = true

  const dsn = (process.env.NEXT_PUBLIC_SENTRY_DSN ?? '').trim()
  if (!dsn) return

  const cloudApiOrigin = (() => {
    try {
      return new URL(process.env.NEXT_PUBLIC_CLOUD_API_URL?.trim() || DEFAULT_CLOUD_API_URL).origin
    } catch {
      return DEFAULT_CLOUD_API_URL
    }
  })()

  const isProd = process.env.NODE_ENV === 'production'

  Sentry.init({
    dsn,
    release: 'orch-web-auth@1.0.0',
    environment: isProd ? 'production' : 'development',
    attachStacktrace: true,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
    },
    tracesSampleRate: isProd ? 0.2 : 1.0,
    tracePropagationTargets: [cloudApiOrigin, /^\//],
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.httpClientIntegration({
        failedRequestStatusCodes: [[500, 599]],
        failedRequestTargets: [cloudApiOrigin, /^\//],
      }),
    ],
    initialScope: {
      tags: {
        runtime: 'web-auth',
        surface: 'orch.live',
      },
    },
    beforeSend(event) {
      if (event.request?.url) {
        event.request.url = scrubUrl(event.request.url)
      }
      if (event.request?.headers) {
        delete event.request.headers.authorization
        delete event.request.headers.Authorization
        delete event.request.headers.cookie
        delete event.request.headers.Cookie
      }
      if (event.message) {
        event.message = scrubSecretText(event.message)
      }
      if (event.exception?.values) {
        for (const ex of event.exception.values) {
          if (ex.value) ex.value = scrubSecretText(ex.value)
        }
      }
      if (event.extra) {
        event.extra = scrubValue(event.extra) as Record<string, unknown>
      }
      return event
    },
    beforeBreadcrumb(breadcrumb) {
      if (breadcrumb.message) {
        breadcrumb.message = scrubSecretText(breadcrumb.message)
      }
      if (breadcrumb.data) {
        const cleaned = scrubValue(breadcrumb.data) as Record<string, unknown>
        if (typeof cleaned.url === 'string') cleaned.url = scrubUrl(cleaned.url)
        if (typeof cleaned.from === 'string') cleaned.from = scrubUrl(cleaned.from)
        if (typeof cleaned.to === 'string') cleaned.to = scrubUrl(cleaned.to)
        breadcrumb.data = cleaned
      }
      return breadcrumb
    },
    beforeSendTransaction(event) {
      if (event.request?.url) {
        event.request.url = scrubUrl(event.request.url)
      }
      return event
    },
  })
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
    data: data ? (scrubValue(data) as Record<string, unknown>) : undefined,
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
        scope.setExtra(k, scrubValue(v))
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
        scope.setExtra(k, scrubValue(v))
      }
    }
    Sentry.captureMessage(scrubSecretText(message))
  })
}
