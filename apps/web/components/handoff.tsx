'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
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
import {
  resolveHandoff,
  resolveHandoffPlatform,
  type HandoffKind,
  type HandoffPlatform,
  type HandoffState,
} from '@/lib/handoff'

function getCopy(kind: HandoffKind, platform: HandoffPlatform) {
  const appName =
    platform === 'mobile' ? 'Orch Mobile' : platform === 'web' ? 'Orch Web' : 'Orch Desktop'
  const appHref =
    platform === 'mobile'
      ? '/mobile'
      : platform === 'web'
        ? 'https://code.orch.live'
        : '/orch-code'

  if (kind === 'github') {
    return {
      appName,
      appHref,
      badge: 'GitHub Authorization',
      method: 'GitHub OAuth',
      storage: 'Encrypted credentials',
      title: {
        working: 'Connecting your GitHub account…',
        done: 'GitHub account linked',
        error: 'GitHub connection failed',
      },
      lede: {
        working: `Returning to ${appName} to refresh your GitHub accounts and repositories.`,
        done: `Your GitHub account is linked in ${appName}. You can safely close this tab.`,
        error: `There was a problem linking your GitHub account to ${appName}.`,
      },
      steps: [
        ['01', 'Authorization', 'GitHub completes authorization for your account.'],
        ['02', 'Return to App', `Control is handed back to ${appName} automatically.`],
        ['03', 'Ready', `${appName} refreshes your connected repositories.`],
      ],
    } as const
  }

  if (kind === 'connector') {
    return {
      appName,
      appHref,
      badge: 'Workspace Connector',
      method: 'OAuth 2.0',
      storage: 'Scoped access',
      title: {
        working: 'Connecting workspace integration…',
        done: 'Workspace connector linked',
        error: 'Connector authorization failed',
      },
      lede: {
        working: `Opening ${appName} to activate your Google Drive, Gmail, Jira, or Slack integration.`,
        done: `Your workspace connector is active inside ${appName}. You can safely close this tab.`,
        error: `There was a problem linking your workspace connector to ${appName}.`,
      },
      steps: [
        ['01', 'Authorization', 'Your workspace provider completes scoped consent.'],
        ['02', 'Return to App', `Control is handed back to ${appName} automatically.`],
        ['03', 'Ready', `${appName} activates your connected integration.`],
      ],
    } as const
  }

  return {
    appName: 'Orch Desktop',
    appHref: '/orch-code',
    badge: 'Account Sign-In',
    method: 'OAuth 2.0',
    storage: 'Protected session',
    title: {
      working: 'Signing you in to Orch Desktop…',
      done: 'Signed in to Orch Desktop',
      error: 'Sign-in failed',
    },
    lede: {
      working: 'Completing sign-in and returning to Orch Desktop.',
      done: 'Your sign-in is complete in Orch Desktop. You can safely close this tab.',
      error: 'We could not complete sign-in for your Orch Desktop installation.',
    },
    steps: [
      ['01', 'Authentication', 'Your identity provider confirms your sign-in.'],
      ['02', 'Return to App', 'Control is handed back to Orch Desktop automatically.'],
      ['03', 'Ready', 'Orch Desktop activates your workspace session.'],
    ],
  } as const
}

