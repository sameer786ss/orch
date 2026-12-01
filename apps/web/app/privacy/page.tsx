import type { Metadata } from 'next'
import Link from 'next/link'
import {
  JsonLd,
  LegalArticle,
  LegalHubList,
  PageHero,
  PageShell,
} from '@/components/marketing'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { buildBreadcrumbJsonLd, buildPageMetadata } from '@/lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Privacy Policy — Google OAuth Limited Use & Data Protection',
  description:
    'Comprehensive Privacy Policy for Orch, Orch Desktop, and Orch Mobile, covering Google API Services User Data Policy (Limited Use), zero ad tracking, GDPR, and CCPA rights.',
  path: '/privacy',
  keywords: [
    'Orch Privacy Policy',
    'Orch data privacy',
    'Google API Limited Use policy',
    'zero model training code privacy',
  ],
})

const breadcrumbJsonLd = buildBreadcrumbJsonLd([
  { name: 'Orch', path: '/' },
  { name: 'Privacy Policy', path: '/privacy' },
])

export default function PrivacyPolicyPage() {
  return (
    <PageShell>
      <JsonLd data={breadcrumbJsonLd} />

      <PageHero
        kicker="Google API Limited Use Compliant · Zero Model Training"
        title="Privacy Policy"
        description={
          <>
            Effective Date: 7 November 2026. This Privacy Policy describes how{' '}
            <strong className="font-medium text-foreground">Orch</strong> (&ldquo;Orch&rdquo;, &ldquo;we&rdquo;,
            &ldquo;us&rdquo;, or &ldquo;our&rdquo;) collects, uses, protects, retains, and discloses information when
            you visit our website, download or use the{' '}
            <strong className="font-medium text-foreground">Orch Desktop Application</strong> (macOS &amp; Windows) or
            the <strong className="font-medium text-foreground">Orch Mobile Application</strong> (Android), or authorize
            workspace integrations.
          </>
        }
        metrics={[
          ['Limited Use', 'Google API Policy compliant'],
          ['0 Training', 'never train on private data'],
          ['GDPR & CCPA', 'full global privacy rights'],
        ]}
        footnote={
          <>
            Data Controller: Orch · Privacy &amp; Data Protection Contact:{' '}
            <a href="mailto:sameer@orch.live" className="font-medium text-foreground underline underline-offset-4">
              sameer@orch.live
            </a>
          </>
        }
      />

      <section className="grid gap-10 border-t pt-10 lg:grid-cols-12">
        <LegalArticle>
          <section>
            <h2>1. Scope and Applicability</h2>
            <p>
              Orch is committed to protecting the privacy, confidentiality, and intellectual property of software
              developers and website visitors. This Privacy Policy applies to all websites, desktop and mobile software
              applications, email correspondence, authentication callbacks, and services operated by Orch. By accessing
              our website or using Orch, you acknowledge that you have read and understood the practices described in
              this policy.
            </p>
          </section>

          <section>
            <h2>2. Information We Collect</h2>
            <p>
              We adhere to a strict data-minimization principle and only collect information necessary to deliver our
              software, synchronize your workspaces, and administer your monthly compute allocation:
            </p>
            <ul>
              <li>
                <strong>Account &amp; Profile Information:</strong> When you sign in to Orch to activate your account
                and receive your complimentary $20/month compute allocation, we collect your basic account identifier
                (such as your name, email address, and authentication provider identifier).
              </li>
              <li>
                <strong>Authorized Workspace Connector Data:</strong> When you explicitly choose to link third-party
                services—such as GitHub, Google Drive, Gmail, Jira, or Slack—to Orch, the application accesses only the
                specific repositories, documents, issues, messages, or threads that you request during an active session.
              </li>
              <li>
                <strong>Compute &amp; Usage Metering Records:</strong> To administer the complimentary $20/month compute
                credit and apply your selected thinking mode (Low, Medium, or High), we track usage and remaining credit
                balances for your account.
              </li>
              <li>
                <strong>Direct Email Communications:</strong> When you email <code>sameer@orch.live</code> for support
                or security inquiries, we process your email address and message contents solely to respond to you.
              </li>
              <li>
                <strong>Standard Web Delivery Logs:</strong> On public web pages, standard hosting access logs (such as
                IP address, browser user-agent, requested path, and timestamp) may be processed strictly for security,
                abuse prevention, and operational reliability.
              </li>
            </ul>
          </section>

          <section>
            <h2>3. Google API Services User Data Policy &amp; Limited Use Compliance</h2>
            <p>
              Orch’s use and transfer to any other app of information received from Google APIs will adhere to the{' '}
              <strong>Google API Services User Data Policy</strong>, including the <strong>Limited Use</strong>{' '}
              requirements. When you connect your Google Account, Google Drive, or Gmail to Orch, we enforce the
              following binding safeguards:
            </p>
            <ul>
              <li>
                <strong>Strict Limitation to User-Facing Features:</strong> Information accessed via Google OAuth scopes
                (including Google Sign-In, Google Drive documents, and Gmail threads) is used exclusively to provide or
                improve user-facing features that are prominent and explicitly initiated by you within the Orch
                interface.
              </li>
              <li>
                <strong>Absolute Prohibition on AI/ML Model Training:</strong> Orch never uses, transfers, aggregates, or
                retains user data obtained from Google APIs to train, fine-tune, or improve generalized artificial
                intelligence or machine learning models.
              </li>
              <li>
                <strong>Prohibition on Advertising &amp; Data Broker Transfers:</strong> Google Workspace data obtained
                through OAuth scopes is never used for serving advertisements, personalized retargeting,
                creditworthiness assessment, or market research, and is never sold, rented, or disclosed to data brokers
                or advertising networks.
              </li>
              <li>
                <strong>Strict Prohibition on Human Viewing:</strong> No Orch personnel may read or inspect your Google
                Drive files, Gmail messages, or private source code unless (a) we have obtained your affirmative,
                documented consent to investigate a specific support or security issue you reported, (b) it is necessary
                for security abuse prevention and integrity enforcement, or (c) it is required to comply with applicable
                law.
              </li>
              <li>
                <strong>Credential Isolation &amp; Instant Revocation:</strong> Account and workspace credentials are
                protected with encrypted storage, and optional integrations operate under scoped OAuth 2.0 permissions
                tied to your verified account. You may disconnect any integration inside Orch or revoke access via your
                Google Account Security settings (<code>myaccount.google.com/connections</code>) at any time.
              </li>
            </ul>
          </section>

          <section>
            <h2>4. How We Process Source Code and Workspace Context</h2>
            <p>
              When you run an engineering task in Orch using Low, Medium, or High thinking modes, selected code
              snippets and connector context required to answer your prompt are transmitted over encrypted connections
              to fulfill your request. Orch maintains strict zero-retention and non-training commitments: your
              proprietary source code, pull requests, Jira tickets, Slack discussions, Google Drive specifications, and
              Gmail threads are never used to train foundation models and are never shared with other users.
            </p>
          </section>

          <section>
            <h2>5. Advertising, Third-Party Trackers &amp; Cookies</h2>
            <p>
              Orch operates without third-party advertising networks, behavioral tracking pixels, or cross-site
              marketing cookies across both our public website and our desktop and mobile applications. See our{' '}
              <Link href="/cookies">Cookie Policy</Link> for full details.
            </p>
          </section>

          <section>
            <h2>6. Lawful Bases for Processing (EEA, UK &amp; Switzerland)</h2>
            <p>
              If you are located in the European Economic Area (EEA), the United Kingdom, or Switzerland, we process
              your personal data under the following legal bases pursuant to Article 6 of the General Data Protection
              Regulation (GDPR):
            </p>
            <ul>
              <li>
                <strong>Performance of a Contract (Art. 6(1)(b)):</strong> To provide the Orch software, authenticate
                your account, credit your $20/month compute balance, and execute user-requested workspace tasks.
              </li>
              <li>
                <strong>Explicit Consent (Art. 6(1)(a)):</strong> When you voluntarily connect optional third-party OAuth
                integrations (GitHub, Google Drive, Gmail, Jira, Slack) or contact us directly. You may withdraw consent
                at any time.
              </li>
              <li>
                <strong>Legitimate Interests (Art. 6(1)(f)):</strong> To maintain service security, prevent automated
                abuse or fraud against our free compute grant, and ensure operational reliability.
              </li>
              <li>
                <strong>Legal Obligations (Art. 6(1)(c)):</strong> To comply with applicable statutory, tax, regulatory,
                or lawful enforcement obligations.
              </li>
            </ul>
          </section>

          <section>
            <h2>7. Data Retention and Deletion Schedules</h2>
            <p>
              We retain personal information only for as long as necessary to fulfill the purposes outlined in this
              Privacy Policy:
            </p>
            <ul>
              <li>
                <strong>Active Account Records:</strong> Account identifiers and monthly compute credit ledgers are
                retained while your Orch account remains active.
              </li>
              <li>
                <strong>Connector Authorizations:</strong> Disconnecting any workspace integration in Orch immediately
                deletes the connected account authorization and stops further access.
              </li>
              <li>
                <strong>Cloud Workspaces:</strong> Cloud workspace data is isolated to your account and removed when
                projects or sessions are deleted.
              </li>
              <li>
                <strong>Account Erasure Requests:</strong> When you request deletion of your account by emailing{' '}
                <a href="mailto:sameer@orch.live">sameer@orch.live</a>, we permanently delete your account profile and
                associated records within 72 hours, except where narrow retention is strictly required by law.
              </li>
            </ul>
          </section>

          <section>
            <h2>8. Data Sharing and Subprocessors</h2>
            <p>
              Orch does not sell, rent, or trade your personal information. We only share limited data with vetted
              service providers where strictly required to operate our services (such as cloud hosting, authentication,
              and AI processing partners bound by confidentiality and zero-training obligations), or when required by
              valid legal process.
            </p>
          </section>

          <section>
            <h2>9. Your Rights Under GDPR, CCPA/CPRA, and Global Privacy Laws</h2>
            <p>
              Depending on your jurisdiction—including residents of the EEA, UK, Switzerland, California (under
              CCPA/CPRA), Virginia, Colorado, and other states or countries—you have comprehensive rights regarding your
              personal information:
            </p>
            <ul>
              <li>
                <strong>Right to Know &amp; Access:</strong> Request confirmation of whether we process your personal
                data and obtain a portable copy of the information we hold about you.
              </li>
              <li>
                <strong>Right to Correction (Rectification):</strong> Request correction of inaccurate or incomplete
                personal information.
              </li>
              <li>
                <strong>Right to Deletion (Erasure):</strong> Request permanent deletion of your account and personal data
                (&ldquo;right to be forgotten&rdquo;).
              </li>
              <li>
                <strong>Right to Revoke OAuth Consent:</strong> Disconnect any third-party integration (Google Drive,
                Gmail, GitHub, Jira, Slack) at any time without penalty.
              </li>
              <li>
                <strong>No Sale of Personal Information:</strong> Orch never sells or shares personal information for
                cross-context behavioral advertising as defined under the CCPA/CPRA.
              </li>
              <li>
                <strong>Right to Non-Discrimination:</strong> Exercising your privacy rights will never result in
                discriminatory treatment or loss of access to your complimentary $20/month compute allocation.
              </li>
            </ul>
            <p>
              To exercise any of these rights, send an email to <a href="mailto:sameer@orch.live">sameer@orch.live</a>.
              We verify and respond to all privacy requests within 15 business days (and within 72 hours for account
              deletion requests).
            </p>
          </section>

          <section>
            <h2>10. Children’s Privacy</h2>
            <p>
              Orch’s website and software applications are designed for software developers and technical professionals
              and are not directed to children under the age of 16. We do not knowingly collect personal information from
              children under 16. If we become aware that a child has provided personal data, we will delete it
              immediately.
            </p>
          </section>

          <section>
            <h2>11. Changes to This Privacy Policy &amp; Contact Information</h2>
            <p>
              We may update this Privacy Policy periodically to reflect new features, regulatory requirements, or
              security enhancements. When we make material changes, we will update the Effective Date at the top of this
              page. For any questions, concerns, or formal data protection inquiries, contact our Privacy Office
              directly at <a href="mailto:sameer@orch.live">sameer@orch.live</a>.
            </p>
          </section>
        </LegalArticle>

        <aside className="space-y-6 lg:col-span-4">
          <Card>
            <CardHeader>
              <CardTitle>Legal &amp; Compliance Hub</CardTitle>
              <CardDescription>
                For immediate data erasure, OAuth revocation assistance, or privacy inquiries, email{' '}
                <a href="mailto:sameer@orch.live" className="font-medium text-foreground underline underline-offset-4">
                  sameer@orch.live
                </a>
                .
              </CardDescription>
            </CardHeader>
            <CardContent>
              <LegalHubList current="privacy" />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Summary of Commitments</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm text-muted-foreground">
              <p>
                <strong className="font-medium text-foreground">Organization:</strong> Orch
              </p>
              <p>
                <strong className="font-medium text-foreground">Privacy Contact:</strong>{' '}
                <a href="mailto:sameer@orch.live" className="font-medium text-foreground underline underline-offset-4">
                  sameer@orch.live
                </a>
              </p>
              <p>
                <strong className="font-medium text-foreground">Google OAuth:</strong> 100% compliant with Google API
                Services User Data Policy &amp; Limited Use requirements.
              </p>
              <p>
                <strong className="font-medium text-foreground">Model Training:</strong> Zero training on user source
                code, Google Drive files, or Gmail messages.
              </p>
              <p>
                <strong className="font-medium text-foreground">Trackers:</strong> Zero third-party advertising scripts
                or behavioral tracking cookies across web and software.
              </p>
              <Separator />
              <div className="flex flex-col gap-2 pt-1">
                <Button nativeButton={false} render={<Link href="/security" />}>
                  Security &amp; OAuth
                </Button>
                <Button variant="outline" nativeButton={false} render={<Link href="/cookies" />}>
                  Cookies &amp; Disclaimer
                </Button>
                <Button variant="outline" nativeButton={false} render={<Link href="/terms" />}>
                  Terms of Service
                </Button>
              </div>
            </CardContent>
          </Card>
        </aside>
      </section>
    </PageShell>
  )
}
