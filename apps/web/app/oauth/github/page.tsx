import type { Metadata } from 'next'
import { Handoff } from '@/components/handoff'
import { buildPageMetadata } from '@/lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'GitHub Authorization Callback — Orch',
  description: 'Complete GitHub authorization and return to Orch Desktop or Orch Mobile.',
  path: '/oauth/github',
  noIndex: true,
})

export default function GithubCallbackPage() {
  return <Handoff kind="github" />
}
