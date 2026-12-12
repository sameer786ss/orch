import type { Metadata } from 'next'
import { Handoff } from '@/components/handoff'
import { buildPageMetadata } from '@/lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Sign-In Callback — Orch',
  description: 'Complete sign-in and return to Orch.',
  path: '/auth-callback',
  noIndex: true,
})

export default function AuthCallbackPage() {
  return <Handoff kind="signin" />
}