export function Handoff({ kind }: { kind: HandoffKind }) {
  const [state, setState] = useState<HandoffState>({ status: 'working' })
  const [platform, setPlatform] = useState<HandoffPlatform>('desktop')
  const once = useRef(false)

  useEffect(() => {
    if (once.current) return
    once.current = true
    const search = window.location.search
    const detectedPlatform =
      kind === 'signin'
        ? 'desktop'
        : resolveHandoffPlatform(search, typeof navigator !== 'undefined' ? navigator.userAgent : undefined)
    setPlatform(detectedPlatform)

    const next = resolveHandoff(kind, search, detectedPlatform)
    if (search) {
      window.history.replaceState(null, '', window.location.pathname)
    }
    if ('target' in next && next.target) {
      if (detectedPlatform === 'web') {
        window.location.replace(next.target)
      } else {
        window.location.href = next.target
      }
    }
    setState(next)
  }, [kind])

  const copy = getCopy(kind, platform)

  return (
    <main aria-live="polite" className="mx-auto max-w-5xl px-4 py-10 sm:px-6 lg:px-8">
      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader className="space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <BrandLogo className="size-8" />
              <Badge variant={state.status === 'error' ? 'destructive' : 'secondary'}>
                {state.status === 'working' && <Loader2 className="size-3 animate-spin" />}
                {state.status === 'done' && <CheckCircle2 className="size-3" />}
                {state.status === 'error' && <AlertCircle className="size-3" />}
                <span>{copy.badge}</span>
              </Badge>
            </div>
            <h2 className="text-foreground">{copy.title[state.status]}</h2>
            <CardDescription>{copy.lede[state.status]}</CardDescription>
          </CardHeader>

          <CardContent className="space-y-5">
            {state.status === 'error' && (
              <Alert variant="destructive">
                <AlertCircle className="size-4" />
                <AlertTitle>Authorization status</AlertTitle>
                <AlertDescription>{state.message}</AlertDescription>
              </Alert>
            )}

            <dl className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border bg-muted/40 p-3.5">
                <dt className="text-xs text-muted-foreground">Protocol</dt>
                <dd className="mt-1 text-sm font-medium text-foreground">{copy.method}</dd>
              </div>
              <div className="rounded-lg border bg-muted/40 p-3.5">
                <dt className="text-xs text-muted-foreground">Security</dt>
                <dd className="mt-1 text-sm font-medium text-foreground">{copy.storage}</dd>
              </div>
              <div className="rounded-lg border bg-muted/40 p-3.5">
                <dt className="text-xs text-muted-foreground">Target App</dt>
                <dd className="mt-1 text-sm font-medium text-foreground">{copy.appName}</dd>
              </div>
            </dl>
          </CardContent>

          <CardFooter className="flex flex-wrap gap-2.5 bg-transparent pt-2 pb-5">
            {state.status === 'done' && (
              <Button nativeButton={false} render={<a href={state.target} />}>
                <span>Open {copy.appName}</span>
                <ArrowRight className="size-4" />
              </Button>
            )}
            {state.status === 'error' && state.target && (
              <Button nativeButton={false} render={<a href={state.target} />}>
                <span>Return to {copy.appName}</span>
                <ArrowRight className="size-4" />
              </Button>
            )}
            {platform === 'web' ? (
              <Button variant="outline" nativeButton={false} render={<a href={copy.appHref} />}>
                Launch Orch Web
              </Button>
            ) : (
              <Button variant="outline" nativeButton={false} render={<Link href={copy.appHref} />}>
                {copy.appName} Downloads
              </Button>
            )}
            <Button variant="ghost" nativeButton={false} render={<Link href="/" />}>
              Orch Home
            </Button>
          </CardFooter>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <div className="flex items-center gap-2 text-primary">
              <ShieldCheck className="size-4" />
              <span className="text-xs font-semibold uppercase tracking-wider">Secure Connection</span>
            </div>
            <CardTitle>Returning to Orch</CardTitle>
            <CardDescription>
              If your browser does not switch back automatically, use the button to open {copy.appName}.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Separator />
            <ol className="space-y-4">
              {copy.steps.map(([num, label, text]) => (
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
            <Separator />
            <p className="text-sm text-muted-foreground">
              Need help? Email{' '}
              <a href="mailto:sameer@orch.live" className="font-medium text-foreground underline underline-offset-4">
                sameer@orch.live
              </a>{' '}
              or read our{' '}
              <Link href="/security" className="font-medium text-foreground underline underline-offset-4">
                Security &amp; OAuth documentation
              </Link>
              .
            </p>
          </CardContent>
        </Card>
      </div>
    </main>
  )
}
