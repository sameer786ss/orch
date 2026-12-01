import type { Metadata } from 'next'
import { CheckCircle2 } from 'lucide-react'
import {
  DispatchBanner,
  DownloadButtons,
  JsonLd,
  LegalArticle,
  LegalHubList,
  PageHero,
  PageShell,
} from '@/components/marketing'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { buildBreadcrumbJsonLd, buildPageMetadata } from '@/lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'About Orch — Agentic Engineering Workspace for Desktop & Mobile',
  description:
    'Learn about Orch, our native agentic software engineering workspace for macOS, Windows, and Android, our $20/month universal developer compute commitment, and our privacy governance.',
  path: '/about',
  keywords: ['About Orch', 'Sameer Orch', 'Orch mission', 'agentic software engineering workspace'],
})

const breadcrumbJsonLd = buildBreadcrumbJsonLd([
  { name: 'Orch', path: '/' },
  { name: 'About Orch', path: '/about' },
])

const COMMITMENTS = [
  ['Native Performance Across Devices', 'Orch is engineered natively for macOS (Apple Silicon & Intel), Windows (x64), and Android (ARM64).'],
  ['Universal Developer Access ($20/Month Free)', 'Every registered Orch user receives $20.00 USD of complimentary compute credit every month at zero cost.'],
  ['Uncompromising Data Privacy', 'Your proprietary source code, documents, and communications belong exclusively to you. Orch never trains AI models on your private workspace data.'],
  ['Full Regulatory & Platform Compliance', 'Orch adheres strictly to the Google API Services User Data Policy (Limited Use), GDPR, CCPA/CPRA, and zero-ad-tracker delivery.'],
] as const

export default function AboutPage() {
  return (
    <PageShell>
      <JsonLd data={breadcrumbJsonLd} />

      <PageHero
        kicker="Independent Software Engineering Organization"
        title="We build Orch for engineers shipping across Desktop and Mobile."
        description={
          <>
            Orch is an independent software engineering organization founded by Sameer. We build{' '}
            <strong className="font-medium text-foreground">Orch</strong>—a native agentic software engineering
            workspace for <strong className="font-medium text-foreground">macOS</strong>,{' '}
            <strong className="font-medium text-foreground">Windows</strong>, and{' '}
            <strong className="font-medium text-foreground">Android</strong> that connects directly to your
            repositories and collaboration tools.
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
            Direct Contact &amp; Inquiries:{' '}
            <a href="mailto:sameer@orch.live" className="font-medium text-foreground underline underline-offset-4">
              sameer@orch.live
            </a>
          </>
        }
      />

      <section className="grid gap-10 border-t pt-10 lg:grid-cols-12">
        <LegalArticle>
          <section>
            <h2>1. Why We Built Orch</h2>
            <p>
              Modern software engineering spans local repositories, cloud branches, design documents, issue trackers, and
              team channels. Yet most developer tools trap you inside a single desktop editor or require constant manual
              copy-pasting between browser tabs and chat windows.
            </p>
            <p>
              Orch unifies local and cloud engineering into one cohesive workspace across{' '}
              <strong>Orch Desktop</strong> (macOS &amp; Windows) and <strong>Orch Mobile</strong> (Android). Whether
              you are refactoring a local codebase at your desk or reviewing diffs and shipping a pull request from your
              phone, your projects, connectors, and sessions stay in sync.
            </p>
          </section>

          <section>
            <h2>2. The $20/Month Universal Compute Grant</h2>
            <p>
              Orch combines a structured multi-file engineering environment with calibrated{' '}
              <strong>Low, Medium, and High</strong> thinking modes and user-authorized connectors for{' '}
              <strong>GitHub, Google Drive, Gmail, Jira, and Slack</strong>.
            </p>
            <p>
              We believe every software engineer, student, and independent builder should be able to run an agentic
              workspace on real repositories without financial friction. That is why Orch provides every user with
              $20.00 USD of complimentary monthly compute credit at zero cost. By pairing transparent token accounting
              with per-turn thinking modes, Orch enables developers to complete hundreds of real engineering tasks each
              month within their free allocation.
            </p>
          </section>

          <section>
            <h2>3. Governance, Privacy &amp; Industry Compliance</h2>
            <p>
              Building software that connects to a developer’s source control, issue trackers, documents, and email
              requires institutional trust. Orch is structured from the ground up around strict compliance and data
              minimization:
            </p>
            <ul>
              <li>
                <strong>Google OAuth &amp; Limited Use Compliance:</strong> Whenever a user links Google Workspace
                services (such as Google Drive or Gmail) to Orch, access is governed by explicit user consent and
                adheres strictly to the Google API Services User Data Policy, including all Limited Use requirements.
                Workspace data is never used for advertising, never sold to third parties, and never used to train AI
                models.
              </li>
              <li>
                <strong>Zero Ad Scripts:</strong> Both our public website and our desktop and mobile applications run
                without third-party advertising scripts, behavioral tracking pixels, or data brokers.
              </li>
              <li>
                <strong>Global Privacy Rights:</strong> We honor data access, portability, correction, and erasure
                requests from users worldwide under GDPR, UK GDPR, CCPA/CPRA, and applicable international privacy laws.
              </li>
            </ul>
          </section>

          <section id="contact" className="scroll-mt-20">
            <h2>4. Contacting Orch</h2>
            <p>
              We welcome direct communication from developers, security auditors, and engineering teams. Every message
              sent to our official contact address is reviewed directly by our core team:
            </p>
            <ul>
              <li>
                <strong>General Inquiries, Support &amp; Feedback:</strong>{' '}
                <a href="mailto:sameer@orch.live">sameer@orch.live</a>
              </li>
              <li>
                <strong>Privacy, Data Protection (DPO) &amp; OAuth Compliance:</strong>{' '}
                <a href="mailto:sameer@orch.live">sameer@orch.live</a>
              </li>
              <li>
                <strong>Security Advisories &amp; Responsible Disclosure:</strong>{' '}
                <a href="mailto:sameer@orch.live">sameer@orch.live</a>
              </li>
            </ul>
          </section>
        </LegalArticle>

        <aside className="space-y-6 lg:col-span-4">
          <Card>
            <CardHeader>
              <CardTitle>Core Commitments</CardTitle>
              <CardDescription>How we design and operate Orch for working engineering teams.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm text-muted-foreground">
              {COMMITMENTS.map(([title, desc]) => (
                <div key={title} className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
                  <p>
                    <strong className="font-medium text-foreground">{title}:</strong> {desc}
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Organization Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm text-muted-foreground">
              <p>
                <strong className="font-medium text-foreground">Name:</strong> Orch
              </p>
              <p>
                <strong className="font-medium text-foreground">Founder &amp; Lead:</strong> Sameer
              </p>
              <p>
                <strong className="font-medium text-foreground">Contact Desk:</strong>{' '}
                <a href="mailto:sameer@orch.live" className="font-medium text-foreground underline underline-offset-4">
                  sameer@orch.live
                </a>
              </p>
              <p>
                <strong className="font-medium text-foreground">Applications:</strong> Orch Desktop (macOS &amp;
                Windows) &amp; Orch Mobile (Android)
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Legal &amp; Compliance Hub</CardTitle>
            </CardHeader>
            <CardContent>
              <LegalHubList current="about" />
            </CardContent>
          </Card>
        </aside>
      </section>

      <DispatchBanner />
    </PageShell>
  )
}
