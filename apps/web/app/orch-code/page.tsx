import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, CheckCircle2 } from 'lucide-react'
import {
  ConnectorGrid,
  DispatchBanner,
  DownloadButtons,
  JsonLd,
  PageHero,
  PageSection,
  PageShell,
  PlatformDownloadGrid,
  ThinkingTable,
} from '@/components/marketing'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { buildBreadcrumbJsonLd, buildPageMetadata } from '@/lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Orch Desktop — Download for macOS (Apple Silicon & Intel) & Windows',
  description:
    'Download Orch Desktop for macOS (Apple Silicon ARM64 & Intel x64) and Windows (x64). Native agentic software engineering workspace with GitHub, Drive, Gmail, Jira, and Slack connectors and $20/month free compute.',
  path: '/orch-code',
  image: '/images/orch-code-workspace.jpg',
  imageAlt: 'Orch Desktop workspace interface on macOS and Windows',
  keywords: [
    'download Orch Desktop',
    'Orch macOS Apple Silicon DMG',
    'Orch macOS Intel DMG',
    'Orch Windows Setup exe',
    'agentic IDE desktop download',
  ],
})

const breadcrumbJsonLd = buildBreadcrumbJsonLd([
  { name: 'Orch', path: '/' },
  { name: 'Orch Desktop', path: '/orch-code' },
])

export default function OrchDesktopPage() {
  return (
    <PageShell>
      <JsonLd data={breadcrumbJsonLd} />

      <PageHero
        kicker="macOS (Apple Silicon & Intel) · Windows x64 · $20/mo Free Compute"
        title="Orch Desktop: Native agentic engineering for local and cloud repositories."
        description={
          <>
            Built for engineers who work across real multi-file repositories.{' '}
            <strong className="font-medium text-foreground">Orch Desktop</strong> runs natively on{' '}
            <strong className="font-medium text-foreground">macOS</strong> and{' '}
            <strong className="font-medium text-foreground">Windows</strong>, combining local filesystem execution and
            remote cloud workspaces with <strong className="font-medium text-foreground">Low, Medium, and High</strong>{' '}
            thinking modes and user-authorized connectors for{' '}
            <strong className="font-medium text-foreground">GitHub</strong>,{' '}
            <strong className="font-medium text-foreground">Google Drive</strong>,{' '}
            <strong className="font-medium text-foreground">Gmail</strong>,{' '}
            <strong className="font-medium text-foreground">Jira</strong>, and{' '}
            <strong className="font-medium text-foreground">Slack</strong>.
          </>
        }
        metrics={[
          ['$20 / mo', 'complimentary compute'],
          ['3 Builds', 'macOS & Windows'],
          ['Protected', 'encrypted credential storage'],
        ]}
        actions={<DownloadButtons includeMobile={false} />}
        footnote={
          <>
            Looking for Android?{' '}
            <Link href="/mobile" className="font-medium text-foreground underline underline-offset-4">
              Download Orch Mobile for Android (arm64-v8a) →
            </Link>
          </>
        }
      />

      <PageSection
        kicker="Direct Installers"
        title="Choose your desktop or mobile build"
        description="Download the signed installer for your machine. Sign in through your default browser to protect your session and activate your $20/month compute balance."
      >
        <PlatformDownloadGrid />
      </PageSection>

      <section className="grid gap-6 border-t pt-10 lg:grid-cols-2">
        <Card>
          <CardHeader className="space-y-2">
            <p className="text-sm font-medium text-primary">Local &amp; Cloud Execution</p>
            <CardTitle>Work on local directories or cloud GitHub branches without switching tools.</CardTitle>
            <CardDescription>
              Open any local repository on your macOS or Windows filesystem for immediate indexing, terminal command
              execution, and multi-file editing—or launch a cloud workspace connected to your GitHub repositories that
              stays accessible from both Orch Desktop and Orch Mobile.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                <strong className="font-medium text-foreground">Interactive Multi-File Diffs:</strong> Review every
                proposed insertion, deletion, and file rename before applying or committing changes.
              </p>
            </div>
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                <strong className="font-medium text-foreground">Integrated Terminal &amp; Build Loops:</strong> Let Orch
                run compilers, test suites, and linters to verify its own changes before presenting the final patch.
              </p>
            </div>
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                <strong className="font-medium text-foreground">Document &amp; Media Inspection:</strong> Preview PDFs,
                Word docs, spreadsheets, slide decks, and images directly inside your workspace panes.
              </p>
            </div>
          </CardContent>
        </Card>

        <Card className="flex flex-col justify-between">
          <CardHeader className="space-y-2">
            <p className="text-sm font-medium text-primary">Browser-Based Sign-In</p>
            <CardTitle>Hardware-2FA friendly authentication and encrypted credentials.</CardTitle>
            <CardDescription>
              Orch Desktop never asks for raw third-party passwords. Account sign-in, GitHub authorization, and
              workspace connector flows always run securely in your default browser.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                <strong className="font-medium text-foreground">Account Sign-In:</strong> Completes OAuth 2.0 in your
                browser and stores your session securely using platform-level protection.
              </p>
            </div>
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                <strong className="font-medium text-foreground">GitHub OAuth:</strong> Links your GitHub account for
                repository cloning, branch creation, and pull request workflows.
              </p>
            </div>
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                <strong className="font-medium text-foreground">Workspace Connectors:</strong> Grants scoped access to
                Google Drive, Gmail, Jira, and Slack with one-click revocation at any time.
              </p>
            </div>
          </CardContent>
          <CardFooter className="bg-transparent pt-2 pb-5">
            <Button variant="outline" nativeButton={false} render={<Link href="/security" />}>
              <span>Read Security &amp; OAuth Architecture</span>
              <ArrowRight className="size-4" />
            </Button>
          </CardFooter>
        </Card>
      </section>

      <PageSection
        kicker="Connected Engineering Context"
        title="Five native connectors built into your desktop workflow"
        description="Pull specifications from Google Drive, customer bug reports from Gmail, acceptance criteria from Jira, and team context from Slack directly into your coding session."
      >
        <ConnectorGrid />
      </PageSection>

      <PageSection
        kicker="Reasoning Control"
        title="Switch between Low, Medium, and High thinking on any turn"
        description="Match reasoning depth to task complexity so your complimentary $20/month compute balance powers hundreds of engineering turns every month."
      >
        <ThinkingTable />
      </PageSection>

      <DispatchBanner
        heading="Ready to install Orch Desktop?"
        description="Download Orch for macOS or Windows, or pair it with Orch Mobile on Android."
      />
    </PageShell>
  )
}
