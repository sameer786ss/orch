import { readFileSync } from 'node:fs'
import path from 'node:path'
import { withSentryConfig } from '@sentry/nextjs/config'
import type { NextConfig } from 'next'

const monorepoRoot = path.resolve(import.meta.dirname, '../..')
const webPkg = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, 'package.json'), 'utf8'),
) as { version?: string }
const sentryReleaseName = `orch-site@${webPkg.version ?? '1.1.0'}`

const isDev = process.env.NODE_ENV !== 'production'
const cloudApiOrigin = 'https://api.orch.live'
const firebaseUpstreamHost = (() => {
  const configuredAuthDomain = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim()
  if (
    configuredAuthDomain &&
    (configuredAuthDomain.endsWith('.firebaseapp.com') || configuredAuthDomain.endsWith('.web.app'))
  ) {
    return configuredAuthDomain
  }
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim()
  return projectId ? `${projectId}.firebaseapp.com` : null
})()

const cspHeader = [
  "default-src 'self'",
  isDev ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'" : "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  isDev ? "connect-src 'self' https://*.sentry.io ws: wss:" : "connect-src 'self' https://*.sentry.io",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  ...(isDev ? [] : ['upgrade-insecure-requests']),
].join('; ')

const signinCspHeader = [
  "default-src 'self'",
  isDev
    ? "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://apis.google.com https://accounts.google.com https://www.gstatic.com https://www.google.com https://www.recaptcha.net"
    : "script-src 'self' 'unsafe-inline' https://apis.google.com https://accounts.google.com https://www.gstatic.com https://www.google.com https://www.recaptcha.net",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  `connect-src 'self'${cloudApiOrigin ? ` ${cloudApiOrigin}` : ''} https://*.sentry.io https://*.firebaseapp.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://oauth2.googleapis.com https://www.googleapis.com https://www.google.com https://www.gstatic.com https://www.recaptcha.net${isDev ? ' http://localhost:* ws: wss:' : ''}`,
  "frame-src 'self' https://accounts.google.com https://*.firebaseapp.com https://www.google.com https://www.recaptcha.net https://recaptcha.google.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  ...(isDev ? [] : ['upgrade-insecure-requests']),
].join('; ')

const baseSecurityHeaders = [
  { key: 'X-DNS-Prefetch-Control', value: 'on' },
  ...(isDev
    ? []
    : [
        {
          key: 'Strict-Transport-Security',
          value: 'max-age=63072000; includeSubDomains; preload',
        },
      ]),
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), browsing-topics=()' },
]

const config: NextConfig = {
  reactCompiler: true,
  poweredByHeader: false,
  compress: true,
  reactStrictMode: true,
  env: {
    NEXT_PUBLIC_SENTRY_DSN: (
      process.env.NEXT_PUBLIC_SENTRY_DSN ??
      process.env.SENTRY_DSN ??
      ''
    ).trim(),
  },
  transpilePackages: ['@orch/protocol', '@orch/api-client'],
  turbopack: {
    root: monorepoRoot,
  },
  allowedDevOrigins: ['127.0.0.1', 'localhost', '*.app.github.dev'],
  images: {
    formats: ['image/avif', 'image/webp'],
    minimumCacheTTL: 31536000,
    deviceSizes: [640, 750, 828, 1080, 1280, 1440, 1920],
    imageSizes: [16, 32, 48, 64, 96, 128, 256],
  },
  async rewrites() {
    if (!firebaseUpstreamHost) return []
    return [
      {
        source: '/__/auth/:path*',
        destination: `https://${firebaseUpstreamHost}/__/auth/:path*`,
      },
      {
        source: '/__/firebase/:path*',
        destination: `https://${firebaseUpstreamHost}/__/firebase/:path*`,
      },
    ]
  },
  async headers() {
    return [
      {
        source: '/((?!signin$|__/auth/|__/firebase/).*)',
        headers: [
          ...baseSecurityHeaders,
          { key: 'Content-Security-Policy', value: cspHeader },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
        ],
      },
      {
        source: '/signin',
        headers: [
          ...baseSecurityHeaders,
          { key: 'Content-Security-Policy', value: signinCspHeader },
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
      {
        source: '/images/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
      {
        source: '/connectors/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
    ]
  },
}

const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN?.trim() || undefined

export default withSentryConfig(config, {
  org: process.env.SENTRY_ORG?.trim() || undefined,
  project: process.env.SENTRY_PROJECT?.trim() || undefined,
  authToken: sentryAuthToken,
  release: {
    name: sentryReleaseName,
  },
  silent: !process.env.CI,
  sourcemaps: sentryAuthToken ? { deleteSourcemapsAfterUpload: true } : { disable: true },
  bundleSizeOptimizations: {
    excludeDebugStatements: true,
  },
})
