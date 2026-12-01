import type { Metadata } from 'next'
import { Handoff } from '../../../components/Handoff'
import { buildPageMetadata } from '../../../lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Workspace Connector Callback — Orch Desktop & Mobile Relay',
  description: 'Stateless OAuth 2.0 workspace connector callback relay for Orch Desktop and Orch Mobile.',
  path: '/oauth/composio',
  noIndex: true,
})

export default function ConnectorCallbackPage() {
  return <Handoff kind="connector" />
}
