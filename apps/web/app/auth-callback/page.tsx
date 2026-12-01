import type { Metadata } from 'next'
import { Handoff } from '@/components/handoff'
import { buildPageMetadata } from '@/lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Sign-In Callback — Orch Desktop',
  description: 'Complete sign-in and return to Orch Desktop.',
  path: '/auth-callback',
  noIndex: true,
})

export default function AuthCallbackPage() {
  return <Handoff kind="signin" />
}
