import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, CheckCircle2 } from 'lucide-react'
import { AndroidIcon, AppleIcon, WindowsIcon } from '@/components/icons'
import {
  ConnectorGrid,
  DispatchBanner,
  DownloadButtons,
  FaqSection,
  PageHero,
  PageSection,
  PageShell,
  PlatformDownloadGrid,
  ThinkingTable,
} from '@/components/marketing'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { DOWNLOAD_LINKS } from '@/lib/content'
import { buildPageMetadata } from '@/lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Orch — Native Agentic Engineering Workspace for Desktop & Mobile',
  description:
    'Download Orch for macOS (Apple Silicon & Intel), Windows, and Android. Connect GitHub, Google Drive, Gmail, Jira, and Slack with Low, Medium, and High thinking modes and $20/month in free compute.',
  path: '/',
})

const DESKTOP_HIGHLIGHTS = [
  ['Apple Silicon, Intel & Windows x64', 'Native desktop performance with minimal memory overhead and encrypted credential protection.'],
  ['Local & Cloud Workspaces', 'Seamlessly toggle between local directories and cloud-hosted GitHub branches inside the same interface.'],
  ['Rich File & Diff Inspection', 'Inspect unified diffs, terminal test output, PDFs, spreadsheets, and diagrams in place.'],
] as const

const MOBILE_HIGHLIGHTS = [
  ['Native Android ARM64 Build', 'Signed Android build with verified in-app updates and native system authentication.'],
  ['Persistent Cloud Workspaces', 'Sessions continue running in the cloud even when your phone is locked or switching networks.'],
  ['Voice & Touch Steering', 'Dictate architectural instructions, attach workspace context, and review diffs on a touch-optimized layout.'],
] as const

