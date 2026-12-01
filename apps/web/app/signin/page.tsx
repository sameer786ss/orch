import { Suspense } from 'react'
import type { Metadata } from 'next'
import { SignInClient } from '@/components/signin-client'
import { buildPageMetadata } from '@/lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Sign In — Orch',
  description: 'Sign in to Orch Web, Orch Desktop, and Orch Mobile.',
  path: '/signin',
  noIndex: true,
})

export default function SignInPage() {
  return (
    <Suspense>
      <SignInClient />
    </Suspense>
  )
}
