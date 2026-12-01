'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { AlertCircle, ArrowRight, CheckCircle2, Loader2 } from 'lucide-react'
import { BrandLogo } from '@/components/brand-logo'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { createAuthHandoff, signInWithGoogle, validateRedirectUri } from '@/lib/firebase'

type PlatformLabel = 'Orch Web' | 'Orch Desktop' | 'Orch Mobile'

function resolvePlatformLabel(raw: string | null): PlatformLabel {
  const value = raw?.trim().toLowerCase()
  if (value === 'android' || value === 'mobile') return 'Orch Mobile'
  if (value === 'web') return 'Orch Web'
  return 'Orch Desktop'
}

export function SignInClient() {
  const params = useSearchParams()
  const platform = resolvePlatformLabel(params.get('platform'))
  const redirectUri = useMemo(() => validateRedirectUri(params.get('redirect_uri')), [params])
  const codeChallenge = params.get('code_challenge')?.trim() || ''
  const state = params.get('state')?.trim() || ''
  const hasValidRequest = Boolean(redirectUri && codeChallenge.length >= 43 && state.length >= 8)

  const [status, setStatus] = useState<'idle' | 'working' | 'done' | 'error'>('idle')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [callbackUrl, setCallbackUrl] = useState<string | null>(null)

  const handleSignIn = async () => {
    if (!hasValidRequest || !redirectUri) return
    setStatus('working')
    setErrorMessage(null)
    try {
      const session = await signInWithGoogle()
      const code = await createAuthHandoff(session, codeChallenge)
      const sep = redirectUri.includes('?') ? '&' : '?'
      const target = `${redirectUri}${sep}code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`
      setCallbackUrl(target)
      setStatus('done')
      if (redirectUri.startsWith('http://') || redirectUri.startsWith('https://')) {
        window.location.replace(target)
      } else {
        window.location.href = target
      }
    } catch (err) {
      setStatus('error')
      setErrorMessage(err instanceof Error ? err.message : 'Unable to complete sign-in.')
    }
  }

  return (
    <main aria-live="polite" className="mx-auto flex min-h-[65vh] max-w-md items-center px-4 py-12 sm:px-6">
      <Card className="w-full">
        <CardHeader className="space-y-3">
          <div className="flex items-center gap-3">
            <BrandLogo className="size-8" />
            {status === 'done' && <CheckCircle2 className="size-4 text-primary" />}
          </div>
          <CardTitle className="text-2xl">
            {status === 'done' ? `Returning to ${platform}` : `Sign in to ${platform}`}
          </CardTitle>
          <CardDescription>
            {hasValidRequest
              ? `Continue with your Google account to sign in to ${platform}.`
              : 'Start sign-in directly from Orch Web, Orch Desktop, or Orch Mobile.'}
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          {status === 'error' && errorMessage && (
            <Alert variant="destructive">
              <AlertCircle className="size-4" />
              <AlertTitle>Sign-in failed</AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          )}

          {hasValidRequest ? (
            status !== 'done' ? (
              <Button
                size="lg"
                className="w-full"
                disabled={status === 'working'}
                onClick={handleSignIn}
              >
                {status === 'working' ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    <span>Signing in…</span>
                  </>
                ) : (
                  <>
                    <span>Continue with Google</span>
                    <ArrowRight className="size-4" />
                  </>
                )}
              </Button>
            ) : callbackUrl ? (
              <Button
                size="lg"
                className="w-full"
                nativeButton={false}
                render={<a href={callbackUrl} />}
              >
                <span>Open {platform}</span>
                <ArrowRight className="size-4" />
              </Button>
            ) : null
          ) : (
            <Button
              size="lg"
              className="w-full"
              nativeButton={false}
              render={<a href="https://code.orch.live" />}
            >
              <span>Continue to Orch Web</span>
              <ArrowRight className="size-4" />
            </Button>
          )}
        </CardContent>

        <CardFooter className="flex flex-wrap gap-2 bg-transparent pt-2 pb-5">
          <Button variant="ghost" size="sm" nativeButton={false} render={<Link href="/" />}>
            Orch Home
          </Button>
          <Button variant="outline" size="sm" nativeButton={false} render={<Link href="/security" />}>
            Security
          </Button>
        </CardFooter>
      </Card>
    </main>
  )
}
