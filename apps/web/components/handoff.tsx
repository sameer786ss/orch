'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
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
} from '@/components/ui/card'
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

  if (kind === 'connector') {
    return {
      appName,
      appHref,
      title: {
        working: 'Connecting workspace integration…',
        done: 'Workspace connector linked',
        error: 'Connector authorization failed',
      },
      lede: {
        working: `Opening ${appName} to activate your integration.`,
        done: `Your workspace connector is active inside ${appName}. You can safely close this tab.`,
        error: `There was a problem linking your workspace connector to ${appName}.`,
      },
    } as const
  }

  const signinAppName = platform === 'mobile' ? 'Orch Mobile' : 'Orch Desktop'
  const signinAppHref = platform === 'mobile' ? '/mobile' : '/orch-code'

  return {
    appName: signinAppName,
    appHref: signinAppHref,
    title: {
      working: `Signing you in to ${signinAppName}…`,
      done: `Signed in to ${signinAppName}`,
      error: 'Sign-in failed',
    },
    lede: {
      working: `Completing sign-in and returning to ${signinAppName}.`,
      done: `Your sign-in is complete in ${signinAppName}. You can safely close this tab.`,
      error: `We could not complete sign-in for ${signinAppName}.`,
    },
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
    const detectedPlatform = resolveHandoffPlatform(
      search,
      typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
    )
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
    <main aria-live="polite" className="mx-auto flex min-h-[65vh] max-w-md items-center px-4 py-12 sm:px-6">
      <Card className="w-full">
        <CardHeader className="space-y-3">
          <div className="flex items-center gap-3">
            <BrandLogo className="size-8" />
            {state.status === 'working' && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
            {state.status === 'done' && <CheckCircle2 className="size-4 text-primary" />}
            {state.status === 'error' && <AlertCircle className="size-4 text-destructive" />}
          </div>
          <h2 className="text-foreground">{copy.title[state.status]}</h2>
          <CardDescription>{copy.lede[state.status]}</CardDescription>
        </CardHeader>

        {state.status === 'error' && (
          <CardContent>
            <Alert variant="destructive">
              <AlertCircle className="size-4" />
              <AlertTitle>Authorization failed</AlertTitle>
              <AlertDescription>{state.message}</AlertDescription>
            </Alert>
          </CardContent>
        )}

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
              {copy.appName}
            </Button>
          )}
          <Button variant="ghost" nativeButton={false} render={<Link href="/" />}>
            Orch Home
          </Button>
        </CardFooter>
      </Card>
    </main>
  )
}
