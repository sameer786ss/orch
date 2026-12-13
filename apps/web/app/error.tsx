'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { AlertCircle, RotateCcw } from 'lucide-react'
import { BrandLogo } from '@/components/brand-logo'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader } from '@/components/ui/card'
import { captureWebError, initWebSentry } from '@/lib/sentry'

export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    initWebSentry()
    captureWebError(error, {
      area: 'web',
      action: 'route_error_boundary',
      extra: { digest: error.digest },
    })
  }, [error])

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-xl">
        <Card>
          <CardHeader className="space-y-3">
            <div className="flex items-center gap-3">
              <BrandLogo className="size-8" />
              <span className="text-sm font-medium text-primary">Orch</span>
            </div>
            <h2>Something went wrong</h2>
            <CardDescription>
              An unexpected error occurred while loading this page.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Alert variant="destructive">
              <AlertCircle className="size-4" />
              <AlertTitle>Unable to render view</AlertTitle>
              <AlertDescription>
                Try reloading this view or return to the Orch homepage.
              </AlertDescription>
            </Alert>
          </CardContent>
          <CardFooter className="flex flex-wrap gap-2.5 bg-transparent pt-2 pb-5">
            <Button type="button" onClick={reset}>
              <RotateCcw className="size-4" />
              <span>Try again</span>
            </Button>
            <Button variant="outline" nativeButton={false} render={<Link href="/" />}>
              Orch Home
            </Button>
          </CardFooter>
        </Card>
      </div>
    </main>
  )
}
