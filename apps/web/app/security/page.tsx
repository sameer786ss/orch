import type { Metadata } from 'next'
import Link from 'next/link'
import {
  ConnectorGrid,
  JsonLd,
  LegalArticle,
  LegalHubList,
  PageHero,
  PageShell,
} from '@/components/marketing'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { buildBreadcrumbJsonLd, buildPageMetadata } from '@/lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Security, Trust & OAuth Data Governance',
  description:
    'Security practices, OAuth 2.0 authorization, encrypted credential protection, Google API Limited Use governance, and workspace connector safeguards for Orch Desktop and Mobile.',
  path: '/security',
  keywords: [
    'Orch Security',
    'Orch OAuth',
    'Google API Limited Use compliance',
    'workspace connector security',
  ],
})

const breadcrumbJsonLd = buildBreadcrumbJsonLd([
  { name: 'Orch', path: '/' },
  { name: 'Security & OAuth Governance', path: '/security' },
])

export default function SecurityPage() {
  return (
    <PageShell>
      <JsonLd data={breadcrumbJsonLd} />

      <PageHero
        kicker="System-Browser OAuth 2.0 · Zero Model Training"
        title="Security & OAuth Compliance"
        description={
          <>
            Orch is built for professional software engineers who require strict protection over their proprietary
            source code, credentials, and connected workspace accounts (
            <strong className="font-medium text-foreground">GitHub</strong>,{' '}
            <strong className="font-medium text-foreground">Google Drive</strong>,{' '}
            <strong className="font-medium text-foreground">Gmail</strong>,{' '}
            <strong className="font-medium text-foreground">Jira</strong>, and{' '}
            <strong className="font-medium text-foreground">Slack</strong>). Here is how Orch safeguards your data
            across Desktop and Mobile.
          </>
        }
        metrics={[
          ['OAuth 2.0', 'browser-based sign-in'],
          ['0 Training', 'strict non-training guarantee'],
          ['Encrypted', 'end-to-end encrypted transit'],
        ]}
        footnote={
          <>
            Security Team &amp; Vulnerability Disclosure:{' '}
            <a href="mailto:sameer@orch.live" className="font-medium text-foreground underline underline-offset-4">
              sameer@orch.live
            </a>
          </>
        }
      />

      <section className="grid gap-10 border-t pt-10 lg:grid-cols-12">
        <LegalArticle>
          <section>
            <h2>1. Defense-in-Depth Security Philosophy</h2>
            <p>
              An agentic coding workspace operates at the intersection of your source code and your engineering
              collaboration tools. At Orch, our security model is founded on three non-negotiable pillars: least-privilege
              authorization, strict credential isolation, and explicit human-in-the-loop verification for external
              actions.
            </p>
          </section>

          <section>
            <h2>2. OAuth 2.0 Authorization &amp; Credential Protection</h2>
            <p>
              When you sign in to Orch, connect your GitHub account, or link an external workspace integration (Google
              Drive, Gmail, Jira, or Slack), Orch never asks for raw third-party passwords:
            </p>
            <ul>
              <li>
                <strong>Browser-Based OAuth 2.0:</strong> Sign-in, GitHub authorization, and connector consent flows open
                in your default browser with full passkey and hardware 2FA support.
              </li>
              <li>
                <strong>Direct App Return:</strong> Once consent completes, you are returned directly to Orch Desktop or
                Orch Mobile without storing sensitive authorization parameters in your browsing session.
              </li>
              <li>
                <strong>Encrypted Credential Protection:</strong> Session and integration credentials are protected with
                platform-standard encryption, and optional third-party connectors can be disconnected in one click at
                any time.
              </li>
            </ul>
          </section>

          <section>
            <h2>3. Connector Scope Transparency (GitHub, Drive, Gmail, Jira, Slack)</h2>
            <p>
              Orch only requests permissions when you explicitly choose to enable a specific connector, and limits each
              integration to clear engineering workflows:
            </p>
            <ConnectorGrid />
          </section>

          <section>
            <h2>4. Google OAuth Verification &amp; Limited Use Governance</h2>
            <p>
              Orch’s integration with Google Workspace APIs (including Google Sign-In, Google Drive, and Gmail) is
              engineered in strict compliance with the <strong>Google API Services User Data Policy</strong> and its{' '}
              <strong>Limited Use</strong> requirements:
            </p>
            <ul>
              <li>
                <strong>User-Initiated Access Only:</strong> Orch only reads Google Drive documents or Gmail threads
                when you explicitly reference or attach them to an active engineering task.
              </li>
              <li>
                <strong>Zero Model Training:</strong> Google user data is never used to train, fine-tune, or improve
                generalized artificial intelligence or machine learning models.
              </li>
              <li>
                <strong>Zero Ad-Tech Transfer:</strong> Google user data is never shared with advertising networks,
                analytics brokers, or third-party marketers.
              </li>
              <li>
                <strong>Immediate Revocation:</strong> Disconnecting Google Drive or Gmail in Orch—or via your Google
                Account Connections page—immediately terminates access and revokes the connected account.
              </li>
            </ul>
          </section>

          <section>
            <h2>5. Human-in-the-Loop Approval Gates</h2>
            <p>
              Whenever an autonomous session processes external text (such as a customer bug report in Gmail or a public
              GitHub issue), Orch enforces strict boundary controls. Outbound mutating actions—such as pushing a branch,
              opening a pull request, modifying a Jira ticket, sending an email, or posting a message to Slack—are
              gated by explicit user authorization.
            </p>
          </section>

          <section>
            <h2>6. Cloud Workspace Isolation &amp; Verified App Updates</h2>
            <p>
              Cloud workspaces operate in isolated environments over encrypted connections. Both Orch Desktop (macOS
              &amp; Windows) and Orch Mobile (Android) verify release signatures before applying any application update.
            </p>
          </section>

          <section>
            <h2>7. Responsible Vulnerability Disclosure Program</h2>
            <p>
              Orch values the work of independent security researchers. If you believe you have discovered a security
              vulnerability in Orch Desktop, Orch Mobile, or our website, please report it directly to{' '}
              <a href="mailto:sameer@orch.live">sameer@orch.live</a> with a clear description and reproduction steps. We
              review and acknowledge all legitimate security reports within 24 hours and work promptly to remediate
              verified findings.
            </p>
          </section>
        </LegalArticle>

        <aside className="space-y-6 lg:col-span-4">
          <Card>
            <CardHeader>
              <CardTitle>Legal &amp; Compliance Hub</CardTitle>
              <CardDescription>
                Review our privacy, security, and platform governance policies.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <LegalHubList current="security" />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Security Contacts</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm text-muted-foreground">
              <p>
                <strong className="font-medium text-foreground">Security Desk:</strong>{' '}
                <a href="mailto:sameer@orch.live" className="font-medium text-foreground underline underline-offset-4">
                  sameer@orch.live
                </a>
              </p>
              <p>
                <strong className="font-medium text-foreground">Response Target:</strong> Under 24 hours for
                vulnerability and OAuth inquiries.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Related Documentation</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              <Button nativeButton={false} render={<Link href="/privacy" />}>
                Privacy &amp; Limited Use
              </Button>
              <Button variant="outline" nativeButton={false} render={<Link href="/terms" />}>
                Terms of Service
              </Button>
              <Button variant="outline" nativeButton={false} render={<Link href="/cookies" />}>
                Cookies &amp; Disclaimer
              </Button>
              <Button variant="ghost" nativeButton={false} render={<Link href="/orch-code" />}>
                Orch Desktop
              </Button>
              <Button variant="ghost" nativeButton={false} render={<Link href="/mobile" />}>
                Orch Mobile
              </Button>
            </CardContent>
          </Card>
        </aside>
      </section>
    </PageShell>
  )
}
