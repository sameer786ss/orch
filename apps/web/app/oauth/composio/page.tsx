import type { Metadata } from 'next'
import { Handoff } from '@/components/handoff'
import { buildPageMetadata } from '@/lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Workspace Connector Callback — Orch',
  description: 'Complete workspace connector authorization and return to Orch Desktop or Orch Mobile.',
  path: '/oauth/composio',
  noIndex: true,
})

export default function ConnectorCallbackPage() {
  return <Handoff kind="connector" />
}
