import type { MetadataRoute } from 'next'

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Orch — Agentic Engineering Workspace for Desktop & Mobile',
    short_name: 'Orch',
    description:
      'Native agentic software engineering workspace for macOS, Windows, and Android with GitHub, Google Drive, Gmail, Jira, and Slack connectors and $20/month free compute.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#141212',
    theme_color: '#fc4418',
    categories: ['developer', 'productivity', 'utilities'],
    icons: [
      {
        src: '/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icon-192-maskable.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'maskable',
      },
      {
        src: '/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icon-512-maskable.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
    shortcuts: [
      {
        name: 'Download Orch Desktop',
        short_name: 'Desktop',
        description: 'Download Orch for macOS (Apple Silicon & Intel) and Windows',
        url: '/orch-code',
      },
      {
        name: 'Download Orch Mobile',
        short_name: 'Mobile',
        description: 'Download Orch Mobile APK for Android',
        url: '/mobile',
      },
      {
        name: 'Security & Connectors',
        short_name: 'Security',
        description: 'Review OAuth 2.0 connectors and data protection standards',
        url: '/security',
      },
    ],
  }
}
