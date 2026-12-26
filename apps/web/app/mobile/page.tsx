import type { Metadata } from 'next'
import Link from 'next/link'
import { CheckCircle2 } from 'lucide-react'
import { AndroidIcon, AppleIcon, WindowsIcon } from '@/components/icons'
import {
  ConnectorGrid,
  DispatchBanner,
  JsonLd,
  PageHero,
  PageSection,
  PageShell,
  PlatformDownloadGrid,
  ThinkingTable,
} from '@/components/marketing'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { DOWNLOAD_LINKS } from '@/lib/content'
import { buildBreadcrumbJsonLd, buildPageMetadata } from '@/lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Orch Mobile — Download Android APK for Cloud Engineering Sessions',
  description:
    'Download Orch Mobile for Android (arm64-v8a APK). Launch cloud GitHub workspaces, steer autonomous coding sessions, connect Google Drive, Gmail, Jira, and Slack, and review diffs from your phone.',
  path: '/mobile',
  image: '/images/orch-mobile-cloud.jpg',
  imageAlt: 'Orch Mobile on Android managing cloud coding workspaces and reviewing pull requests',
  keywords: [
    'Orch Mobile',
    'Orch Android APK download',
    'mobile coding agent',
    'cloud coding sessions Android',
    'approve pull requests on phone',
  ],
})

const breadcrumbJsonLd = buildBreadcrumbJsonLd([
  { name: 'Orch', path: '/' },
  { name: 'Orch Mobile', path: '/mobile' },
])

export default function OrchMobilePage() {
  return (
    <PageShell>
      <JsonLd data={breadcrumbJsonLd} />

      <PageHero
        kicker="Available Now for Android (ARM64 APK) · Shared $20/mo Compute"
        title="Orch Mobile: Full-repository cloud engineering in your pocket."
        description={
          <>
            <strong className="font-medium text-foreground">Orch Mobile</strong> brings the complete Orch agentic
            workflow to Android. Connect your <strong className="font-medium text-foreground">GitHub</strong>{' '}
            repositories, launch persistent cloud workspaces, pull context from{' '}
            <strong className="font-medium text-foreground">Google Drive</strong>,{' '}
            <strong className="font-medium text-foreground">Gmail</strong>,{' '}
            <strong className="font-medium text-foreground">Jira</strong>, and{' '}
            <strong className="font-medium text-foreground">Slack</strong>, and review multi-file diffs from anywhere.
          </>
        }
        metrics={[
          ['ARM64 APK', 'signed Android 12+'],
          ['Verified', 'signed in-app updates'],
          ['$20 / mo', 'shared free compute'],
        ]}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            {/* <Button size="lg" nativeButton={false} render={<a href={DOWNLOAD_LINKS.androidApk} />}>
              <AndroidIcon />
              <span>Download Android APK (arm64-v8a)</span>
            </Button> */}
            <Button size="lg" disabled>
              <AndroidIcon />
              <span>Android (Coming Soon)</span>
            </Button>
            <Button size="lg" variant="outline" nativeButton={false} render={<Link href="/orch-code" />}>
              <AppleIcon />
              <WindowsIcon />
              <span>Orch Desktop (macOS &amp; Windows)</span>
            </Button>
          </div>
        }
        footnote="Native Android 12+ application · Secure OAuth 2.0 sign-in"
      />

      <section className="grid gap-6 border-t pt-10 lg:grid-cols-2">
        <Card>
          <CardHeader className="space-y-2">
            <p className="text-sm font-medium text-primary">Persistent Cloud Sessions</p>
            <CardTitle>Your repository runs in the cloud—never on your phone’s battery.</CardTitle>
            <CardDescription>
              Phones are built for fast communication and review, not compiling multi-gigabyte workspaces locally. Orch
              Mobile pairs a native Android client with isolated cloud workspaces so your builds, tests, and multi-file
              edits execute at full server speed.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                <strong className="font-medium text-foreground">Disconnect-Resilient Execution:</strong> Start a task,
                lock your phone, or switch networks—your cloud session keeps running and streams live progress when you
                reconnect.
              </p>
            </div>
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                <strong className="font-medium text-foreground">Desktop &amp; Mobile Continuity:</strong> Every cloud
                project, session history, GitHub connection, and workspace connector syncs automatically with Orch
                Desktop.
              </p>
            </div>
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                <strong className="font-medium text-foreground">Voice &amp; Touch Steering:</strong> Use voice recording
                or touch prompts to guide refactors, inspect file trees, and review diffs without fighting a tiny
                virtual keyboard.
              </p>
            </div>
          </CardContent>
        </Card>

        <Card className="flex flex-col justify-between">
          <CardHeader className="space-y-2">
            <p className="text-sm font-medium text-primary">Verified Android Distribution</p>
            <CardTitle>Signed ARM64 APK with cryptographic in-app updates.</CardTitle>
            <CardDescription>
              Orch Mobile is built natively for Android <code>arm64-v8a</code> devices with built-in cryptographic
              update verification.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                <strong className="font-medium text-foreground">Direct Installation:</strong> Download{' '}
                <code>Orch.apk</code> directly on your Android 12+ phone or tablet and open to install.
              </p>
            </div>
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                <strong className="font-medium text-foreground">Verified Auto-Updates:</strong> Orch Mobile verifies
                release signatures and integrity before installing any application update.
              </p>
            </div>
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                <strong className="font-medium text-foreground">Direct App Return:</strong> Connecting GitHub or
                workspace connectors opens your system browser and returns directly to Orch Mobile once authorized.
              </p>
            </div>
          </CardContent>
          <CardFooter className="flex flex-wrap gap-2.5 bg-transparent pt-2 pb-5">
            {/* <Button nativeButton={false} render={<a href={DOWNLOAD_LINKS.androidApk} />}>
              <AndroidIcon />
              <span>Download Orch.apk</span>
            </Button> */}
            <Button disabled>
              <AndroidIcon />
              <span>Android (Coming Soon)</span>
            </Button>
            <Button
              variant="outline"
              nativeButton={false}
              render={<a href={DOWNLOAD_LINKS.githubReleases} rel="noopener noreferrer" />}
            >
              View Release Manifests
            </Button>
          </CardFooter>
        </Card>
      </section>

      <PageSection
        kicker="Workspace Connectors on Mobile"
        title="Authorize GitHub, Drive, Gmail, Jira, and Slack from your phone"
        description="Link or manage your workspace integrations directly inside Orch Mobile. Every connector uses system-browser OAuth 2.0 and stages external actions for your explicit review."
      >
        <ConnectorGrid />
      </PageSection>

      <PageSection
        kicker="Reasoning Modes"
        title="Full Low, Medium, and High thinking control on Android"
        description="Your $20/month complimentary compute credit works seamlessly across Orch Desktop and Orch Mobile. Choose the exact thinking depth for each turn right from the mobile composer."
      >
        <ThinkingTable />
      </PageSection>

      <PageSection
        kicker="All Platforms"
        title="Download Orch for Desktop and Mobile"
        description="Run Orch across your Mac, Windows workstation, and Android device with one unified account."
      >
        <PlatformDownloadGrid />
      </PageSection>

      <DispatchBanner />
    </PageShell>
  )
}
