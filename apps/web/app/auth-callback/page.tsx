import type { Metadata } from 'next'
import { Handoff } from '../../components/Handoff'
import { buildPageMetadata } from '../../lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Sign-In Callback — Orch Desktop Authentication Relay',
  description: 'Stateless system-browser OAuth 2.0 sign-in handoff route for Orch Desktop.',
  path: '/auth-callback',
  noIndex: true,
})

export default function AuthCallbackPage() {
  return <Handoff kind="signin" />
}
