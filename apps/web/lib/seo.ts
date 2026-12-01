import type { Metadata } from 'next'
import { DOWNLOAD_LINKS } from './content'

export const SITE_URL = 'https://orch.live'
const SITE_DOMAIN = 'orch.live'
export const SITE_NAME = 'Orch'
export const DEFAULT_TITLE =
  'Orch — Agentic Engineering Workspace for Desktop & Mobile ($20/mo Free Compute)'
export const DEFAULT_DESCRIPTION =
  'Orch is the native agentic software engineering workspace for macOS, Windows, and Android. Connect GitHub, Google Drive, Gmail, Jira, and Slack with Low, Medium, and High thinking modes and $20/month in free developer compute.'
export const DEFAULT_OG_IMAGE = '/images/orch-code-workspace.jpg'

export const DEFAULT_KEYWORDS = [
  'Orch',
  'Orch Desktop',
  'Orch Mobile',
  'agentic coding workspace',
  'AI software engineering app',
  'macOS coding agent',
  'Windows coding agent',
  'Android coding agent',
  'GitHub OAuth coding workspace',
  'Google Drive Gmail Jira Slack developer connectors',
  'free AI coding compute',
]

export function absoluteUrl(path = '/'): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`
  return cleanPath === '/' ? SITE_URL : `${SITE_URL}${cleanPath}`
}

interface PageMetaOptions {
  title: string
  description: string
  path: string
  image?: string
  imageAlt?: string
  keywords?: string[]
  noIndex?: boolean
}

export function buildPageMetadata({
  title,
  description,
  path,
  image = DEFAULT_OG_IMAGE,
  imageAlt = 'Orch — Native agentic engineering workspace for macOS, Windows, and Android',
  keywords = [],
  noIndex = false,
}: PageMetaOptions): Metadata {
  const url = absoluteUrl(path)
  const ogImage = image.startsWith('http') ? image : absoluteUrl(image)
  const mergedKeywords = Array.from(new Set([...DEFAULT_KEYWORDS, ...keywords]))

  return {
    title,
    description,
    keywords: mergedKeywords,
    authors: [{ name: 'Sameer', url: `${SITE_URL}/about` }],
    creator: 'Sameer',
    publisher: SITE_NAME,
    category: 'Developer Tools & Software Engineering',
    alternates: {
      canonical: url,
    },
    openGraph: {
      type: 'website',
      locale: 'en_US',
      url,
      siteName: SITE_NAME,
      title,
      description,
      images: [
        {
          url: ogImage,
          width: 1376,
          height: 768,
          alt: imageAlt,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [ogImage],
    },
    robots: noIndex
      ? {
          index: false,
          follow: false,
          nocache: true,
          googleBot: {
            index: false,
            follow: false,
            noimageindex: true,
          },
        }
      : {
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
}

export function buildSiteGraphJsonLd() {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${SITE_URL}/#organization`,
        name: SITE_NAME,
        alternateName: SITE_DOMAIN,
        url: SITE_URL,
        email: 'sameer@orch.live',
        logo: {
          '@type': 'ImageObject',
          url: `${SITE_URL}/icon-512.png`,
          width: 512,
          height: 512,
        },
        founder: {
          '@type': 'Person',
          name: 'Sameer',
          email: 'sameer@orch.live',
        },
        contactPoint: [
          {
            '@type': 'ContactPoint',
            contactType: 'customer support',
            email: 'sameer@orch.live',
            availableLanguage: ['English'],
          },
        ],
      },
      {
        '@type': 'WebSite',
        '@id': `${SITE_URL}/#website`,
        url: SITE_URL,
        name: SITE_NAME,
        description: DEFAULT_DESCRIPTION,
        inLanguage: 'en-US',
        publisher: {
          '@id': `${SITE_URL}/#organization`,
        },
      },
      {
        '@type': 'SoftwareApplication',
        '@id': `${SITE_URL}/orch-code#software`,
        name: 'Orch Desktop & Mobile',
        applicationCategory: 'DeveloperApplication',
        operatingSystem: 'macOS (Apple Silicon ARM64, Intel x64), Windows 10/11 (x64), Android (ARM64)',
        url: `${SITE_URL}/orch-code`,
        downloadUrl: [
          DOWNLOAD_LINKS.macArm64,
          DOWNLOAD_LINKS.macX64,
          DOWNLOAD_LINKS.windowsExe,
          `${SITE_URL}${DOWNLOAD_LINKS.androidApk}`,
        ],
        image: `${SITE_URL}/images/orch-code-workspace.jpg`,
        description:
          'Native agentic software engineering workspace for macOS, Windows, and Android featuring Low, Medium, and High thinking modes, GitHub/Drive/Gmail/Jira/Slack OAuth connectors, local and cloud workspaces, and $20/month free compute.',
        author: {
          '@id': `${SITE_URL}/#organization`,
        },
        offers: {
          '@type': 'Offer',
          price: '0.00',
          priceCurrency: 'USD',
          description: 'Includes $20/month in complimentary model compute credits for every user.',
          availability: 'https://schema.org/InStock',
        },
        featureList: [
          '$20/month complimentary compute credit for every user',
          'Native desktop app for macOS (Apple Silicon & Intel) and Windows',
          'Native Android mobile app for cloud workspace sessions on the go',
          'Configurable Low, Medium, and High thinking modes',
          'System-browser OAuth connectors for GitHub, Google Drive, Gmail, Jira, and Slack',
        ],
      },
    ],
  }
}

export function buildBreadcrumbJsonLd(items: Array<{ name: string; path: string }>) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: item.name,
      item: absoluteUrl(item.path),
    })),
  }
}
