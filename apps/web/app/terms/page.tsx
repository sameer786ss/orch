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
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { buildBreadcrumbJsonLd, buildPageMetadata } from '@/lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Terms of Service — Orch Desktop, Mobile & $20/mo Compute Grant',
  description:
    'Comprehensive Terms of Service governing your use of Orch, Orch Desktop, Orch Mobile, workspace connectors, intellectual property ownership, and the $20/month free compute allocation.',
  path: '/terms',
  keywords: ['Orch Terms of Service', 'Orch software license', 'Orch $20 free monthly compute terms'],
})

const breadcrumbJsonLd = buildBreadcrumbJsonLd([
  { name: 'Orch', path: '/' },
  { name: 'Terms of Service', path: '/terms' },
])

export default function TermsOfServicePage() {
  return (
    <PageShell>
      <JsonLd data={breadcrumbJsonLd} />

      <PageHero
        kicker="100% Code Ownership · $20/Month Free Compute"
        title="Terms of Service"
        description={
          <>
            Effective Date: 7 November 2026. These Terms of Service (&ldquo;Terms&rdquo;) constitute a binding legal
            agreement between you and <strong className="font-medium text-foreground">Orch</strong> (&ldquo;Orch&rdquo;,
            &ldquo;we&rdquo;, &ldquo;us&rdquo;, or &ldquo;our&rdquo;) governing your access to and use of our website,
            the <strong className="font-medium text-foreground">Orch Desktop Application</strong> (macOS &amp; Windows),
            the <strong className="font-medium text-foreground">Orch Mobile Application</strong> (Android), and all
            associated workspace and cloud services.
          </>
        }
        metrics={[
          ['100% Yours', 'you own all code & outputs'],
          ['$20 / mo', 'complimentary compute grant'],
          ['Multi-OS', 'macOS, Windows & Android'],
        ]}
        footnote={
          <>
            Legal &amp; Licensing Contact:{' '}
            <a href="mailto:sameer@orch.live" className="font-medium text-foreground underline underline-offset-4">
              sameer@orch.live
            </a>
          </>
        }
      />

      <section className="grid gap-10 border-t pt-10 lg:grid-cols-12">
        <LegalArticle>
          <section>
            <h2>1. Acceptance of Terms and Eligibility</h2>
            <p>
              By downloading, installing, accessing, or using Orch or visiting our website, you agree to be bound by
              these Terms and our <Link href="/privacy">Privacy Policy</Link>. You represent that you are at least 16
              years of age and have the legal capacity to enter into a binding contract. If you are using Orch on behalf
              of an employer, company, or organization, you represent that you have authority to bind that entity to
              these Terms.
            </p>
          </section>

          <section>
            <h2>2. Software License for Orch Desktop &amp; Mobile</h2>
            <p>
              Subject to your continuous compliance with these Terms, Orch grants you a personal, worldwide,
              non-exclusive, non-transferable, revocable license to download, install, and run the Orch Desktop
              application on macOS and Windows devices and the Orch Mobile application on Android devices that you own
              or control, and to access our associated agentic workspace and cloud session services for your personal,
              academic, or commercial software development.
            </p>
          </section>

          <section>
            <h2>3. User Accounts and Credential Security</h2>
            <p>
              To activate your complimentary monthly compute credit or link workspace integrations, you may authenticate
              an account with Orch. You are responsible for maintaining the confidentiality of your device credentials,
              account session, and linked third-party accounts. You agree to notify us immediately at{' '}
              <a href="mailto:sameer@orch.live">sameer@orch.live</a> if you suspect any unauthorized use of your account.
            </p>
          </section>

          <section>
            <h2>4. Intellectual Property &amp; 100% Ownership of Your Code</h2>
            <p>
              Orch claims zero ownership over your source code, repositories, engineering documents, or generated
              patches:
            </p>
            <ul>
              <li>
                <strong>Your Inputs:</strong> You (or your organization) retain 100% of all right, title, and interest
                in all source code, files, prompts, tickets, emails, and documents that you open, connect, or submit
                within Orch.
              </li>
              <li>
                <strong>Your Outputs:</strong> Between you and Orch, you own all rights, title, and interest in all code
                diffs, patches, tests, refactoring outputs, and technical summaries generated by Orch in response to your
                prompts.
              </li>
              <li>
                <strong>Orch Platform:</strong> The Orch name, logo, Orch software binaries, and visual interface design
                remain the exclusive intellectual property of Orch.
              </li>
            </ul>
          </section>

          <section>
            <h2>5. Terms Governing the $20/Month Complimentary Compute Credit</h2>
            <p>
              Orch provides every verified user with a complimentary promotional allocation of $20.00 USD in model
              compute credit per monthly billing cycle across Low, Medium, and High thinking modes:
            </p>
            <ul>
              <li>
                <strong>No Mandatory Purchase:</strong> The $20/month compute allocation is provided free of charge to
                support developers evaluating and building with Orch on Desktop and Mobile.
              </li>
              <li>
                <strong>Monthly Cycle &amp; Non-Rollover:</strong> Complimentary credits replenish to $20.00 at the
                start of each monthly cycle. Unused promotional credits expire at the end of each monthly cycle, hold no
                cash redemption value, and cannot be transferred or sold between accounts.
              </li>
              <li>
                <strong>Fair Use &amp; Anti-Abuse Protections:</strong> The $20/month free allocation is intended for
                genuine interactive and agentic software engineering inside the official Orch applications by a single
                human developer. Creating multiple duplicate accounts to bypass monthly limits, extracting raw API
                credentials for external proxy resale, or running automated non-coding farms will result in immediate
                suspension of promotional credits.
              </li>
              <li>
                <strong>Transparent Metering:</strong> Usage is deducted based on model consumption according to the
                thinking depth (Low, Medium, or High) selected for each turn.
              </li>
            </ul>
          </section>

          <section>
            <h2>6. Third-Party Integrations &amp; Connectors (GitHub, Drive, Gmail, Jira, Slack)</h2>
            <p>
              Orch supports native GitHub repository OAuth and optional workspace connectors including Google Drive,
              Gmail, Jira, and Slack. When you link an integration:
            </p>
            <ul>
              <li>
                You authorize Orch to access and process data from that service solely at your direction and in
                accordance with our <Link href="/privacy">Privacy Policy</Link>.
              </li>
              <li>
                Your use of each third-party service remains subject to that provider’s respective terms of service and
                acceptable use policies.
              </li>
              <li>
                You may disconnect or revoke any integration at any time through the Orch interface or your provider’s
                account security settings.
              </li>
            </ul>
          </section>

          <section>
            <h2>7. Human-in-the-Loop Verification &amp; Developer Responsibility</h2>
            <p>
              Orch is an advanced software engineering tool capable of proposing code modifications, running builds and
              tests, and preparing external actions (such as pull requests, issue updates, or channel summaries). Because
              artificial intelligence models can make mistakes or misinterpret edge cases:
            </p>
            <ul>
              <li>
                You are solely responsible for inspecting, testing, and verifying all code diffs, commands, and external
                connector actions before approving them or deploying software to production.
              </li>
              <li>
                You agree to maintain regular version-control backups (such as committed git branches) of all important
                repositories before executing large multi-file refactors.
              </li>
            </ul>
          </section>

          <section>
            <h2>8. Acceptable Use Policy</h2>
            <p>
              You agree not to misuse Orch’s website, software, or compute allocation. Specifically, you must not use
              Orch Desktop, Orch Mobile, or Orch Cloud Workspaces to:
            </p>
            <ul>
              <li>
                Develop, distribute, or execute unauthorized or harmful software designed to disrupt or gain unlawful
                access to external computer systems.
              </li>
              <li>Conduct unauthorized network testing, service disruption, or automated abuse against any third party.</li>
              <li>
                Attempt to reverse-engineer, decompile, or tamper with Orch’s authentication systems, usage limits, or
                security boundaries.
              </li>
              <li>
                Violate applicable export control laws, data protection regulations, or the intellectual property rights
                of others.
              </li>
            </ul>
          </section>

          <section>
            <h2>9. Disclaimer of Warranties</h2>
            <p>
              ORCH DESKTOP, ORCH MOBILE, AND ALL ASSOCIATED SERVICES ARE PROVIDED ON AN &ldquo;AS IS&rdquo; AND
              &ldquo;AS AVAILABLE&rdquo; BASIS WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED. TO THE FULLEST
              EXTENT PERMITTED BY APPLICABLE LAW, ORCH DISCLAIMS ALL WARRANTIES, INCLUDING IMPLIED WARRANTIES OF
              MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, QUIET ENJOYMENT, AND NON-INFRINGEMENT. ORCH DOES NOT
              WARRANT THAT GENERATED CODE WILL BE ERROR-FREE OR THAT SERVICES WILL BE UNINTERRUPTED.
            </p>
          </section>

          <section>
            <h2>10. Limitation of Liability</h2>
            <p>
              TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, IN NO EVENT SHALL ORCH, ITS FOUNDER, ENGINEERS, OR
              AFFILIATES BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR EXEMPLARY DAMAGES, INCLUDING
              DAMAGES FOR LOSS OF PROFITS, GOODWILL, WORK STOPPAGE, DATA, OR SOURCE CODE, ARISING OUT OF OR IN
              CONNECTION WITH YOUR USE OF ORCH OR OUR WEBSITE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGES. OUR
              TOTAL CUMULATIVE LIABILITY FOR ANY CLAIM ARISING UNDER THESE TERMS SHALL NOT EXCEED THE GREATER OF (A) THE
              AMOUNT YOU PAID TO ORCH IN THE TWELVE MONTHS PRECEDING THE CLAIM OR (B) TWENTY US DOLLARS ($20.00).
            </p>
          </section>

          <section>
            <h2>11. Termination and Suspension</h2>
            <p>
              You may stop using Orch and close your account at any time. Orch reserves the right to suspend or
              terminate access to promotional compute credits or services if you materially breach these Terms or engage
              in fraudulent abuse of our infrastructure. Upon termination, your ownership of all code and diffs you
              previously created remains completely unaffected.
            </p>
          </section>

          <section>
            <h2>12. Governing Law, Updates &amp; Contact Information</h2>
            <p>
              We may revise these Terms from time to time by posting an updated version on this page with a revised
              Effective Date. For any legal questions, notices, or support inquiries regarding these Terms, please
              contact Orch at <a href="mailto:sameer@orch.live">sameer@orch.live</a>.
            </p>
          </section>
        </LegalArticle>

        <aside className="space-y-6 lg:col-span-4">
          <Card>
            <CardHeader>
              <CardTitle>Legal &amp; Compliance Hub</CardTitle>
            </CardHeader>
            <CardContent>
              <LegalHubList current="terms" />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Key Terms at a Glance</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm text-muted-foreground">
              <p>
                <strong className="font-medium text-foreground">Code Ownership:</strong> 100% retained by you.
              </p>
              <p>
                <strong className="font-medium text-foreground">Free Compute:</strong> $20/month per developer, reset
                monthly at $0 cost.
              </p>
              <p>
                <strong className="font-medium text-foreground">Desktop:</strong> macOS (Apple Silicon &amp; Intel)
                &amp; Windows (x64).
              </p>
              <p>
                <strong className="font-medium text-foreground">Mobile:</strong> Android (arm64-v8a APK).
              </p>
              <p>
                <strong className="font-medium text-foreground">Contact:</strong>{' '}
                <a href="mailto:sameer@orch.live" className="font-medium text-foreground underline underline-offset-4">
                  sameer@orch.live
                </a>
              </p>
              <Separator />
              <div className="flex flex-col gap-2 pt-1">
                <Button nativeButton={false} render={<Link href="/orch-code" />}>
                  Download Desktop
                </Button>
                <Button variant="secondary" nativeButton={false} render={<Link href="/mobile" />}>
                  Download Mobile
                </Button>
                <Button variant="outline" nativeButton={false} render={<Link href="/privacy" />}>
                  Privacy Policy
                </Button>
              </div>
            </CardContent>
          </Card>
        </aside>
      </section>
    </PageShell>
  )
}
