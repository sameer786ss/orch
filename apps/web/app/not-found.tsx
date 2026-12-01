import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { BrandLogo } from '@/components/brand-logo'
import { PageShell } from '@/components/marketing'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'

export default function NotFound() {
  return (
    <PageShell>
      <div className="mx-auto max-w-xl py-8">
        <Card>
          <CardHeader className="space-y-3">
            <div className="flex items-center gap-3">
              <BrandLogo className="size-8" />
              <span className="font-mono text-sm font-semibold text-primary">404</span>
            </div>
            <h1>Page not found</h1>
            <CardDescription>
              The page you requested does not exist or may have moved.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <CardTitle className="text-base">Continue exploring Orch</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              Return to the homepage or jump directly to Orch Desktop and Orch Mobile downloads.
            </p>
          </CardContent>
          <CardFooter className="flex flex-wrap gap-2.5 bg-transparent pt-2 pb-5">
            <Button nativeButton={false} render={<Link href="/" />}>
              <ArrowLeft className="size-4" />
              <span>Orch Home</span>
            </Button>
            <Button variant="outline" nativeButton={false} render={<Link href="/orch-code" />}>
              Orch Desktop
            </Button>
            <Button variant="outline" nativeButton={false} render={<Link href="/mobile" />}>
              Orch Mobile
            </Button>
          </CardFooter>
        </Card>
      </div>
    </PageShell>
  )
}
