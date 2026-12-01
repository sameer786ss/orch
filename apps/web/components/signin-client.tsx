'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { AlertCircle, ArrowRight, CheckCircle2, Loader2, ShieldCheck } from 'lucide-react'
import { BrandLogo } from '@/components/brand-logo'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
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
    <main aria-live="polite" className="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:px-8">
      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader className="space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <BrandLogo className="size-8" />
              <Badge variant={status === 'error' ? 'destructive' : 'secondary'}>
                {status === 'working' && <Loader2 className="size-3 animate-spin" />}
                {status === 'done' && <CheckCircle2 className="size-3" />}
                {status === 'error' && <AlertCircle className="size-3" />}
                <span>Unified Sign-In</span>
              </Badge>
            </div>
            <CardTitle className="text-2xl">
              {status === 'done' ? `Returning to ${platform}` : `Sign in to ${platform}`}
            </CardTitle>
            <CardDescription>
              {hasValidRequest
                ? `Continue with your Google account to authenticate ${platform} using a single-use PKCE handoff.`
                : 'Start sign-in directly from Orch Web, Orch Desktop, or Orch Mobile.'}
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-5">
            {status === 'error' && errorMessage && (
              <Alert variant="destructive">
                <AlertCircle className="size-4" />
                <AlertTitle>Sign-in failed</AlertTitle>
                <AlertDescription>{errorMessage}</AlertDescription>
              </Alert>
            )}

            {hasValidRequest ? (
              <div className="space-y-4">
                {status !== 'done' ? (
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
                ) : null}
              </div>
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

            <dl className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border bg-muted/40 p-3.5">
                <dt className="text-xs text-muted-foreground">Protocol</dt>
                <dd className="mt-1 text-sm font-medium text-foreground">PKCE S256</dd>
              </div>
              <div className="rounded-lg border bg-muted/40 p-3.5">
                <dt className="text-xs text-muted-foreground">Handoff</dt>
                <dd className="mt-1 text-sm font-medium text-foreground">Single-use code</dd>
              </div>
              <div className="rounded-lg border bg-muted/40 p-3.5">
                <dt className="text-xs text-muted-foreground">Target</dt>
                <dd className="mt-1 text-sm font-medium text-foreground">{platform}</dd>
              </div>
            </dl>
          </CardContent>

          <CardFooter className="flex flex-wrap gap-2.5 bg-transparent pt-2 pb-5">
            <Button variant="ghost" nativeButton={false} render={<Link href="/" />}>
              Orch Home
            </Button>
            <Button variant="outline" nativeButton={false} render={<Link href="/security" />}>
              Security
            </Button>
          </CardFooter>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <div className="flex items-center gap-2 text-primary">
              <ShieldCheck className="size-4" />
              <span className="text-xs font-semibold uppercase tracking-wider">Protected Handoff</span>
            </div>
            <CardTitle>How Orch Sign-In Works</CardTitle>
            <CardDescription>
              Credentials never appear in callback URLs. Only an ephemeral PKCE-verified code returns to your app.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Separator />
            <ol className="space-y-4">
              {[
                ['01', 'Verify Identity', 'Sign in once through Google on orch.live.'],
                ['02', 'Exchange Code', 'Orch issues a 120-second single-use PKCE handoff code.'],
                ['03', 'Return to App', `${platform} exchanges the code locally and activates your session.`],
              ].map(([num, label, text]) => (
                <li key={num} className="flex gap-3">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full border bg-muted font-mono text-xs font-semibold text-foreground">
                    {num}
                  </span>
                  <div className="space-y-0.5">
                    <p className="text-sm font-semibold text-foreground">{label}</p>
                    <p className="text-sm text-muted-foreground">{text}</p>
                  </div>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      </div>
    </main>
  )
}