export default function HomePage() {
  return (
    <PageShell>
      <PageHero
        kicker="$20 / Month Free Compute Included · Desktop & Mobile"
        title="One agentic engineering workspace across Desktop and Mobile."
        description={
          <>
            <strong className="font-medium text-foreground">Orch</strong> pairs a fast native desktop application for{' '}
            <strong className="font-medium text-foreground">macOS</strong> and{' '}
            <strong className="font-medium text-foreground">Windows</strong> with a native{' '}
            <strong className="font-medium text-foreground">Android</strong> app for cloud workspaces on the move. Link{' '}
            <strong className="font-medium text-foreground">GitHub</strong>,{' '}
            <strong className="font-medium text-foreground">Google Drive</strong>,{' '}
            <strong className="font-medium text-foreground">Gmail</strong>,{' '}
            <strong className="font-medium text-foreground">Jira</strong>, and{' '}
            <strong className="font-medium text-foreground">Slack</strong> with calibrated{' '}
            <strong className="font-medium text-foreground">Low, Medium, and High</strong> thinking modes.
          </>
        }
        metrics={[
          ['$20 / mo', 'free compute included'],
          ['4 Platforms', 'macOS, Windows & Android'],
          ['5 Connectors', 'GitHub, Drive, Gmail, Jira, Slack'],
        ]}
        actions={<DownloadButtons />}
        footnote={
          <>
            Zero model training on private repositories · System-browser OAuth 2.0 ·{' '}
            <Link href="/security" className="font-medium text-foreground underline underline-offset-4">
              Security &amp; OAuth Compliance →
            </Link>
          </>
        }
      />

      <PageSection
        id="downloads"
        kicker="Official Platform Releases"
        title="Download Orch for your operating system"
        description="Official signed installers with automatic update verification and instant activation of your $20/month compute balance."
      >
        <PlatformDownloadGrid />
      </PageSection>

      <PageSection
        id="connectors"
        kicker="Workspace Connector System"
        title="Ground every coding session in your real engineering tools"
        description="Stop copying and pasting ticket descriptions, stack traces, and RFCs into chat boxes. Orch links directly to your source control and workspace tools through system-browser OAuth 2.0 and human-in-the-loop approval gates."
      >
        <ConnectorGrid />
      </PageSection>

      <section className="grid gap-6 border-t pt-10 lg:grid-cols-2">
        <Card className="flex flex-col justify-between">
          <CardHeader className="space-y-2">
            <p className="text-sm font-medium text-primary">Orch Desktop · macOS &amp; Windows</p>
            <CardTitle>Full-repository engineering on your local machine or cloud workspaces.</CardTitle>
            <CardDescription>
              Work directly on local repositories on your disk or switch to isolated cloud workspaces backed by your
              GitHub account. Orch indexes your project structure, runs terminal builds and tests, and presents clean
              multi-file diffs before any change is committed.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {DESKTOP_HIGHLIGHTS.map(([title, desc]) => (
              <div key={title} className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
                <p className="text-muted-foreground">
                  <strong className="font-medium text-foreground">{title}:</strong> {desc}
                </p>
              </div>
            ))}
          </CardContent>
          <CardFooter className="flex flex-wrap gap-2.5 bg-transparent pt-2 pb-5">
            <Button nativeButton={false} render={<a href={DOWNLOAD_LINKS.macArm64} />}>
              <AppleIcon />
              <span>macOS (Apple Silicon)</span>
            </Button>
            <Button variant="outline" nativeButton={false} render={<a href={DOWNLOAD_LINKS.macX64} />}>
              <AppleIcon />
              <span>macOS (Intel)</span>
            </Button>
            <Button variant="outline" nativeButton={false} render={<a href={DOWNLOAD_LINKS.windowsExe} />}>
              <WindowsIcon />
              <span>Windows (x64)</span>
            </Button>
            <Button variant="ghost" nativeButton={false} render={<Link href="/orch-code" />}>
              <span>Explore Desktop</span>
              <ArrowRight className="size-4" />
            </Button>
          </CardFooter>
        </Card>

        <Card className="flex flex-col justify-between">
          <CardHeader className="space-y-2">
            <p className="text-sm font-medium text-primary">Orch Mobile · Android ARM64</p>
            <CardTitle>Steer cloud sessions, review diffs, and ship pull requests from your phone.</CardTitle>
            <CardDescription>
              Orch Mobile connects to the same cloud workspaces, GitHub repositories, and OAuth connectors as Orch
              Desktop. Start a refactor at your desk, monitor test execution on your commute, and approve pull requests
              from anywhere.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {MOBILE_HIGHLIGHTS.map(([title, desc]) => (
              <div key={title} className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
                <p className="text-muted-foreground">
                  <strong className="font-medium text-foreground">{title}:</strong> {desc}
                </p>
              </div>
            ))}
          </CardContent>
          <CardFooter className="flex flex-wrap gap-2.5 bg-transparent pt-2 pb-5">
            {/* <Button variant="secondary" nativeButton={false} render={<a href={DOWNLOAD_LINKS.androidApk} />}>
              <AndroidIcon />
              <span>Download Android APK</span>
            </Button> */}
            <Button variant="secondary" disabled>
              <AndroidIcon />
              <span>Android (Coming Soon)</span>
            </Button>
            <Button variant="ghost" nativeButton={false} render={<Link href="/mobile" />}>
              <span>Explore Mobile</span>
              <ArrowRight className="size-4" />
            </Button>
          </CardFooter>
        </Card>
      </section>

      <PageSection
        id="thinking"
        kicker="Calibrated Reasoning Depth · $20/Month Free Compute"
        title="Low, Medium, and High thinking modes built for real repository economics"
        description="Every Orch user receives $20.00 USD in complimentary compute credit every month. Switch thinking depth on any turn so routine edits stay instant and deep architectural reasoning is deployed where it counts."
      >
        <ThinkingTable />
      </PageSection>

      <section className="border-t pt-10">
        <FaqSection />
      </section>

      <DispatchBanner />
    </PageShell>
  )
}
