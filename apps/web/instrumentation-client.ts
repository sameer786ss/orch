import * as Sentry from '@sentry/nextjs'
import { initWebBrowserSentry } from '@/lib/sentry'

initWebBrowserSentry()

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart
