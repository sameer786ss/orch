import type { Metadata } from 'next'
import { Handoff } from '../../../components/Handoff'
import { buildPageMetadata } from '../../../lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'GitHub OAuth Callback — Orch Desktop & Mobile Relay',
  description: 'Stateless GitHub OAuth callback relay for Orch Desktop and Orch Mobile.',
  path: '/oauth/github',
  noIndex: true,
})

export default function GithubCallbackPage() {
  return <Handoff kind="github" />
}
