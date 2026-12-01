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
import { buildBreadcrumbJsonLd, buildPageMetadata } from '@/lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Cookie Policy & Platform Disclaimer',
  description:
    'Cookie Policy, strict zero-tracker security disclosure, and third-party trademark disclaimer for Orch.',
  path: '/cookies',
  keywords: ['Orch Cookie Policy', 'Orch privacy standards', 'zero tracker SaaS'],
})

const breadcrumbJsonLd = buildBreadcrumbJsonLd([
  { name: 'Orch', path: '/' },
  { name: 'Cookies & Platform Policy', path: '/cookies' },
])

export default function CookiesPolicyPage() {
  return (
    <PageShell>
      <JsonLd data={breadcrumbJsonLd} />

      <PageHero
        kicker="Zero Third-Party Trackers · Strict First-Party Policy"
        title="Cookie Policy & Platform Disclaimer"
        description={
          <>
            Effective Date: 7 November 2026. This policy explains how{' '}
            <strong className="font-medium text-foreground">Orch</strong> handles browser storage and cookies across our
            website and OAuth callback routes, and why we enforce a strict zero-tracker policy across web, desktop, and
            mobile.
          </>
        }
        metrics={[
          ['0 Trackers', 'no third-party ad scripts'],
          ['First-Party', 'strict origin security rules'],
          ['Minimal', 'only essential session storage'],
        ]}
        footnote={
          <>
            Publisher: Orch · Compliance Contact:{' '}
            <a href="mailto:sameer@orch.live" className="font-medium text-foreground underline underline-offset-4">
              sameer@orch.live
            </a>
          </>
        }
      />

      <section className="grid gap-10 border-t pt-10 lg:grid-cols-12">
        <LegalArticle>
          <section>
            <h2>1. What Are Cookies and How Orch Uses Them</h2>
            <p>
              Cookies are small text files stored by your browser. Many websites load third-party analytics, behavioral
              retargeting pixels, and advertising cookies by default. Orch takes the opposite approach: our public
              website does not set non-essential tracking cookies, does not load third-party ad scripts, and does not
              sell visitor browsing profiles.
            </p>
          </section>

          <section>
            <h2>2. Strict Boundary Across Public Pages, OAuth Routes &amp; Orch Software</h2>
            <p>Orch enforces strict isolation across all properties:</p>
            <ul>
              <li>
                <strong>Public Product &amp; Legal Pages:</strong> Delivered with strict first-party script and network
                security policies that prevent third-party ad networks or tracking scripts from executing.
              </li>
              <li>
                <strong>Authentication Return Pages:</strong> Excluded from search indexing and designed solely to
                return you to Orch Desktop or Orch Mobile after sign-in without tracking cookies.
              </li>
              <li>
                <strong>Orch Desktop &amp; Mobile Applications:</strong> Contain zero advertising SDKs, zero third-party
                ad cookies, and zero behavioral tracking pixels.
              </li>
            </ul>
          </section>

          <section>
            <h2>3. Strictly Necessary Infrastructure Storage</h2>
            <p>
              While Orch sets no marketing or behavioral tracking cookies, your browser or hosting infrastructure may use
              strictly necessary technical mechanisms (such as essential session security and abuse protection) solely to
              deliver pages securely, alongside local theme preference storage.
            </p>
          </section>

          <section>
            <h2>4. Browser Privacy Controls</h2>
            <p>
              Every modern web browser (including Google Chrome, Apple Safari, Mozilla Firefox, Microsoft Edge, and
              Brave) lets you inspect, block, or clear cookies and site data at any time. Blocking cookies in your
              browser will never restrict your ability to browse Orch product pages or download Orch installers.
            </p>
          </section>

          <section>
            <h2>5. Platform &amp; Third-Party Trademarks Disclaimer</h2>
            <p>
              References to third-party platforms and integrations—including GitHub, Google Drive, Gmail, Jira, Slack,
              Apple, macOS, Microsoft, Windows, and Android—are purely descriptive of supported operating systems and
              user-authorized connectors in Orch. All product names, logos, and brands are property of their respective
              owners, and their inclusion does not imply endorsement or affiliation by those trademark holders.
            </p>
          </section>

          <section>
            <h2>6. Contact Us</h2>
            <p>
              If you have any questions about our Cookie Policy or browser security standards, please contact us
              directly at <a href="mailto:sameer@orch.live">sameer@orch.live</a>.
            </p>
          </section>
        </LegalArticle>

        <aside className="space-y-6 lg:col-span-4">
          <Card>
            <CardHeader>
              <CardTitle>Legal &amp; Compliance Hub</CardTitle>
            </CardHeader>
            <CardContent>
              <LegalHubList current="cookies" />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Related Policies</CardTitle>
              <CardDescription>
                Inspect how Orch protects your source code, credentials, and connected accounts:
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              <Button nativeButton={false} render={<Link href="/privacy" />}>
                Privacy Policy
              </Button>
              <Button variant="outline" nativeButton={false} render={<Link href="/terms" />}>
                Terms of Service
              </Button>
              <Button variant="outline" nativeButton={false} render={<Link href="/security" />}>
                Security &amp; OAuth
              </Button>
            </CardContent>
          </Card>
        </aside>
      </section>
    </PageShell>
  )
}
