import type { Metadata, Viewport } from 'next'
import localFont from 'next/font/local'
import Link from 'next/link'
import { JsonLd } from '../components/ui'
import { DOWNLOAD_LINKS } from '../lib/content'
import {
  DEFAULT_DESCRIPTION,
  DEFAULT_KEYWORDS,
  DEFAULT_OG_IMAGE,
  DEFAULT_TITLE,
  SITE_NAME,
  SITE_URL,
  buildSiteGraphJsonLd,
} from '../lib/seo'
import './globals.css'

const sans = localFont({
  src: './fonts/bricolage.woff2',
  variable: '--f',
  weight: '200 800',
  display: 'swap',
})

const mono = localFont({
  src: './fonts/jetbrains-mono.woff2',
  variable: '--m',
  weight: '100 800',
  display: 'swap',
})

export const viewport: Viewport = {
  themeColor: '#0a0a0a',
  colorScheme: 'dark',
  width: 'device-width',
  initialScale: 1,
}

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: DEFAULT_TITLE,
    template: '%s | Orch',
  },
  description: DEFAULT_DESCRIPTION,
  applicationName: SITE_NAME,
  keywords: DEFAULT_KEYWORDS,
  authors: [{ name: 'Sameer', url: `${SITE_URL}/about` }],
  creator: 'Sameer',
  publisher: SITE_NAME,
  category: 'Developer Tools & Software Engineering',
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: 'any' },
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
    shortcut: ['/favicon.ico'],
  },
  alternates: {
    canonical: SITE_URL,
  },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: SITE_URL,
    siteName: SITE_NAME,
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    images: [
      {
        url: `${SITE_URL}${DEFAULT_OG_IMAGE}`,
        width: 1376,
        height: 768,
        alt: 'Orch — Native agentic engineering workspace for macOS, Windows, and Android',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    images: [`${SITE_URL}${DEFAULT_OG_IMAGE}`],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-video-preview': -1,
      'max-image-preview': 'large',
      'max-snippet': -1,
    },
  },
}

const siteGraphJsonLd = buildSiteGraphJsonLd()

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>
        <JsonLd data={siteGraphJsonLd} />
        <header>
          <Link href="/" aria-label="Orch Home">
            <i aria-hidden="true" />
            <b>Orch</b>
          </Link>
          <nav aria-label="Primary navigation">
            <Link href="/orch-code">Desktop</Link>
            <Link href="/mobile">Mobile</Link>
            <Link href="/#connectors">Connectors</Link>
            <Link href="/security">Security</Link>
            <Link href="/about">About</Link>
          </nav>
          <menu>
            <Link href="/orch-code" data-btn="hot">
              Download
            </Link>
          </menu>
        </header>

        {children}

        <footer>
          <section>
            <div>
              <Link href="/">
                <i aria-hidden="true" />
                <b>Orch</b>
              </Link>
              <p>
                Native agentic software engineering workspace for macOS, Windows, and Android. Connect GitHub, Google
                Drive, Gmail, Jira, and Slack with Low, Medium, and High thinking modes and $20/month in complimentary
                compute credit.
              </p>
              <p>
                Contact &amp; Security Desk: <a href="mailto:sameer@orch.live">sameer@orch.live</a>
              </p>
            </div>
            <nav aria-label="Direct platform downloads">
              <b>Downloads</b>
              <a href={DOWNLOAD_LINKS.macArm64}>macOS (Apple Silicon)</a>
              <a href={DOWNLOAD_LINKS.macX64}>macOS (Intel x64)</a>
              <a href={DOWNLOAD_LINKS.windowsExe}>Windows (x64 Setup)</a>
              <a href={DOWNLOAD_LINKS.androidApk}>Android (ARM64 APK)</a>
            </nav>
            <nav aria-label="Product and workspace pages">
              <b>Product</b>
              <Link href="/orch-code">Orch Desktop</Link>
              <Link href="/mobile">Orch Mobile</Link>
              <Link href="/#connectors">Workspace Connectors</Link>
              <Link href="/#thinking">Thinking Modes</Link>
              <a href={DOWNLOAD_LINKS.githubReleases} rel="noopener noreferrer">
                Release Archives
              </a>
            </nav>
            <nav aria-label="Legal, privacy, and compliance">
              <b>Legal &amp; Trust</b>
              <Link href="/privacy">Privacy Policy</Link>
              <Link href="/terms">Terms of Service</Link>
              <Link href="/cookies">Cookie Policy</Link>
              <Link href="/security">Security &amp; OAuth</Link>
              <Link href="/about">About &amp; Contact</Link>
            </nav>
          </section>
          <small>
            <span>© 2026 Orch. All rights reserved.</span>
            <span>Google API Services User Data Policy (Limited Use) compliant · Zero model training on user code</span>
          </small>
        </footer>
      </body>
    </html>
  )
}
